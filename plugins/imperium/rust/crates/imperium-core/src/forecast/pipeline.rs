//! Версионируемая предметная модель forecast_pipeline. Граница JSON — в imperium-bridge.

use super::{
    Check, INVALID, LIMIT,
    estimate::pipeline_quantile,
    pipeline_graph::{Graph, prepare},
    rank, schedule,
};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

pub const CARDS_LIMIT: usize = 2000;
pub const STEPS_LIMIT: usize = 20_000;
pub const EDGES_LIMIT: usize = 20_000;
pub const HISTORY_LIMIT: usize = 2000;
pub const SCENARIO_LIMIT: usize = 100;
pub const MAX_TRIANGLE: u64 = 31_536_000_000;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Author,
    Review,
    Test,
    Check,
    Finish,
    Summary,
}

#[derive(Clone, Copy)]
pub struct Gate<'a> {
    pub code: &'a str,
    pub until: Option<u64>,
    pub conditional: bool,
}

pub enum Estimate {
    Triangle([u64; 3], bool),
    History(Vec<u64>),
}

pub struct Step<'a> {
    pub key: &'a str,
    pub role: Role,
    pub needs: Vec<&'a str>,
    pub running: bool,
    pub spent: Option<u64>,
    pub estimate: Option<Estimate>,
    pub fallback: Option<Estimate>,
    pub gate: Option<Gate<'a>>,
}

pub struct Card<'a> {
    pub id: &'a str,
    pub campaign: Option<&'a str>,
    pub stage: &'a str,
    pub order: u64,
    pub created: u64,
    pub after: Vec<&'a str>,
    pub steps: Vec<Step<'a>>,
    pub required: bool,
    pub visible: bool,
    pub actual: Option<u64>,
    pub cancelled: bool,
}

pub struct Pool<'a> {
    pub id: &'a str,
    pub capacity: Option<u64>,
    pub held_until: Vec<Option<u64>>,
}

pub struct Campaign<'a> {
    pub id: &'a str,
    pub started: u64,
    pub author: Option<(u64, u64)>,
    pub review: Option<(u64, u64)>,
}

pub struct Scenario<'a> {
    pub id: &'a str,
    pub weight: u64,
    pub durations: Vec<(&'a str, &'a str, Option<u64>)>,
}

pub struct Input<'a> {
    pub as_of: u64,
    pub focus_campaign: Option<&'a str>,
    pub campaigns: Vec<Campaign<'a>>,
    pub horizon: u64,
    pub cards: Vec<Card<'a>>,
    pub pools: Vec<Pool<'a>>,
    pub gate: Option<Gate<'a>>,
    pub ready_actual: Option<u64>,
    pub stopped: bool,
    pub scenarios: Vec<Scenario<'a>>,
    pub explain_cards: Vec<&'a str>,
}

impl Input<'_> {
    pub(super) fn in_focus(&self, card: &Card<'_>) -> bool {
        self.focus_campaign.is_none() || self.focus_campaign == card.campaign
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Reason<'a> {
    pub code: &'a str,
    pub card: Option<&'a str>,
    pub stage: Option<&'a str>,
    pub step: Option<&'a str>,
    pub pool: Option<&'a str>,
    pub until: Option<u64>,
    pub(super) fixed_hold: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Unknown,
    Reestimate,
    Beyond,
    Cancelled,
    Stopped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum End<'a> {
    Value(u64),
    Actual(u64),
    Gap(Status, Reason<'a>),
}

#[derive(Clone)]
pub struct Link<'a> {
    pub card: &'a str,
    pub stage: &'a str,
    pub step: &'a str,
    pub role: Role,
    pub start: u64,
    pub finish: u64,
    pub source: &'static str,
    pub samples: usize,
    pub delay: Option<Reason<'a>>,
}

#[derive(Clone)]
pub enum Position<'a> {
    Value(u64, Option<Vec<Link<'a>>>),
    Actual(u64),
    Gap(Status, Vec<Reason<'a>>),
}

pub struct Forecast<'a> {
    pub positions: [Position<'a>; 2],
    pub method: &'static str,
    pub source: &'static str,
    pub samples: usize,
    pub assumptions: Vec<&'static str>,
    pub conditional: Option<(Vec<Reason<'a>>, [Position<'a>; 2])>,
}

pub struct Output<'a> {
    pub ready: Forecast<'a>,
    pub cards: Vec<(&'a str, Forecast<'a>)>,
}

