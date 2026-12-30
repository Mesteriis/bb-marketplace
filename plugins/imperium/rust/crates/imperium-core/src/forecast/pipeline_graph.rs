//! Проверка и нормализация входа. Преобразуем ключи в индексы до прогона.
use super::{Check, INVALID, LIMIT, MAX_MS, pipeline::*};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Graph<'a> {
    pub input: &'a Input<'a>,
    pub nodes: Vec<Node<'a>>,
    pub first: Vec<usize>,
    pub last: Vec<usize>,
    pub required: Vec<usize>,
}

fn unique<T: Ord>(items: impl IntoIterator<Item = T>) -> Check<()> {
    let mut keys = BTreeSet::new();
    if items.into_iter().all(|item| keys.insert(item)) {
        Ok(())
    } else {
        Err(INVALID)
    }
}

fn boundaries(input: &Input) -> Check<()> {
    if input.cards.len() > CARDS_LIMIT
        || input.cards.iter().map(|c| c.steps.len()).sum::<usize>() > STEPS_LIMIT
        || input.cards.iter().map(|c| c.after.len()).sum::<usize>() > EDGES_LIMIT
        || input.scenarios.len() > SCENARIO_LIMIT
    {
        return Err(LIMIT);
    }
    if input.as_of > MAX_MS || input.horizon > MAX_MS - input.as_of {
        return Err(LIMIT);
    }
    let pool_limits = input
        .pools
        .iter()
        .flat_map(|p| p.held_until.iter().flatten());
    let gates = input.gate.iter().chain(
        input
            .cards
            .iter()
            .flat_map(|card| card.steps.iter().filter_map(|s| s.gate.as_ref())),
    );
    if pool_limits
        .copied()
        .chain(gates.filter_map(|g| g.until))
        .any(|t| t > MAX_MS)
    {
        return Err(LIMIT);
    }
    unique(input.cards.iter().map(|c| c.id))?;
    unique(input.campaigns.iter().map(|c| c.id))?;
    if input.campaigns.iter().any(|c| {
        c.started > input.as_of
            || [c.author, c.review]
                .into_iter()
                .flatten()
                .any(|(at, _)| at > input.as_of)
    }) {
        return Err(INVALID);
    }
    unique(input.pools.iter().map(|p| p.id))?;
    unique(input.explain_cards.iter().copied())?;
    unique(input.scenarios.iter().map(|s| s.id))?;
    Ok(())
}

fn prepare_estimate(estimate: &mut Estimate) -> Check<()> {
    match estimate {
        Estimate::Triangle(t, _) if !t.is_sorted() || t[2] > MAX_TRIANGLE => Err(INVALID),
        Estimate::History(samples) => {
            if samples.len() > HISTORY_LIMIT || samples.iter().any(|&t| t > MAX_MS) {
                return Err(LIMIT);
            }
            samples.sort_unstable();
            Ok(())
        }
        _ => Ok(()),
    }
}

pub(super) fn prepare(input: &mut Input) -> Check<()> {
    boundaries(input)?;
    input
        .cards
        .sort_unstable_by_key(|c| (c.order, c.created, c.id));
    input.pools.sort_unstable_by_key(|p| p.id);
    input.scenarios.sort_unstable_by_key(|s| s.id);
    if input.ready_actual.is_some_and(|at| at > input.as_of) {
        return Err(INVALID);
    }
    for card in &mut input.cards {
        unique(card.steps.iter().map(|s| s.key))?;
        unique(card.after.iter().copied())?;
        let terminal = card.actual.is_some() || card.cancelled;
        if terminal != card.steps.is_empty()
            || card
                .actual
                .is_some_and(|at| at > input.as_of || card.cancelled)
            || card.created > input.as_of
            || (input.focus_campaign.is_some() && card.campaign.is_none())
            || (input
                .focus_campaign
                .is_some_and(|focus| Some(focus) != card.campaign)
                && (card.required || card.visible))
        {
            return Err(INVALID);
        }
        for (index, step) in card.steps.iter_mut().enumerate() {
            unique(step.needs.iter().copied())?;
            if (step.running && index != 0) || (!step.running && step.spent != Some(0)) {
                return Err(INVALID);
            }
            for estimate in step.estimate.iter_mut().chain(step.fallback.iter_mut()) {
                prepare_estimate(estimate)?;
            }
        }
    }
    Ok(())
}

impl<'a> Graph<'a> {
    pub(super) fn new(input: &'a Input<'a>) -> Check<Self> {
        let mut graph = Self {
            input,
            nodes: vec![],
            first: vec![],
            last: vec![],
            required: vec![],
        };
        for card in &input.cards {
            graph.add_card(card)?;
        }
        let by_id: BTreeMap<_, _> = input
            .cards
            .iter()
            .enumerate()
            .map(|(i, c)| (c.id, i))
            .collect();
        if input.explain_cards.iter().any(|id| !by_id.contains_key(id)) {
            return Err(INVALID);
        }
        for (i, card) in input.cards.iter().enumerate() {
            let first = graph.first[i];
            for parent in &card.after {
                let i = *by_id.get(parent).ok_or(INVALID)?;
                if card.campaign != input.cards[i].campaign {
                    return Err(INVALID);
                }
                let dep = graph.last[i];
                graph.nodes[first].deps.push(dep);
            }
            graph.nodes[first].deps.sort_unstable();
        }
        graph.connect()?;
        graph.validate_running()?;
        Ok(graph)
    }

