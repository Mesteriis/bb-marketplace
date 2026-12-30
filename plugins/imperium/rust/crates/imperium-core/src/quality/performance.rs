//! ADR-0014 §3.6, ADR-0014b §3. Прогрев исключён до передачи серии.
use super::{GateReasonCode as Code, Mode, Status};
pub const PERF_RULES_VERSION: &str = "2";
#[derive(Clone)]
pub enum PerfData {
    Raw(Vec<i64>),
    Summary { p95_us: i64 },
}
#[derive(Clone)]
pub struct PerfSeries {
    pub scenario_id: String,
    pub scenario_version: String,
    pub env_fingerprint: String,
    pub warmup: u64,
    pub total: i64,
    pub errors: i64,
    pub data: PerfData,
}
pub struct PerfLimits {
    pub p95_max_us: u64,
    pub max_regression_permille: u64,
    pub max_error_ppm: u64,
    pub max_noise_cv_permille: u64,
    pub min_samples: u64,
    pub mode: Mode,
    pub required: bool,
}
impl Default for PerfLimits {
    fn default() -> Self {
        Self {
            p95_max_us: 100000,
            max_regression_permille: 100,
            max_error_ppm: 10000,
            max_noise_cv_permille: 300,
            min_samples: 20,
            mode: Mode::Observe,
            required: false,
        }
    }
}
#[derive(Debug, PartialEq, Eq)]
pub struct PerfResult {
    pub status: Status,
    pub findings: Vec<Code>,
    pub p95_us: Option<u64>,
    pub blocking: bool,
}
#[derive(Debug, PartialEq, Eq)]
pub enum PerfError {
    Overflow,
    Insufficient,
}

pub fn percentile_nearest_rank(samples_us: &[u64], percentile: u64) -> u64 {
    if samples_us.is_empty() {
        return 0;
    }
    let rank = (samples_us.len() as u128 * u128::from(percentile.clamp(1, 100))).div_ceil(100);
    let mut sorted = samples_us.to_vec();
    sorted.sort_unstable();
    sorted[rank as usize - 1]
}

pub fn is_noisy(samples_us: &[u64], max_noise_cv_permille: u64) -> Result<bool, PerfError> {
    if samples_us.len() < 2 {
        return Err(PerfError::Insufficient);
    }
    checked_cv(samples_us, max_noise_cv_permille.into()).ok_or(PerfError::Overflow)
}
fn checked_cv(samples: &[u64], m: u128) -> Option<bool> {
    let n = samples.len() as u128;
    let mut sum = 0u128;
    let mut squares = 0u128;
    for &x in samples {
        let x = u128::from(x);
        sum = sum.checked_add(x)?;
        squares = squares.checked_add(x.checked_mul(x)?)?;
    }
    if sum == 0 {
        return Some(false);
    }
    let square = sum.checked_mul(sum)?;
    let s = n.checked_mul(squares)?.checked_sub(square)?;
    let left = 1000000u128.checked_mul(s)?.checked_mul(n)?;
    // Даже при S=0 переполнение справа делает замер непригодным.
    let right = m.checked_mul(m)?.checked_mul(n - 1)?.checked_mul(square)?;
    Some(left > right)
}

pub(super) enum Sample {
    Raw(Vec<u64>),
    Summary(u64),
}
impl PerfSeries {
    pub(super) fn validate(&self) -> Option<Sample> {
        if self.total < 1 || !(0..=self.total).contains(&self.errors) {
            return None;
        }
        match &self.data {
            PerfData::Summary { p95_us } => Some(Sample::Summary((*p95_us).try_into().ok()?)),
            PerfData::Raw(v) if self.total <= 500 && v.len() as i64 == self.total - self.errors => {
                v.iter()
                    .map(|&x| u64::try_from(x).ok())
                    .collect::<Option<_>>()
                    .map(Sample::Raw)
            }
            _ => None,
        }
    }
    pub(super) fn short(&self, min: u64) -> bool {
        let n = (self.total - self.errors) as u64;
        n < min || (matches!(self.data, PerfData::Raw(_)) && n < 2)
    }
    pub(super) fn comparable(&self, b: &Self) -> bool {
        self.scenario_id == b.scenario_id
            && self.scenario_version == b.scenario_version
            && self.warmup == b.warmup
            && self.env_fingerprint == b.env_fingerprint
    }
}
impl Sample {
    fn noisy(&self, m: u64) -> Result<bool, PerfError> {
        match self {
            Self::Raw(v) => is_noisy(v, m),
            Self::Summary(_) => Ok(false),
        }
    }
    pub(super) fn p95(&self) -> u64 {
        match self {
            Self::Raw(v) => percentile_nearest_rank(v, 95),
            Self::Summary(p) => *p,
        }
    }
}
fn measure(
    b: &PerfSeries,
    c: &PerfSeries,
    l: &PerfLimits,
    rules: &mut Vec<Code>,
) -> Result<(u64, u64), Code> {
    let base = b.validate().ok_or(Code::PerfInvalidSample)?;
    let candidate = c.validate().ok_or(Code::PerfInvalidSample)?;
    if c.errors as u128 * 1000000 > u128::from(l.max_error_ppm) * c.total as u128 {
        rules.push(Code::PerfErrorRate);
    }
    if b.short(l.min_samples) || c.short(l.min_samples) {
        return Err(Code::PerfInsufficientSamples);
    }
    if !c.comparable(b) {
        return Err(Code::PerfIncomparable);
    }
    let noisy = |s: &Sample| {
        s.noisy(l.max_noise_cv_permille)
            .map_err(|_| Code::PerfInvalidSample)
    };
    if noisy(&base)? | noisy(&candidate)? {
        return Err(Code::PerfNoisy);
    }
    Ok((base.p95(), candidate.p95()))
}
fn latency(b: u64, c: u64, l: &PerfLimits, rules: &mut Vec<Code>) {
    if c > l.p95_max_us {
        rules.push(Code::PerfP95Exceeded);
    }
    if b == 0 {
        rules.push(Code::PerfBaselineZero);
    } else if c > b
        && u128::from(c - b) * 1000 > u128::from(l.max_regression_permille) * u128::from(b)
    {
        rules.push(Code::PerfRegression);
    }
}
pub fn evaluate_performance(
    base: &PerfSeries,
    candidate: &PerfSeries,
    limits: &PerfLimits,
) -> PerfResult {
    let mut findings = Vec::new();
    let p95_us = match measure(base, candidate, limits, &mut findings) {
        Ok((b, c)) => {
            latency(b, c, limits, &mut findings);
            Some(c)
        }
        Err(rule) => {
            findings.push(rule);
            None
        }
    };
    // Первая сработавшая проверка задаёт статус, в том числе при 100% ошибок.
    let status = match findings.first() {
        None | Some(Code::PerfBaselineZero) => Status::Passed,
        Some(Code::PerfP95Exceeded | Code::PerfRegression | Code::PerfErrorRate) => Status::Red,
        _ => Status::Insufficient,
    };
    PerfResult {
        status,
        findings,
        p95_us,
        blocking: status != Status::Passed && limits.required && limits.mode != Mode::Observe,
    }
}