#[derive(Clone, Copy)]
pub(super) enum Model<'a> {
    Triangle([u64; 3], u64),
    History(&'a [u64], u64),
    Gap(Status, &'static str),
}

impl<'a> Model<'a> {
    pub(super) fn new(step: &'a Step) -> Self {
        let Some(spent) = step.spent else {
            return Self::Gap(Status::Unknown, "incomplete");
        };
        let model = Self::estimate(step.estimate.as_ref(), spent, step.running);
        if matches!(model, Self::Gap(Status::Reestimate, _)) {
            let alternative = Self::estimate(step.fallback.as_ref(), spent, step.running);
            if !matches!(alternative, Self::Gap(..)) {
                return alternative;
            }
        }
        model
    }

    fn estimate(estimate: Option<&'a Estimate>, spent: u64, running: bool) -> Self {
        match estimate {
            Some(Estimate::Triangle(_, false)) => Self::Gap(Status::Unknown, "tail_unknown"),
            Some(Estimate::Triangle(t, true)) if t[2] > spent || (!running && t[2] == 0) => {
                Self::Triangle(*t, spent)
            }
            Some(Estimate::History(samples)) => {
                let start = samples.partition_point(|&ms| ms <= spent);
                if start < samples.len() {
                    Self::History(&samples[start..], spent)
                } else if samples.is_empty() {
                    Self::Gap(Status::Unknown, "no_estimate")
                } else {
                    Self::Gap(Status::Reestimate, "exhausted")
                }
            }
            Some(Estimate::Triangle(..)) => Self::Gap(Status::Reestimate, "exhausted"),
            None => Self::Gap(Status::Unknown, "no_estimate"),
        }
    }

    pub(super) fn varies(self) -> bool {
        match self {
            Self::Triangle(t, spent) => {
                t[2] > t[0].max(spent).saturating_add(u64::from(spent >= t[0]))
            }
            Self::History(samples, _) => samples.first() != samples.last(),
            Self::Gap(..) => false,
        }
    }

    fn quantile(self, percentile: u8) -> Result<u64, (Status, &'static str)> {
        match self {
            Self::Triangle(t, spent) => Ok(pipeline_quantile(t, spent, percentile)),
            Self::History(samples, spent) => rank(samples, usize::from(percentile))
                .map(|ms| ms - spent)
                .ok_or((Status::Unknown, "no_estimate")),
            Self::Gap(status, code) => Err((status, code)),
        }
    }

    pub(super) fn source(self) -> (&'static str, usize) {
        match self {
            Self::Triangle(..) => ("lead", 0),
            Self::History(samples, _) => ("history", samples.len()),
            Self::Gap(..) => ("none", 0),
        }
    }
}

pub(super) struct Node<'a> {
    pub card: &'a Card<'a>,
    pub step: Option<&'a Step<'a>>,
    pub model: Model<'a>,
    pub needs: Vec<usize>,
    pub deps: Vec<usize>,
    pub next: Vec<usize>,
}

impl<'a> Node<'a> {
    pub fn reason(&self, code: &'a str) -> Reason<'a> {
        Reason {
            code,
            card: Some(self.card.id),
            stage: Some(self.card.stage),
            step: self.step.map(|s| s.key),
            ..Reason::default()
        }
    }
}

pub(super) type Overrides = BTreeMap<usize, Option<u64>>;
pub(super) struct Run {
    pub percentile: u8,
    pub weight: u64,
    pub overrides: Option<Overrides>,
}

impl Run {
    pub fn duration(&self, id: usize, model: Model) -> Result<u64, (Status, &'static str)> {
        match &self.overrides {
            Some(overrides) => match overrides.get(&id) {
                Some(Some(ms)) => Ok(*ms),
                Some(None) => Err((Status::Unknown, "unknown_outcome")),
                None if model.varies() => Err((Status::Unknown, "scenario_duration_missing")),
                None => model.quantile(100),
            },
            None => model.quantile(self.percentile),
        }
    }
}

pub fn forecast<'a>(input: &'a mut Input<'_>, output_limit: usize) -> Check<Output<'a>> {
    prepare(input)?;
    let graph = Graph::new(input)?;
    let (method, runs) = graph.runs()?;
    evaluate(&graph, method, &runs, output_limit)
}

#[derive(Clone, Copy)]
struct Finish<'a> {
    node: Option<usize>,
    end: End<'a>,
    meta: schedule::Meta,
}

impl Finish<'_> {
    fn gap<'a>(end: End<'a>) -> Finish<'a> {
        Finish {
            node: None,
            end,
            meta: schedule::Meta::default(),
        }
    }
}