    fn validate_running(&self) -> Check<()> {
        for &id in &self.first {
            let node = &self.nodes[id];
            if node.step.is_some_and(|step| step.running)
                && node
                    .deps
                    .iter()
                    .any(|&parent| self.nodes[parent].card.actual.is_none())
            {
                return Err(INVALID);
            }
        }
        Ok(())
    }

    fn add_card(&mut self, card: &'a Card<'a>) -> Check<()> {
        let first = self.nodes.len();
        self.first.push(first);
        if card.steps.is_empty() {
            self.nodes.push(Node {
                card,
                step: None,
                model: Model::Gap(Status::Unknown, "no_estimate"),
                needs: vec![],
                deps: vec![],
                next: vec![],
            });
        }
        for step in &card.steps {
            let id = self.nodes.len();
            let mut needs = Vec::with_capacity(step.needs.len());
            for pool in &step.needs {
                needs.push(
                    self.input
                        .pools
                        .binary_search_by_key(pool, |p| p.id)
                        .map_err(|_| INVALID)?,
                );
            }
            needs.sort_unstable();
            self.nodes.push(Node {
                card,
                step: Some(step),
                model: Model::new(step),
                needs,
                deps: (id != first).then(|| id - 1).into_iter().collect(),
                next: vec![],
            });
        }
        let last = self.nodes.len() - 1;
        self.last.push(last);
        if card.required {
            self.required.push(last);
        }
        Ok(())
    }

    fn connect(&mut self) -> Check<()> {
        let mut degree = Vec::with_capacity(self.nodes.len());
        let mut stack = Vec::new();
        for id in 0..self.nodes.len() {
            let deps = self.nodes[id].deps.clone();
            degree.push(deps.len());
            if deps.is_empty() {
                stack.push(id);
            }
            for parent in deps {
                self.nodes[parent].next.push(id);
            }
        }
        let mut visited = 0;
        while let Some(id) = stack.pop() {
            visited += 1;
            for &next in &self.nodes[id].next {
                degree[next] -= 1;
                if degree[next] == 0 {
                    stack.push(next);
                }
            }
        }
        if visited == self.nodes.len() {
            Ok(())
        } else {
            Err("task_graph_corrupt")
        }
    }

    pub(super) fn runs(&self) -> Check<(&'static str, Vec<Run>)> {
        if !self.input.scenarios.is_empty() {
            return Ok(("weighted_scenarios", self.weighted()?));
        }
        let varying = self.nodes.iter().filter(|n| n.model.varies()).count();
        let method = match varying {
            0 => "point",
            1 if !self.competes() => "exact",
            _ => "common_pace_100",
        };
        let ranks: Vec<_> = match method {
            "point" => vec![(100, 100)],
            "exact" => vec![(50, 50), (90, 50)],
            _ => (1..=100).map(|p| (p, 1)).collect(),
        };
        Ok((
            method,
            ranks
                .into_iter()
                .map(|(percentile, weight)| Run {
                    percentile,
                    weight,
                    overrides: None,
                })
                .collect(),
        ))
    }

    // Не считаем конкуренцией повторное использование места последовательными
    // шагами одной карточки. Межкарточное соперничество оцениваем консервативно.
    fn competes(&self) -> bool {
        let mut users = vec![BTreeSet::new(); self.input.pools.len()];
        for n in &self.nodes {
            for &id in &n.needs {
                users[id].insert(n.card.id);
            }
        }
        users.iter().zip(&self.input.pools).any(|(cards, pool)| {
            let occupied = pool
                .held_until
                .iter()
                .filter(|t| t.is_none_or(|t| t > self.input.as_of))
                .count();
            cards.len() > 1
                && pool
                    .capacity
                    .is_none_or(|cap| cap < (cards.len() + occupied) as u64)
        })
    }

    fn weighted(&self) -> Check<Vec<Run>> {
        let by_step: BTreeMap<_, _> = self
            .nodes
            .iter()
            .enumerate()
            .filter_map(|(id, n)| n.step.map(|step| ((n.card.id, step.key), id)))
            .collect();
        self.input
            .scenarios
            .iter()
            .map(|s| {
                if s.weight == 0 {
                    return Err(INVALID);
                }
                let mut overrides = BTreeMap::new();
                for &(card, step, duration) in &s.durations {
                    if duration.is_some_and(|t| t > MAX_MS) {
                        return Err(LIMIT);
                    }
                    let id = *by_step.get(&(card, step)).ok_or(INVALID)?;
                    if overrides.insert(id, duration).is_some() {
                        return Err(INVALID);
                    }
                }
                Ok(Run {
                    percentile: 100,
                    weight: s.weight,
                    overrides: Some(overrides),
                })
            })
            .collect()
    }
}

impl<'a> Graph<'a> {
    pub(super) fn conditions(&self) -> Vec<Reason<'a>> {
        let mut conditions = Vec::new();
        if let Some(gate) = self.input.gate.filter(|g| g.conditional) {
            conditions.push(Reason {
                code: gate.code,
                until: gate.until,
                ..Reason::default()
            });
        }
        conditions.extend(self.nodes.iter().filter_map(|n| {
            if !self.input.in_focus(n.card) {
                return None;
            }
            let g = n.step?.gate.filter(|g| g.conditional)?;
            Some(Reason {
                until: g.until,
                ..n.reason(g.code)
            })
        }));
        conditions
    }
}
