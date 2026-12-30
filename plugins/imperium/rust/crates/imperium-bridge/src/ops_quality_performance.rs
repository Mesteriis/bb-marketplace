//! PR-09. Позиция задаёт сторону, хеш дерева проверяется на входе.
//! Сравнение дерева до/после запуска выполняет сборщик серии.
use crate::codec::Value as V;
use imperium_core::quality::{
    GateReasonCode as Code, Mode, PERF_RULES_VERSION, PerfData, PerfLimits, PerfSeries, PerfSignal,
    classify_cpu_performance, classify_performance, evaluate_performance, observed_median,
    observed_p95, percentile_nearest_rank,
};
type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "invalid_request";
type Object = [(String, V)];
fn object(v: &V) -> Result<&Object> {
    if let V::Object(o) = v {
        Ok(o)
    } else {
        Err(INVALID)
    }
}
fn get<'a>(o: &'a Object, key: &str) -> Result<&'a V> {
    o.iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v)
        .ok_or(INVALID)
}
fn string(v: &V) -> Result<&str> {
    match v {
        V::Str(s) if !s.trim().is_empty() && !s.contains('\0') => Ok(s),
        _ => Err(INVALID),
    }
}
fn hash(v: &V) -> Result<&str> {
    let s = string(v)?;
    if s.len() == 64 && s.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f')) {
        Ok(s)
    } else {
        Err(INVALID)
    }
}
fn int(v: &V) -> Result<i64> {
    if let V::Int(n) = v {
        Ok(*n)
    } else {
        Err(INVALID)
    }
}
fn unsigned(v: &V) -> Result<u64> {
    int(v)?.try_into().map_err(|_| INVALID)
}
fn limits(v: &V) -> Result<PerfLimits> {
    let mut l = PerfLimits::default();
    for (key, value) in object(v)? {
        match key.as_str() {
            "mode" => l.mode = Mode::parse(string(value)?).ok_or(INVALID)?,
            "required" => {
                if let V::Bool(b) = value {
                    l.required = *b
                } else {
                    return Err(INVALID);
                }
            }
            "max_error_ppm" => l.max_error_ppm = unsigned(value)?,
            "min_samples" => l.min_samples = unsigned(value)?,
            "max_noise_cv_permille" => l.max_noise_cv_permille = unsigned(value)?,
            "max_regression_permille" => l.max_regression_permille = unsigned(value)?,
            "p95_max_us" => l.p95_max_us = unsigned(value)?,
            _ => return Err(INVALID),
        }
    }
    if l.max_error_ppm > 1000000
        || l.min_samples == 0
        || l.max_noise_cv_permille == 0
        || l.p95_max_us == 0
    {
        return Err(INVALID);
    }
    Ok(l)
}
fn data(o: &Object) -> Result<(PerfData, &Object)> {
    // Все шесть общих полей обязательны. Длины исключают посторонние ключи.
    match o.len() {
        9 => {
            let V::Array(values) = get(o, "samples_us")? else {
                return Err(INVALID);
            };
            Ok((
                PerfData::Raw(values.iter().map(int).collect::<Result<_>>()?),
                o,
            ))
        }
        7 => {
            let summary = object(get(o, "summary")?)?;
            if summary.len() != 3 {
                return Err(INVALID);
            }
            Ok((
                PerfData::Summary {
                    p95_us: int(get(summary, "p95_us")?)?,
                },
                summary,
            ))
        }
        _ => Err(INVALID),
    }
}
fn series(v: &V, side: &str) -> Result<PerfSeries> {
    let o = object(v)?;
    let warmup = unsigned(get(o, "warmup")?)?;
    if string(get(o, "side")?)? != side || warmup > 50 {
        return Err(INVALID);
    }
    hash(get(o, "tree_sha256")?)?;
    let (data, counts) = data(o)?;
    Ok(PerfSeries {
        scenario_id: string(get(o, "scenario_id")?)?.into(),
        scenario_version: string(get(o, "scenario_version")?)?.into(),
        env_fingerprint: hash(get(o, "env_fingerprint")?)?.into(),
        warmup,
        data,
        total: int(get(counts, "total")?)?,
        errors: int(get(counts, "errors")?)?,
    })
}
fn finding(rule: Code, required: bool) -> V {
    let kind = match rule {
        Code::PerfP95Exceeded | Code::PerfErrorRate | Code::PerfRegression if required => {
            "violation"
        }
        _ => "info",
    };
    V::Object(vec![
        ("rule".into(), V::Str(rule.as_str().into())),
        ("kind".into(), V::Str(kind.into())),
    ])
}
fn elapsed(v: &V, len: i64) -> Result<Vec<u64>> {
    let V::Array(values) = v else {
        return Err(INVALID);
    };
    if values.len() as i64 != len || values.len() > 500 {
        return Err(INVALID);
    }
    values.iter().map(unsigned).collect()
}

