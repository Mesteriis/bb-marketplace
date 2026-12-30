//! Один событийный прогон. Все связи и индексы заранее проверены и упорядочены.

use super::pipeline::{Card, End, Link, Reason, Role, Run, Status, gap, severity};
use super::pipeline_graph::Graph;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

type Id = usize;

#[derive(Clone, Copy, Default)]
pub(super) struct Meta {
    lead: bool,
    history: bool,
    pub samples: usize,
    pub checks: bool,
    pub instant_summary: bool,
}

impl Meta {
    pub fn source(self) -> &'static str {
        match (self.lead, self.history) {
            (true, true) => "mixed",
            (true, false) => "lead",
            (false, true) => "history",
            _ => "none",
        }
    }

    fn extend(&mut self, other: Self) {
        self.lead |= other.lead;
        self.history |= other.history;
        self.samples = self.samples.max(other.samples);
        self.checks |= other.checks;
        self.instant_summary |= other.instant_summary;
    }
}

#[derive(Clone, Copy, Default)]
struct Trace<'a> {
    parent: Option<Id>,
    span: Option<(u64, u64)>,
    delay: Option<Reason<'a>>,
    meta: Meta,
}

pub(super) struct Simulation<'a> {
    pub ends: Vec<End<'a>>,
    traces: Vec<Trace<'a>>,
    summary_meta: Meta,
}

impl<'a> Simulation<'a> {
    pub fn metadata(&self, node: Option<Id>) -> Meta {
        node.map_or(Meta::default(), |i| self.traces[i].meta)
    }

    pub fn summary_metadata(&self) -> Meta {
        self.summary_meta
    }

    pub fn path(&self, graph: &Graph<'a>, mut node: Option<Id>) -> Vec<Link<'a>> {
        let mut path = Vec::new();
        while let Some(id) = node {
            let item = &graph.nodes[id];
            let trace = &self.traces[id];
            if graph.input.in_focus(item.card)
                && let (Some((start, finish)), Some(step)) = (trace.span, item.step)
            {
                let (source, samples) = item.model.source();
                path.push(Link {
                    card: item.card.id,
                    stage: item.card.stage,
                    step: step.key,
                    role: step.role,
                    start,
                    finish,
                    source,
                    samples,
                    delay: trace.delay,
                });
            }
            node = trace.parent;
        }
        path.reverse();
        path
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Event {
    Finish(Id),
    UncertainFinish(Id),
    Release(Id),
    Eligible(Id),
}

#[derive(Default)]
struct PoolState<'a> {
    occupied: usize,
    last_launch: BTreeMap<&'a str, u64>,
    external_unknown: usize,
    uncertain: BTreeSet<&'a str>,
    waiting: BTreeSet<Id>,
    released: Option<(Option<Id>, u64)>,
}

struct Clock<'a, 'g> {
    graph: &'g Graph<'a>,
    now: u64,
    horizon: u64,
    conditional: bool,
    run: &'g Run,
    events: BTreeMap<u64, Vec<Event>>,
    ready: BTreeSet<Id>,
    campaign_starts: BTreeMap<&'a str, u64>,
    pending: Vec<usize>,
    pools: Vec<PoolState<'a>>,
    waited: Vec<Option<Id>>,
    ends: Vec<End<'a>>,
    traces: Vec<Trace<'a>>,
}

pub(super) fn run<'a>(graph: &Graph<'a>, run: &Run, conditional: bool) -> Simulation<'a> {
    let count = graph.nodes.len();
    let mut clock = Clock {
        graph,
        run,
        conditional,
        now: graph.input.as_of,
        horizon: graph.input.as_of + graph.input.horizon,
        events: BTreeMap::new(),
        ready: BTreeSet::new(),
        campaign_starts: graph
            .input
            .campaigns
            .iter()
            .map(|c| (c.id, c.started))
            .collect(),
        pending: graph.nodes.iter().map(|n| n.deps.len()).collect(),
        pools: (0..graph.input.pools.len())
            .map(|_| PoolState::default())
            .collect(),
        waited: vec![None; count],
        ends: vec![gap(Status::Beyond, "horizon"); count],
        traces: vec![Trace::default(); count],
    };
    if graph.input.stopped {
        for (id, node) in graph.nodes.iter().enumerate() {
            clock.ends[id] = terminal(node.card).unwrap_or_else(|| gap(Status::Stopped, "stopped"));
        }
    } else {
        clock.initialize_pools();
        clock.initialize_nodes();
        clock.tick();
    }
    let mut summary_meta = Meta::default();
    for &id in &graph.required {
        summary_meta.extend(clock.traces[id].meta);
    }
    Simulation {
        ends: clock.ends,
        traces: clock.traces,
        summary_meta,
    }
}

