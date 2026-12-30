//! PR-12. Принимаем проекцию политики и измерений, без текста доказательств.
use crate::codec::Value as V;
use imperium_core::quality::{
    Measurement, Metric, P95Limit, PolicyFragment, PreviousLimit, Proposal, propose_rule,
};

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "invalid_request";

fn fields<'a, const N: usize>(value: &'a V, keys: [&str; N]) -> Result<[&'a V; N]> {
    let V::Object(pairs) = value else {
        return Err(INVALID);
    };
    // Уникальность ключей проверена кодеком.
    if pairs.len() != N {
        return Err(INVALID);
    }
    let mut values = [value; N];
    for (slot, key) in values.iter_mut().zip(keys) {
        *slot = &pairs.iter().find(|(k, _)| k == key).ok_or(INVALID)?.1;
    }
    Ok(values)
}

fn threshold(profile: &V, key: &str) -> Result<i64> {
    match fields(profile, [key])? {
        [V::Int(n)] if *n > 0 => Ok(*n),
        _ => Err(INVALID),
    }
}

fn p95_limit(profile: &V) -> Result<P95Limit<'_>> {
    let [source, V::Int(micros)] = fields(profile, ["p95MaxMs", "p95_max_us"])? else {
        return Err(INVALID);
    };
    let display = match source {
        V::Int(n) => PreviousLimit::Integer(*n),
        V::Str(s) => PreviousLimit::Decimal(s),
        _ => return Err(INVALID),
    };
    P95Limit::checked(display, *micros).ok_or("policy_invalid_field")
}

fn measurement(v: &V) -> Result<Measurement<'_>> {
    let [V::Str(rule), V::Str(symbol), V::Int(observed)] =
        fields(v, ["rule", "symbol", "observed"])?
    else {
        return Err(INVALID);
    };
    if symbol.trim().is_empty() || symbol.contains('\0') || *observed < 0 {
        return Err(INVALID);
    }
    let metric = match rule.as_str() {
        "max-complexity" => Metric::Complexity,
        "perf_p95_exceeded" => Metric::P95,
        _ => return Err(INVALID),
    };
    Ok(Measurement {
        metric,
        symbol,
        observed: *observed,
    })
}

fn response(proposal: Proposal<'_>) -> V {
    let Proposal::Policy {
        metric,
        old,
        new,
        old_us,
        new_us,
        diff,
        examples,
    } = proposal
    else {
        return V::Object(vec![
            ("kind".into(), V::Str("manual_review".into())),
            ("examples".into(), V::Array(vec![])),
        ]);
    };
    let field = match metric {
        Metric::Complexity => "profiles.static.maxComplexity",
        Metric::P95 => "profiles.performance.p95MaxMs",
    };
    let mut result = vec![
        ("kind".into(), V::Str("policy".into())),
        ("field".into(), V::Str(field.into())),
        (
            "old".into(),
            match old {
                PreviousLimit::Integer(n) => V::Int(n),
                PreviousLimit::Decimal(_) => V::Str(old.to_string()),
            },
        ),
        ("new".into(), V::Int(new)),
        ("diff".into(), V::Str(diff)),
        (
            "examples".into(),
            V::Array(examples.into_iter().map(|s| V::Str(s.into())).collect()),
        ),
    ];
    if let (Some(old), Some(new)) = (old_us, new_us) {
        result.push(("old_us".into(), V::Int(old)));
        result.push(("new_us".into(), V::Int(new)));
    }
    V::Object(result)
}

pub fn run(payload: &V) -> Result<V> {
    let [V::Str(text), fragment, V::Array(last)] =
        fields(payload, ["remark_text", "policy_fragment", "last_findings"])?
    else {
        return Err(INVALID);
    };
    let [profiles] = fields(fragment, ["profiles"])?;
    let [stat, perf] = fields(profiles, ["static", "performance"])?;
    let policy = PolicyFragment {
        max_complexity: threshold(stat, "maxComplexity")?,
        p95: p95_limit(perf)?,
    };
    let findings = last.iter().map(measurement).collect::<Result<Vec<_>>>()?;
    Ok(response(propose_rule(text, &policy, &findings)))
}