fn observed_elapsed(values: &[u64]) -> Option<u64> {
    if values.is_empty() {
        return None;
    }
    Some(percentile_nearest_rank(values, 95))
}

fn fields(version: &str, signal: PerfSignal, previous: PerfSignal) -> Vec<(String, V)> {
    vec![
        ("perf_rules_version".into(), V::Str(version.into())),
        ("signal".into(), V::Str(signal.as_str().into())),
        ("confirmed".into(), V::Bool(signal.confirmed_by(previous))),
    ]
}

fn with_numbers(mut out: Vec<(String, V)>, values: &[(&str, Option<u64>)]) -> V {
    for (key, value) in values {
        if let Some(value) = value {
            out.push(((*key).into(), V::Int(*value as i64)));
        }
    }
    V::Object(out)
}

fn confirm(v: &V, base: &PerfSeries, candidate: &PerfSeries, l: &PerfLimits) -> Result<V> {
    let options = object(v)?;
    let previous = match get(options, "previous")? {
        V::Null => PerfSignal::Clear,
        V::Str(name) if name == "regression" => PerfSignal::Regression,
        V::Str(name) if name == "errors" => PerfSignal::Errors,
        _ => return Err(INVALID),
    };
    let min_delta = unsigned(get(options, "min_delta_us")?)?;
    let min_base = unsigned(get(options, "min_base_us")?)?;
    match options.len() {
        3 => {
            let signal = classify_performance(base, candidate, l, min_delta, min_base);
            Ok(with_numbers(
                fields("3", signal, previous),
                &[
                    ("base_p95_us", observed_p95(base)),
                    ("p95_us", observed_p95(candidate)),
                ],
            ))
        }
        4 => confirm_cpu(
            get(options, "wall")?,
            base,
            candidate,
            l,
            min_delta,
            previous,
        ),
        _ => Err(INVALID),
    }
}

fn confirm_cpu(
    v: &V,
    base: &PerfSeries,
    candidate: &PerfSeries,
    l: &PerfLimits,
    minimum: u64,
    previous: PerfSignal,
) -> Result<V> {
    let wall = object(v)?;
    if wall.len() != 2 {
        return Err(INVALID);
    }
    let base_wall = elapsed(get(wall, "base")?, base.total.saturating_sub(base.errors))?;
    let candidate_wall = elapsed(
        get(wall, "candidate")?,
        candidate.total.saturating_sub(candidate.errors),
    )?;
    let signal = classify_cpu_performance(base, candidate, l, minimum, &base_wall, &candidate_wall);
    Ok(with_numbers(
        fields("4", signal, previous),
        &[
            ("base_p95_us", observed_elapsed(&base_wall)),
            ("p95_us", observed_elapsed(&candidate_wall)),
            ("base_cpu_median_us", observed_median(base)),
            ("cpu_median_us", observed_median(candidate)),
        ],
    ))
}

pub fn run(v: &V) -> Result<V> {
    let o = object(v)?;
    let l = limits(get(o, "limits")?)?;
    let base = series(get(o, "base")?, "base")?;
    let candidate = series(get(o, "candidate")?, "candidate")?;
    if o.len() == 4 {
        return confirm(get(o, "confirmation")?, &base, &candidate, &l);
    }
    if o.len() != 3 {
        return Err(INVALID);
    }
    let r = evaluate_performance(&base, &candidate, &l);
    let mut out = vec![
        (
            "perf_rules_version".into(),
            V::Str(PERF_RULES_VERSION.into()),
        ),
        ("status".into(), V::Str(r.status.as_str().into())),
        ("blocking".into(), V::Bool(r.blocking)),
        (
            "findings".into(),
            V::Array(
                r.findings
                    .into_iter()
                    .map(|rule| finding(rule, l.required))
                    .collect(),
            ),
        ),
    ];
    if let Some(p) = r.p95_us {
        out.push(("p95_us".into(), V::Int(p as i64)));
    }
    Ok(V::Object(out))
}