fn result_ready<'a>(
    graph: &Graph<'a>,
    sim: &schedule::Simulation<'a>,
    conditional: bool,
) -> Finish<'a> {
    let input = graph.input;
    if let Some(at) = input.ready_actual {
        return Finish::gap(End::Actual(at));
    }
    if input.stopped {
        return Finish::gap(gap(Status::Stopped, "stopped"));
    }
    let gate = input.gate.filter(|g| !(g.conditional && conditional));
    if let Some(gate) = gate.filter(|g| g.until.is_none_or(|t| t > input.as_of + input.horizon)) {
        let status = if gate.until.is_none() {
            Status::Unknown
        } else {
            Status::Beyond
        };
        return Finish::gap(End::Gap(
            status,
            Reason {
                code: gate.code,
                until: gate.until,
                ..Reason::default()
            },
        ));
    }
    let mut result = graph
        .required
        .iter()
        .map(|&id| {
            let end = match sim.ends[id] {
                End::Actual(_) => End::Value(input.as_of),
                End::Gap(Status::Cancelled, reason) => End::Gap(Status::Unknown, reason),
                end => end,
            };
            Finish {
                node: Some(id),
                end,
                meta: sim.summary_metadata(),
            }
        })
        .max_by_key(|f| (severity(f.end), Reverse(f.node)))
        .unwrap_or_else(|| Finish::gap(gap(Status::Unknown, "no_estimate")));
    if let (End::Value(at), Some(until)) = (result.end, gate.and_then(|g| g.until)) {
        result.end = End::Value(at.max(until));
    }
    result
}

pub(super) fn gap(status: Status, code: &str) -> End<'_> {
    End::Gap(
        status,
        Reason {
            code,
            ..Reason::default()
        },
    )
}

pub(super) fn severity(end: End) -> (u8, u64) {
    match end {
        End::Value(at) | End::Actual(at) => (0, at),
        End::Gap(Status::Beyond, _) => (1, 0),
        End::Gap(Status::Reestimate, _) => (2, 0),
        End::Gap(..) => (3, 0),
    }
}

