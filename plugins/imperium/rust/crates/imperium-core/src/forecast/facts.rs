//! Порядок источников и ревизий. Барьер между группами ревизий заменяет полное
//! двудольное множество рёбер, поэтому память линейна даже при множестве gap.
use super::*;
use std::collections::{BTreeMap, BTreeSet};
pub type Attempt<'a> = (usize, u64, Key<'a>, &'a str);
pub struct Event<'a> {
    pub attempt: Option<Attempt<'a>>,
    pub origin: &'a str,
    pub position: u64,
    pub id: &'a str,
    pub stamp: Stamp,
    pub rev: Option<u64>,
    pub data: Data<'a>,
}
pub enum Data<'a> {
    State(Option<&'a str>, &'a str, Option<&'a str>),
    Gap {
        start: u64,
        end: u64,
        reason: &'a str,
    },
    Turn {
        thread: &'a str,
        id: &'a str,
        no: u64,
        seq: u64,
        kind: &'a str,
        through: u64,
    },
    Interval(&'a str, u64, Option<u64>),
    Transition,
}

fn components(edges: &[Vec<usize>]) -> Vec<usize> {
    let mut back = vec![vec![]; edges.len()];
    let mut seen = vec![false; edges.len()];
    let mut order = vec![];
    for (i, next) in edges.iter().enumerate() {
        for &j in next {
            back[j].push(i)
        }
        let mut stack = vec![(i, false)];
        while let Some((v, exit)) = stack.pop() {
            if exit {
                order.push(v)
            } else if !seen[v] {
                seen[v] = true;
                stack.push((v, true));
                stack.extend(edges[v].iter().map(|&u| (u, false)))
            }
        }
    }
    let mut root = vec![usize::MAX; edges.len()];
    for i in order.into_iter().rev() {
        let mut stack = vec![i];
        while let Some(v) = stack.pop() {
            if root[v] == usize::MAX {
                root[v] = i;
                stack.extend(&back[v])
            }
        }
    }
    root
}

fn precedence<'a>(events: &[Event<'a>]) -> (Vec<Vec<usize>>, BTreeSet<Attempt<'a>>) {
    let mut edges = vec![vec![]; events.len()];
    let mut sources = BTreeMap::new();
    let mut attempts = BTreeMap::new();
    for (i, e) in events.iter().enumerate() {
        sources
            .entry(e.origin)
            .or_insert_with(Vec::new)
            .push((e.position, i));
        if let (Some(a), Some(r)) = (e.attempt, e.rev) {
            attempts
                .entry(a)
                .or_insert_with(BTreeMap::new)
                .entry(r)
                .or_insert_with(Vec::new)
                .push(i);
        }
    }
    for stream in sources.values_mut() {
        stream.sort_unstable();
        for w in stream.windows(2) {
            edges[w[0].1].push(w[1].1)
        }
    }
    let mut barriers = vec![];
    for (a, revs) in attempts {
        let groups: Vec<_> = revs.into_values().collect();
        for w in groups.windows(2) {
            let b = edges.len();
            barriers.push(a);
            for &i in &w[0] {
                edges[i].push(b)
            }
            edges.push(w[1].clone());
        }
    }
    let root = components(&edges);
    let mut conflicts = BTreeSet::new();
    for (i, list) in edges.iter_mut().enumerate() {
        list.retain(|&j| {
            let k = i.max(j);
            if k >= events.len() && root[i] == root[j] {
                conflicts.insert(barriers[k - events.len()]);
                false
            } else {
                true
            }
        });
    }
    (edges, conflicts)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Journal {
    Bb,
    Development,
}

pub fn fold<'a>(events: &[Event<'a>], at: u64) -> Check<BTreeMap<Attempt<'a>, Progress<'a>>> {
    fold_journal(events, at, Journal::Bb)
}

pub fn fold_journal<'a>(
    events: &[Event<'a>],
    at: u64,
    domain: Journal,
) -> Check<BTreeMap<Attempt<'a>, Progress<'a>>> {
    let (edges, conflicts) = precedence(events);
    let mut degree = vec![0; edges.len()];
    for &i in edges.iter().flatten() {
        degree[i] += 1
    }
    // Сначала открываем все доступные барьеры.
    let priority = |i: usize| {
        (
            events
                .get(i)
                .map(|e| (e.stamp.source, e.origin, e.position, e.id)),
            i,
        )
    };
    let mut ready: BTreeSet<_> = (0..edges.len())
        .filter(|&i| degree[i] == 0)
        .map(priority)
        .collect();
    let mut rows = BTreeMap::new();
    while let Some((_, i)) = ready.pop_first() {
        if let Some(e) = events.get(i)
            && let Some(a) = e.attempt
        {
            let row = rows.entry(a).or_insert_with(Progress::default);
            row.apply(e, conflicts.contains(&a), at, domain)?;
        }
        for &j in &edges[i] {
            degree[j] -= 1;
            if degree[j] == 0 {
                ready.insert(priority(j));
            }
        }
    }
    for row in rows.values_mut() {
        row.finish(at, domain)?
    }
    Ok(rows)
}
