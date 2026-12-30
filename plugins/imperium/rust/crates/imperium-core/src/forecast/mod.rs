//! Прогноз одной стадии, без очередей и распределения ресурсов.
mod estimate;
mod facts;
mod history;
pub mod pipeline;
mod pipeline_graph;
mod progress;
mod schedule;
pub use estimate::*;
pub use facts::*;
pub use history::*;
pub use progress::*;

pub const MAX_MS: u64 = 9_007_199_254_740_991;
pub const LIMIT: &str = "limit_exceeded";
pub const INVALID: &str = "invalid_input";
pub type Check<T> = Result<T, &'static str>;
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Stamp {
    pub source: u64,
    pub received: u64,
    pub seq: u64,
}
impl Stamp {
    pub fn visible(self, at: u64, seq: u64) -> bool {
        self.source <= at && self.received <= at && self.seq <= seq
    }
    pub fn before(self, start: Self) -> bool {
        self.source < start.source && self.received < start.source && self.seq < start.seq
    }
}
pub type Key<'a> = (&'a str, u64);
pub enum Model<'a> {
    Missing,
    Triple([u64; 3], bool),
    Discrete(Vec<(u64, &'a str, u64)>),
}
pub struct Projection {
    pub method: &'static str,
    pub issue: Option<&'static str>,
    model_gap: Option<&'static str>,
    pub quantiles: [u64; 2],
    pub points: Vec<(u64, u64)>,
    pub triangle: Option<[u64; 3]>,
}
impl Projection {
    /// Неполное покрытие не скрывает независимо известное отсутствие модели.
    pub fn reasons(&self, blocked: bool) -> impl Iterator<Item = &'static str> {
        let incomplete = self.issue == Some("incomplete");
        [
            incomplete.then_some("incomplete"),
            blocked.then_some("blocked"),
            self.issue.filter(|_| !incomplete),
            self.model_gap,
        ]
        .into_iter()
        .flatten()
    }

    /// Сравнение двух фиксированных ожиданий. Дельта только при четырёх
    /// доступных позициях, включая финиш точно на горизонте.
    pub fn delay_delta(&self, base: u64, variant: u64, horizon: u64) -> Option<[i64; 2]> {
        if self.issue.is_some() {
            return None;
        }
        let mut delta = [0; 2];
        for (i, t) in self.quantiles.into_iter().enumerate() {
            let before = t.checked_add(base)?;
            let after = t.checked_add(variant)?;
            if before > horizon || after > horizon {
                return None;
            }
            delta[i] = i64::try_from(after).ok()? - i64::try_from(before).ok()?;
        }
        Some(delta)
    }

    pub fn unknown(reason: &'static str) -> Self {
        Self {
            method: "none",
            issue: Some(reason),
            model_gap: None,
            quantiles: [0; 2],
            points: vec![],
            triangle: None,
        }
    }
    fn discrete(mut samples: Vec<(u64, &str, u64)>, spent: u64) -> Self {
        samples.retain(|s| s.0 > spent);
        samples.sort_unstable();
        let points: Vec<_> = samples
            .into_iter()
            .map(|(t, _, w)| (t - spent, w))
            .collect();
        if points.is_empty() {
            return Self::unknown("exhausted");
        }
        // ≤2000 весов по 53 бита, включая множитель 100 сумма занимает ≤71 бит.
        let total: u128 = points.iter().map(|p| u128::from(p.1)).sum();
        let quantiles = [50, 90].map(|p| {
            let mut acc = 0;
            for &(t, w) in &points {
                acc += u128::from(w);
                if acc * 100 >= p * total {
                    return t;
                }
            }
            0
        });
        Self {
            method: "exact",
            quantiles,
            points,
            issue: None,
            model_gap: None,
            triangle: None,
        }
    }
    pub fn mass(&self, horizon: u64) -> Vec<(Option<u64>, u128)> {
        self.delayed_mass(horizon, 0)
    }
    /// Время ожидания не входит в активность или условие T > e.
    pub fn delayed_mass(&self, horizon: u64, delay: u64) -> Vec<(Option<u64>, u128)> {
        let mut result: Vec<(Option<u64>, u128)> = vec![];
        for &(t, w) in &self.points {
            let time = t.checked_add(delay).filter(|&finish| finish <= horizon);
            if let Some((last, sum)) = result.last_mut()
                && *last == time
            {
                *sum += u128::from(w)
            } else {
                result.push((time, u128::from(w)))
            }
        }
        result
    }
}
pub fn project(model: Model<'_>, spent: Option<u64>) -> Projection {
    let Some(e) = spent else {
        let mut projection = Projection::unknown("incomplete");
        projection.model_gap = match model {
            Model::Missing => Some("no_estimate"),
            Model::Triple(_, false) => Some("tail_unknown"),
            _ => None,
        };
        return projection;
    };
    match model {
        Model::Missing => Projection::unknown("no_estimate"),
        Model::Triple(_, false) => Projection::unknown("tail_unknown"),
        Model::Triple(seconds, true) => {
            let t = seconds.map(|s| s * 1000);
            if t[0] == t[2] {
                return Projection::discrete(vec![(t[0], "", 1)], e);
            }
            match triangle(t, e) {
                Some(quantiles) => Projection {
                    method: "analytic",
                    quantiles,
                    triangle: Some(t),
                    points: vec![],
                    issue: None,
                    model_gap: None,
                },
                None => Projection::unknown("exhausted"),
            }
        }
        Model::Discrete(points) => Projection::discrete(points, e),
    }
}

/// Условное распределение стадии до наложения очередей PR-15.
pub fn stage_model<'a>(
    scenario: Model<'a>,
    estimate: Option<Estimate<'a>>,
    history: Group<'a>,
) -> (&'static str, Model<'a>) {
    if matches!(scenario, Model::Discrete(_)) {
        return ("scenario", scenario);
    }
    if history.approved {
        return (history.source, history.model());
    }
    if let Some(e) = estimate {
        return ("estimate", Model::Triple(e.times, e.hard));
    }
    if matches!(scenario, Model::Missing) {
        ("none", scenario)
    } else {
        ("scenario", scenario)
    }
}

/// Перезапуски до сдачи суммируются. Неполное покрытие хотя бы одной попытки
/// исключает публикацию численного остатка.
pub fn stage_spent(
    attempts: impl Iterator<Item = Option<u64>>,
    snapshot: Option<u64>,
    coverage_required: bool,
) -> Check<Option<u64>> {
    let mut attempts = attempts.peekable();
    if attempts.peek().is_none() {
        return Ok(if coverage_required { None } else { snapshot });
    }
    let sum = attempts.try_fold(0u128, |acc, value| Some(acc + u128::from(value?)));
    if sum.is_some_and(|s| s > u128::from(MAX_MS)) {
        return Err(LIMIT);
    }
    Ok(sum.map(|s| s as u64))
}