#[derive(Clone, Copy)]
enum Admission<'a> {
    Start,
    Wait(Id),
    Gap(Status, Reason<'a>),
}

impl<'a> Clock<'a, '_> {
    fn event(&mut self, time: u64, event: Event) {
        if time <= self.horizon {
            self.events.entry(time).or_default().push(event);
        }
    }

    fn initialize_pools(&mut self) {
        for (pool, config) in self.graph.input.pools.iter().enumerate() {
            for campaign in &self.graph.input.campaigns {
                let last = match config.id {
                    "authors" => campaign.author,
                    "reviewers" => campaign.review,
                    _ => None,
                };
                if let Some((at, _)) = last {
                    self.pools[pool].last_launch.insert(campaign.id, at);
                }
            }
            for &until in &config.held_until {
                match until {
                    Some(time) if time > self.now => {
                        self.pools[pool].occupied += 1;
                        self.event(time, Event::Release(pool));
                    }
                    Some(_) => (),
                    None => self.pools[pool].external_unknown += 1,
                }
            }
        }
    }

    fn initialize_nodes(&mut self) {
        for id in 0..self.graph.nodes.len() {
            let n = &self.graph.nodes[id];
            if let Some(end) = terminal(n.card) {
                self.finish(id, end);
            } else if n.step.is_some_and(|s| s.running) {
                self.start_running(id);
            } else if self.pending[id] == 0 {
                self.ready.insert(id);
            }
        }
    }

    fn tick(&mut self) {
        loop {
            self.complete_events();
            // Как в advance: сначала раздаём места тем, кто был готов
            // на этой волне. Новое мгновенное завершение открывает следующую.
            while let Some(id) = self.next_ready() {
                self.try_start(id);
            }
            let Some((&next, _)) = self.events.first_key_value() else {
                break;
            };
            self.now = next;
        }
    }

    fn shared_pool(&self, id: Id) -> Option<Id> {
        self.graph.nodes[id]
            .needs
            .iter()
            .copied()
            .find(|&pool| matches!(self.graph.input.pools[pool].id, "authors" | "reviewers"))
    }

    fn next_ready(&mut self) -> Option<Id> {
        let first = *self.ready.first()?;
        let pool = self.shared_pool(first).filter(|&pool| {
            self.graph.input.focus_campaign.is_some()
                && matches!(self.limit(first, pool), Admission::Start)
        });
        let id = pool.and_then(|pool| self.fair_head(pool)).unwrap_or(first);
        self.ready.remove(&id);
        Some(id)
    }

    fn fair_head(&self, pool: Id) -> Option<Id> {
        let state = &self.pools[pool];
        self.ready
            .iter()
            .filter_map(|&id| {
                let campaign = self.graph.nodes[id].card.campaign?;
                if self.shared_pool(id) != Some(pool)
                    || self.gate(id, Option::is_none).is_some()
                    || self
                        .gate(id, |at| at.is_some_and(|at| at > self.now))
                        .is_some()
                {
                    return None;
                }
                Some((
                    state.last_launch.get(campaign),
                    self.campaign_starts.get(campaign),
                    campaign,
                    id,
                ))
            })
            .min()
            .map(|(_, _, _, id)| id)
    }

    fn note_launch(&mut self, id: Id) {
        if let (Some(pool), Some(campaign)) =
            (self.shared_pool(id), self.graph.nodes[id].card.campaign)
        {
            self.pools[pool].last_launch.insert(campaign, self.now);
        }
    }

    fn complete_events(&mut self) {
        let Some(mut events) = self.events.remove(&self.now) else {
            return;
        };
        events.sort_unstable();
        let mut freed = BTreeSet::new();
        for event in events {
            match event {
                Event::Finish(id) => {
                    for &p in &self.graph.nodes[id].needs {
                        self.release(p, Some(id));
                        freed.insert(p);
                    }
                    self.finish(id, End::Value(self.now));
                }
                Event::UncertainFinish(id) => self.finish(id, self.ends[id]),
                Event::Release(pool) => {
                    self.release(pool, None);
                    freed.insert(pool);
                }
                Event::Eligible(id) => {
                    self.ready.insert(id);
                }
            }
        }
        for pool in freed {
            self.wake(pool);
        }
    }

    fn release(&mut self, pool: Id, source: Option<Id>) {
        let state = &mut self.pools[pool];
        state.occupied -= 1;
        if state.released.is_none_or(|(earlier, time)| {
            time != self.now || source.is_some_and(|id| earlier.is_none_or(|prev| id < prev))
        }) {
            state.released = Some((source, self.now));
        }
    }

    fn wake(&mut self, pool: Id) {
        let state = &mut self.pools[pool];
        if !self.graph.input.pools[pool]
            .capacity
            .is_some_and(|cap| (state.occupied as u64) < cap)
        {
            return;
        }
        let shared = matches!(self.graph.input.pools[pool].id, "authors" | "reviewers");
        if self.graph.input.focus_campaign.is_some() && shared {
            self.ready.append(&mut state.waiting);
        } else if let Some(id) = state.waiting.pop_first() {
            self.ready.insert(id);
        }
    }

    fn gate(&self, id: Id, includes: impl Fn(&Option<u64>) -> bool) -> Option<Reason<'a>> {
        let n = &self.graph.nodes[id];
        let step = n.step?;
        let local = step.gate.map(|g| (g, n.reason(g.code)));
        let common = self
            .graph
            .input
            .gate
            .filter(|_| self.graph.input.in_focus(n.card))
            .map(|g| {
                (
                    g,
                    Reason {
                        code: g.code,
                        ..Reason::default()
                    },
                )
            });
        [common, local]
            .into_iter()
            .flatten()
            .filter(|(g, _)| !(self.conditional && g.conditional) && includes(&g.until))
            .max_by_key(|(g, _)| g.until)
            .map(|(g, r)| Reason {
                until: g.until,
                ..r
            })
    }

    fn limit(&self, id: Id, pool: Id) -> Admission<'a> {
        let p = &self.graph.input.pools[pool];
        let state = &self.pools[pool];
        let n = &self.graph.nodes[id];
        let reason = |code| Reason {
            pool: Some(p.id),
            ..n.reason(code)
        };
        let Some(cap) = p.capacity else {
            return Admission::Gap(Status::Unknown, reason("pool_unknown"));
        };
        if cap == 0 {
            return Admission::Gap(Status::Beyond, reason("pool_closed"));
        }
        let possible = state.occupied + state.external_unknown + state.uncertain.len();
        if (possible as u64) < cap {
            return Admission::Start;
        }
        let fixed_hold = state.external_unknown as u64 >= cap;
        if !fixed_hold && state.occupied > 0 {
            return Admission::Wait(pool);
        }
        Admission::Gap(
            Status::Unknown,
            Reason {
                fixed_hold,
                ..reason("pool_release_unknown")
            },
        )
    }

    fn admission(&self, id: Id) -> Admission<'a> {
        // При двух занятых пулах ожидаем первый. Когда место освободится,
        // следующий пуск заново проверит все нужные пулы одновременно.
        self.graph.nodes[id]
            .needs
            .iter()
            .map(|&p| self.limit(id, p))
            .max_by_key(|a| match a {
                Admission::Start => (0, Reverse(0)),
                // Занятый до известного события пул уже исключает пуск.
                // В его следующей точке проверяем неизвестность остальных.
                Admission::Gap(Status::Unknown, _) => (1, Reverse(0)),
                Admission::Wait(pool) => (2, Reverse(*pool)),
                Admission::Gap(..) => (3, Reverse(0)),
            })
            .unwrap_or(Admission::Start)
    }

    fn try_start(&mut self, id: Id) {
        let previous_pool = self.waited[id];
        self.consider(id);
        if let Some(pool) = previous_pool
            && !self.pools[pool].waiting.contains(&id)
        {
            self.wake(pool);
        }
    }

    fn consider(&mut self, id: Id) {
        // Даже при открытом ожидании сохраняем известную нижнюю границу пуска.
        if let Some(reason) = self.gate(id, Option::is_some)
            && let Some(at) = reason.until.filter(|&at| at > self.now)
        {
            if at > self.horizon {
                self.finish(id, End::Gap(Status::Beyond, reason));
            } else {
                self.event(at, Event::Eligible(id));
            }
            return;
        }

        let dependency = self.failed_dependency(id);
        if let Some(end) = dependency.filter(|&end| !may_compete(end)) {
            self.finish(id, end);
            return;
        }
        let unresolved = self
            .gate(id, Option::is_none)
            .map(|reason| End::Gap(Status::Unknown, reason))
            .or(dependency);
        if !self.graph.input.in_focus(self.graph.nodes[id].card)
            && let Some(end) = unresolved
        {
            self.finish(id, end);
            return;
        }
        match self.admission(id) {
            Admission::Wait(pool) => self.wait_for_pool(id, pool),
            Admission::Gap(Status::Beyond, reason) => {
                self.finish(id, End::Gap(Status::Beyond, reason));
            }
            Admission::Gap(status, reason) => {
                let end = unresolved.unwrap_or(End::Gap(status, reason));
                if may_compete(end) {
                    self.unknown(id, end);
                } else {
                    self.finish(id, end);
                }
            }
            Admission::Start => match unresolved {
                Some(end) => self.unknown(id, end),
                None => {
                    self.note_launch(id);
                    self.start(id);
                }
            },
        }
    }

    fn wait_for_pool(&mut self, id: Id, pool: Id) {
        self.waited[id] = Some(pool);
        self.pools[pool].waiting.insert(id);
        self.ends[id] = End::Gap(
            Status::Beyond,
            Reason {
                pool: Some(self.graph.input.pools[pool].id),
                ..self.graph.nodes[id].reason("pool_busy")
            },
        );
    }

    fn failed_dependency(&self, id: Id) -> Option<End<'a>> {
        self.graph.nodes[id]
            .deps
            .iter()
            .map(|&dep| self.ends[dep])
            .filter_map(|end| match end {
                End::Gap(Status::Cancelled, reason) => Some(End::Gap(Status::Unknown, reason)),
                End::Gap(..) => Some(end),
                _ => None,
            })
            .max_by_key(|&end| (!may_compete(end), severity(end)))
    }

    fn unknown(&mut self, id: Id, end: End<'a>) {
        let n = &self.graph.nodes[id];
        let duration = self.run.duration(id, n.model);
        if duration != Ok(0) {
            for &pool in &n.needs {
                let state = &mut self.pools[pool];
                state.uncertain.insert(n.card.id);
            }
        }
        // Даже при мгновенном снятии препятствия следующий шаг не может
        // занять место раньше завершения этого шага в данном сценарии.
        self.ends[id] = end;
        self.event(
            self.now + duration.unwrap_or_default(),
            Event::UncertainFinish(id),
        );
    }

    fn occupy(&mut self, id: Id, fixed: bool) {
        let node = &self.graph.nodes[id];
        for &pool in &node.needs {
            let state = &mut self.pools[pool];
            if fixed {
                state.external_unknown += 1;
            } else {
                state.occupied += 1;
            }
        }
    }

    fn start(&mut self, id: Id) {
        let n = &self.graph.nodes[id];
        match self.run.duration(id, n.model) {
            Err((status, code)) => self.unknown(id, End::Gap(status, n.reason(code))),
            Ok(duration) => {
                let finish = self.now + duration;
                self.occupy(id, false);
                self.trace_start(id, finish);
                self.event(finish, Event::Finish(id));
            }
        }
    }

    fn start_running(&mut self, id: Id) {
        let n = &self.graph.nodes[id];
        let hold = n.step.and_then(|step| step.gate).filter(|gate| {
            gate.code == "waiting_owner"
                && gate.until.is_none()
                && !(self.conditional && gate.conditional)
        });
        if let Some(gate) = hold {
            self.occupy(id, true);
            self.finish(
                id,
                End::Gap(
                    Status::Unknown,
                    Reason {
                        fixed_hold: true,
                        ..n.reason(gate.code)
                    },
                ),
            );
        } else {
            self.start(id);
        }
    }

    fn trace_start(&mut self, id: Id, finish: u64) {
        let n = &self.graph.nodes[id];
        let Some(step) = n.step else {
            return;
        };
        let (source, samples) = n.model.source();
        let mut meta = Meta {
            lead: source == "lead",
            history: source == "history",
            samples,
            checks: true,
            instant_summary: step.role == Role::Summary && finish == self.now,
        };
        for &dep in &n.deps {
            meta.extend(self.traces[dep].meta);
        }
        let mut parent = n
            .deps
            .iter()
            .copied()
            .filter(|&i| matches!(self.ends[i], End::Value(_) | End::Actual(_)))
            .max_by_key(|&i| (severity(self.ends[i]), Reverse(i)));
        let mut delay = (!step.running)
            .then(|| self.gate(id, Option::is_some))
            .flatten()
            .filter(|r| r.until == Some(self.now));
        if let Some(pool) = self.waited[id]
            && let Some((from, at)) = self.pools[pool].released.filter(|(_, at)| *at == self.now)
        {
            delay = Some(Reason {
                code: "pool_busy",
                pool: Some(self.graph.input.pools[pool].id),
                until: Some(at),
                ..Reason::default()
            });
            if let Some(from) = from {
                parent = Some(from);
                meta.extend(self.traces[from].meta);
            }
        }
        self.traces[id] = Trace {
            span: Some((self.now, finish)),
            parent,
            delay,
            meta,
        };
    }

    fn finish(&mut self, id: Id, end: End<'a>) {
        self.ends[id] = end;
        for &next in &self.graph.nodes[id].next {
            if self.pending[next] == 0 {
                continue;
            }
            self.pending[next] -= 1;
            if self.pending[next] == 0 && self.graph.nodes[next].step.is_some_and(|s| !s.running) {
                self.ready.insert(next);
            }
        }
    }
}

fn may_compete(end: End) -> bool {
    matches!(end, End::Gap(Status::Unknown | Status::Reestimate, r) if !r.fixed_hold && r.code != "cancelled")
}

fn terminal<'a>(card: &Card<'a>) -> Option<End<'a>> {
    if card.cancelled {
        return Some(End::Gap(
            Status::Cancelled,
            Reason {
                code: "cancelled",
                card: Some(card.id),
                stage: Some(card.stage),
                ..Reason::default()
            },
        ));
    }
    card.actual.map(End::Actual)
}
