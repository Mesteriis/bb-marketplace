//! Две независимые серии. Нижняя граница разницы медиан строится по порядковым статистикам.
use super::performance::{PerfLimits, PerfSeries, Sample, is_noisy};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PerfSignal {
    Clear,
    Invalid,
    Incomparable,
    Insufficient,
    BaseErrors,
    TooShort,
    NearMinimum,
    Waits,
    Noisy,
    Uncertain,
    Regression,
    Errors,
}

impl PerfSignal {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Clear => "clear",
            Self::Invalid => "invalid",
            Self::Incomparable => "incomparable",
            Self::Insufficient => "insufficient",
            Self::BaseErrors => "base_errors",
            Self::TooShort => "too_short",
            Self::NearMinimum => "near_minimum",
            Self::Waits => "waits",
            Self::Noisy => "noisy",
            Self::Uncertain => "uncertain",
            Self::Regression => "regression",
            Self::Errors => "errors",
        }
    }

    pub fn confirmed_by(self, previous: Self) -> bool {
        matches!(self, Self::Regression | Self::Errors) && self == previous
    }
}

fn errors_exceed(series: &PerfSeries, max_ppm: u64) -> bool {
    series.errors as u128 * 1_000_000 > u128::from(max_ppm) * series.total as u128
}

fn eligible(
    base: &PerfSeries,
    candidate: &PerfSeries,
    limits: &PerfLimits,
) -> Result<(), PerfSignal> {
    if !base.comparable(candidate) {
        return Err(PerfSignal::Incomparable);
    }
    if errors_exceed(base, limits.max_error_ppm) {
        return Err(PerfSignal::BaseErrors);
    }
    if base.short(limits.min_samples) {
        return Err(PerfSignal::Insufficient);
    }
    // Неудачные прогоны — отдельное наблюдение. Отсутствие p95 кандидата его не отменяет.
    if errors_exceed(candidate, limits.max_error_ppm) {
        return Err(PerfSignal::Errors);
    }
    if candidate.short(limits.min_samples) {
        return Err(PerfSignal::Insufficient);
    }
    Ok(())
}

pub fn observed_p95(series: &PerfSeries) -> Option<u64> {
    let sample = series.validate()?;
    match &sample {
        Sample::Raw(values) if values.is_empty() => None,
        _ => Some(sample.p95()),
    }
}

fn ordered(
    base: &PerfSeries,
    candidate: &PerfSeries,
    limits: &PerfLimits,
) -> Result<(Vec<u64>, Vec<u64>), PerfSignal> {
    let (Some(Sample::Raw(mut base_values)), Some(Sample::Raw(mut candidate_values))) =
        (base.validate(), candidate.validate())
    else {
        return Err(PerfSignal::Invalid);
    };
    eligible(base, candidate, limits)?;
    base_values.sort_unstable();
    candidate_values.sort_unstable();
    Ok((base_values, candidate_values))
}

pub fn classify_performance(
    base: &PerfSeries,
    candidate: &PerfSeries,
    limits: &PerfLimits,
    min_delta_us: u64,
    min_base_us: u64,
) -> PerfSignal {
    match ordered(base, candidate, limits) {
        Ok((base, candidate)) if median(&base) >= min_base_us => {
            assess(&base, &candidate, limits, min_delta_us)
        }
        Ok(_) => PerfSignal::TooShort,
        Err(signal) => signal,
    }
}

pub fn classify_cpu_performance(
    base: &PerfSeries,
    candidate: &PerfSeries,
    limits: &PerfLimits,
    min_delta_us: u64,
    base_wall: &[u64],
    candidate_wall: &[u64],
) -> PerfSignal {
    let (base, candidate) = match ordered(base, candidate, limits) {
        Ok(series) => series,
        Err(signal) => return signal,
    };
    match cpu_eligibility(&base, &candidate, base_wall, candidate_wall) {
        Ok(()) => assess(&base, &candidate, limits, min_delta_us),
        Err(signal) => signal,
    }
}

fn cpu_eligibility(
    base: &[u64],
    candidate: &[u64],
    base_wall: &[u64],
    candidate_wall: &[u64],
) -> Result<(), PerfSignal> {
    let base_elapsed = elapsed_median(base, base_wall)?;
    let candidate_elapsed = elapsed_median(candidate, candidate_wall)?;
    let cpu = [median(base), median(candidate)];
    for (cpu, wall) in cpu.into_iter().zip([base_elapsed, candidate_elapsed]) {
        if u128::from(cpu) * 10 < u128::from(wall) * 3 {
            return Err(PerfSignal::Waits);
        }
    }
    // Вся полоса ±10% вокруг 200 мс даёт один исход, без переключения между сериями.
    if cpu.iter().any(|value| (180_000..=220_000).contains(value)) {
        return Err(PerfSignal::NearMinimum);
    }
    if cpu.into_iter().any(|value| value < 180_000) {
        return Err(PerfSignal::TooShort);
    }
    Ok(())
}

fn elapsed_median(cpu: &[u64], elapsed: &[u64]) -> Result<u64, PerfSignal> {
    if cpu.len() != elapsed.len() || elapsed.contains(&0) {
        return Err(PerfSignal::Invalid);
    }
    let mut sorted = elapsed.to_vec();
    sorted.sort_unstable();
    Ok(median(&sorted))
}

pub fn observed_median(series: &PerfSeries) -> Option<u64> {
    let Sample::Raw(mut values) = series.validate()? else {
        return None;
    };
    if values.is_empty() {
        return None;
    }
    values.sort_unstable();
    Some(median(&values))
}

fn assess(base: &[u64], candidate: &[u64], limits: &PerfLimits, min_delta_us: u64) -> PerfSignal {
    if is_noisy(base, limits.max_noise_cv_permille) != Ok(false)
        || is_noisy(candidate, limits.max_noise_cv_permille) != Ok(false)
    {
        return PerfSignal::Noisy;
    }
    if !beyond(
        median(base),
        median(candidate),
        limits.max_regression_permille,
        min_delta_us,
    ) {
        return PerfSignal::Clear;
    }
    match (median_tail(base.len()), median_tail(candidate.len())) {
        (Some(b), Some(c))
            if beyond(
                base[base.len() - b - 1],
                candidate[c],
                limits.max_regression_permille,
                0,
            ) =>
        {
            PerfSignal::Regression
        }
        _ => PerfSignal::Uncertain,
    }
}

fn beyond(base: u64, candidate: u64, permille: u64, minimum: u64) -> bool {
    let diff = candidate.saturating_sub(base);
    diff > minimum && u128::from(diff) * 1000 > u128::from(base) * u128::from(permille)
}

fn median(sorted: &[u64]) -> u64 {
    let upper = sorted.len() / 2;
    let lower = (sorted.len() - 1) / 2;
    sorted[lower] + (sorted[upper] - sorted[lower]) / 2
}

/// Ранг для одностороннего хвоста B(n, 1/2) ≤ 2,5%. По неравенству Бонферрони
/// нижняя граница разницы покрывает не менее 95%. При 6 наблюдениях это минимум и максимум.
fn median_tail(n: usize) -> Option<usize> {
    let mut point = 0.5_f64.powi(n as i32);
    let mut cdf = point;
    let mut rank = None;
    for k in 0..n / 2 {
        if cdf > 0.025 {
            break;
        }
        rank = Some(k);
        point *= (n - k) as f64 / (k + 1) as f64;
        cdf += point;
    }
    rank
}