fn select<'a>(finishes: &[Finish<'a>], runs: &[Run]) -> Check<([Finish<'a>; 2], [usize; 2])> {
    if let Some((index, _)) = finishes
        .iter()
        .enumerate()
        .filter(|(_, f)| severity(f.end).0 >= 2)
        .max_by_key(|&(i, f)| (severity(f.end), Reverse(i)))
    {
        return Ok(([finishes[index]; 2], [index; 2]));
    }
    let mut ordered: Vec<_> = (0..finishes.len()).collect();
    ordered.sort_unstable_by_key(|&i| (severity(finishes[i].end), i));
    let total: u128 = runs.iter().map(|r| u128::from(r.weight)).sum();
    let index = |p: u128| {
        let threshold = (total * p).div_ceil(100);
        let mut sum = 0;
        ordered
            .iter()
            .find(|&&i| {
                sum += u128::from(runs[i].weight);
                sum >= threshold
            })
            .copied()
            .ok_or(INVALID)
    };
    let indexes = [index(50)?, index(90)?];
    Ok((indexes.map(|i| finishes[i]), indexes))
}

// Нижние границы размера: без экранирования, цифр времени и разделителей.
// ABI проверяет точные размеры. Здесь ограничиваем построение повторяющихся
// путей и причин до создания JSON-дерева.
fn reason_min_bytes(r: Reason) -> usize {
    br#"{"code":""}"#.len()
        + r.code.len()
        + r.card.map_or(0, |s| br#","card_id":"""#.len() + s.len())
        + r.stage.map_or(0, |s| br#","stage_key":"""#.len() + s.len())
        + r.step.map_or(0, |s| br#","step":"""#.len() + s.len())
        + r.pool.map_or(0, |s| br#","pool_id":"""#.len() + s.len())
}

fn path_min_bytes(path: &[Link]) -> usize {
    const FIELDS: usize = br#"{"card_id":"","stage_key":"","step":"","role":"","start_ms":"","finish_ms":"","source":"","sample_count":0}"#.len();
    path.iter()
        .map(|l| {
            FIELDS
                + l.card.len()
                + l.stage.len()
                + l.step.len()
                + l.source.len()
                + l.delay.map_or(0, reason_min_bytes)
        })
        .sum()
}

fn consume(budget: &mut usize, bytes: usize) -> Check<()> {
    *budget = budget.checked_sub(bytes).ok_or(LIMIT)?;
    Ok(())
}

fn helps(before: &[Position; 2], after: &[Position; 2]) -> bool {
    before.iter().zip(after).any(|(before, after)| {
        matches!(before, Position::Gap(Status::Unknown | Status::Beyond, _))
            && matches!(after, Position::Value(..))
    })
}

fn evaluate<'a>(
    graph: &Graph<'a>,
    method: &'static str,
    runs: &[Run],
    mut budget: usize,
) -> Check<Output<'a>> {
    let conditions = graph.conditions();
    let mut plain = project(graph, method, runs, None, &mut budget)?;
    if !conditions.is_empty() {
        let condition_bytes = conditions.iter().copied().map(reason_min_bytes).sum();
        let conditional = project(graph, method, runs, Some(&plain), &mut budget)?;
        for (i, (f, other)) in plain.iter_mut().zip(conditional).enumerate() {
            if shown(graph, i) && helps(&f.positions, &other.positions) {
                consume(&mut budget, condition_bytes)?;
                f.conditional = Some((conditions.clone(), other.positions));
            }
        }
    }
    let mut forecasts = plain.into_iter();
    let ready = forecasts.next().ok_or(INVALID)?;
    let cards = graph
        .input
        .cards
        .iter()
        .zip(forecasts)
        .filter_map(|(card, f)| card.visible.then_some((card.id, f)))
        .collect();
    Ok(Output { ready, cards })
}

fn shown(graph: &Graph, target: usize) -> bool {
    target == 0 || graph.input.cards[target - 1].visible
}

fn scenario_finishes<'a>(
    graph: &Graph<'a>,
    runs: &[Run],
    conditional: bool,
) -> Vec<Vec<Finish<'a>>> {
    let mut finishes = vec![Vec::with_capacity(runs.len()); graph.last.len() + 1];
    for run in runs {
        let simulation = schedule::run(graph, run, conditional);
        let ends = &simulation.ends;
        finishes[0].push(result_ready(graph, &simulation, conditional));
        for (results, &node) in finishes[1..].iter_mut().zip(&graph.last) {
            results.push(Finish {
                node: Some(node),
                end: ends[node],
                meta: simulation.metadata(Some(node)),
            });
        }
    }
    finishes
}

fn project<'a>(
    graph: &Graph<'a>,
    method: &'static str,
    runs: &[Run],
    base: Option<&[Forecast]>,
    budget: &mut usize,
) -> Check<Vec<Forecast<'a>>> {
    let conditional = base.is_some();
    let finishes = scenario_finishes(graph, runs, conditional);
    let selected = finishes
        .iter()
        .map(|f| select(f, runs))
        .collect::<Check<Vec<_>>>()?;
    let mut output: Vec<_> = selected
        .iter()
        .map(|(pair, _)| {
            let positions = pair.map(|f| match f.end {
                End::Value(ms) => Position::Value(ms - graph.input.as_of, None),
                End::Actual(at) => Position::Actual(at),
                End::Gap(status, reason) => Position::Gap(status, vec![reason]),
            });
            let (method, source) = match pair[0].end {
                End::Actual(_) => ("none", "actual"),
                End::Gap(Status::Stopped | Status::Cancelled, _) => ("none", "none"),
                _ => (method, "none"),
            };
            Forecast {
                positions,
                method,
                source,
                samples: 0,
                assumptions: Vec::new(),
                conditional: None,
            }
        })
        .collect();
    let mut replay = BTreeMap::<_, Vec<_>>::new();
    let explain: BTreeSet<_> = graph.input.explain_cards.iter().copied().collect();
    for (target, (pair, indexes)) in selected.iter().enumerate() {
        let included = shown(graph, target)
            && base.is_none_or(|b| helps(&b[target].positions, &output[target].positions));
        let show = included && (target == 0 || explain.contains(graph.input.cards[target - 1].id));
        for (pos, f) in pair.iter().enumerate() {
            merge_meta(&mut output[target], f.meta);
            if included && let End::Gap(_, reason) = f.end {
                consume(budget, reason_min_bytes(reason))?;
            }
            if show && matches!(f.end, End::Value(_)) {
                replay
                    .entry(indexes[pos])
                    .or_default()
                    .push((target, pos, f.node));
            }
        }
    }
    for (index, tasks) in replay {
        let simulation = schedule::run(graph, &runs[index], conditional);
        for (target, pos, node) in tasks {
            if let Position::Value(_, path) = &mut output[target].positions[pos] {
                let links = simulation.path(graph, node);
                consume(budget, path_min_bytes(&links))?;
                *path = Some(links);
            }
        }
    }
    Ok(output)
}

fn merge_meta(forecast: &mut Forecast, meta: schedule::Meta) {
    forecast.source = match (forecast.source, meta.source()) {
        (a, "none") | ("none", a) => a,
        (a, b) if a == b => a,
        _ => "mixed",
    };
    forecast.samples = forecast.samples.max(meta.samples);
    if meta.checks && !forecast.assumptions.contains(&"pass_remaining_checks") {
        forecast.assumptions.insert(0, "pass_remaining_checks");
    }
    if meta.instant_summary && !forecast.assumptions.contains(&"instant_summary") {
        forecast.assumptions.push("instant_summary");
    }
}
