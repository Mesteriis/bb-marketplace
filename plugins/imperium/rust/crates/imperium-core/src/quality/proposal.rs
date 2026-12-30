use super::remark::boundary;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Metric {
    Complexity,
    P95,
}

const MAX_SAFE_US: i64 = 9_007_199_254_740_991;
pub(super) const MAX_WHOLE_MS: i64 = MAX_SAFE_US / 1000;

/// ADR-0014b Н6. Сохраняем исходную запись для diff, даже при округлении до мкс.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct P95Limit<'a> {
    micros: i64,
    source: PreviousLimit<'a>,
}

impl<'a> P95Limit<'a> {
    pub fn checked(source: PreviousLimit<'a>, micros: i64) -> Option<Self> {
        let expected = match source {
            PreviousLimit::Integer(ms) => ms.checked_mul(1000)?,
            PreviousLimit::Decimal(text) => Self::decimal_micros(text)?,
        };
        (expected == micros && (1..=MAX_SAFE_US).contains(&micros))
            .then_some(Self { micros, source })
    }

    fn decimal_micros(source: &str) -> Option<i64> {
        let (whole, fraction) = source.split_once('.')?;
        if whole.is_empty()
            || (whole.starts_with('0') && whole.len() > 1)
            || !(1..=6).contains(&fraction.len())
            || !whole
                .bytes()
                .chain(fraction.bytes())
                .all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let ms = whole.parse::<i64>().ok()?;
        let nanos = fraction.parse::<i64>().ok()? * 10_i64.pow(6 - fraction.len() as u32);
        ms.checked_mul(1000)?.checked_add((nanos + 500) / 1000)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviousLimit<'a> {
    Integer(i64),
    Decimal(&'a str),
}

impl std::fmt::Display for PreviousLimit<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Integer(n) => write!(f, "{n}"),
            Self::Decimal(limit) => f.write_str(limit),
        }
    }
}

pub struct PolicyFragment<'a> {
    pub max_complexity: i64,
    pub p95: P95Limit<'a>,
}

pub struct Measurement<'a> {
    pub metric: Metric,
    /// Сложность в баллах, p95 в целых микросекундах.
    pub observed: i64,
    pub symbol: &'a str,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Proposal<'a> {
    ManualReview,
    Policy {
        metric: Metric,
        old: PreviousLimit<'a>,
        new: i64,
        old_us: Option<i64>,
        new_us: Option<i64>,
        diff: String,
        examples: Vec<&'a str>,
    },
}

/// Только предложение. Входные замеры передаются в порядке последнего прогона.
pub fn propose_rule<'a>(
    remark_text: &str,
    policy: &PolicyFragment<'a>,
    findings: &[Measurement<'a>],
) -> Proposal<'a> {
    let Some((metric, new)) = boundary(remark_text) else {
        return Proposal::ManualReview;
    };
    let (key, old, old_us, new_us) = match metric {
        Metric::Complexity => (
            "maxComplexity",
            PreviousLimit::Integer(policy.max_complexity),
            None,
            None,
        ),
        Metric::P95 => (
            "p95MaxMs",
            policy.p95.source,
            Some(policy.p95.micros),
            Some(new * 1000),
        ),
    };
    let threshold = new_us.unwrap_or(new);
    let diff = format!("@@ -1 +1 @@\n-\"{key}\": {old}\n+\"{key}\": {new}\n");
    let examples = findings
        .iter()
        .filter(|f| f.metric == metric && f.observed > threshold)
        .map(|f| f.symbol)
        .take(3)
        .collect();
    Proposal::Policy {
        metric,
        old,
        new,
        old_us,
        new_us,
        diff,
        examples,
    }
}
