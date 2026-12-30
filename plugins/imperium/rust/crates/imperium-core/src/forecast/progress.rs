//! Доказательство покрытия попытки и полуоткрытые интервалы.
use super::*;
use std::collections::BTreeSet;
type Boundary<'a> = (&'a str, &'a str, u64, &'a str, u64, u64);
// data-schema §0a.2. Проекция v1 также допускает создание сразу в running.
fn legal(from: Option<&str>, to: &str) -> bool {
    let Some(previous) = from else {
        return matches!(to, "queued" | "running");
    };
    if previous == to {
        return true;
    }
    match previous {
        "queued" => matches!(to, "dispatching" | "stop_requested" | "superseded"),
        "dispatching" => matches!(
            to,
            "running"
                | "unknown"
                | "failed_infra"
                | "stop_requested"
                | "lost"
                | "stopped"
                | "superseded"
        ),
        "running" => matches!(
            to,
            "awaiting_input"
                | "finished"
                | "failed_agent"
                | "failed_infra"
                | "lost"
                | "stop_requested"
                | "unknown"
                | "stopped"
                | "superseded"
        ),
        "awaiting_input" => matches!(
            to,
            "running"
                | "stop_requested"
                | "lost"
                | "unknown"
                | "failed_agent"
                | "failed_infra"
                | "stopped"
                | "superseded"
        ),
        "stop_requested" => matches!(
            to,
            "stopped"
                | "lost"
                | "unknown"
                | "finished"
                | "failed_agent"
                | "failed_infra"
                | "superseded"
        ),
        "lost" => matches!(
            to,
            "running"
                | "awaiting_input"
                | "finished"
                | "failed_agent"
                | "failed_infra"
                | "stopped"
                | "unknown"
                | "superseded"
        ),
        "unknown" => matches!(
            to,
            "dispatching"
                | "running"
                | "awaiting_input"
                | "finished"
                | "failed_agent"
                | "failed_infra"
                | "lost"
                | "stopped"
                | "superseded"
        ),
        _ => false,
    }
}

#[derive(Default)]
pub struct Progress<'a> {
    pub profile: Option<&'a str>,
    pub start: Option<Stamp>,
    pub intervals: Vec<(&'a str, u64, u64)>,
    pub active: Option<u64>,
    pub elapsed: Option<u64>,
    bad: bool,
    state_rev: u64,
    highest_rev: u64,
    development_start: Option<Stamp>,
    development: Vec<(u64, u64)>,
    delivered: std::collections::BTreeMap<u64, Boundary<'a>>,
    last: Option<u64>,
    state: Option<&'a str>,
    running: Option<u64>,
    runs: Vec<(u64, u64)>,
    turn: Option<&'a str>,
    turns: BTreeSet<&'a str>,
    thread: Option<&'a str>,
    seq: u64,
    through: u64,
    open: Option<u64>,
    paused: bool,
    boundaries: Vec<(u64, u64)>,
    issued: bool,
    ended: Option<u64>,
    gap_seq: Option<u64>,
    proof_seq: Option<u64>,
}
impl<'a> Progress<'a> {
    // D334: когнитивная сложность 12 на Rust 1.98.0 — известный долг.
    #[allow(clippy::cognitive_complexity)]
    pub(super) fn apply(
        &mut self,
        e: &Event<'a>,
        conflict: bool,
        at: u64,
        domain: Journal,
    ) -> Check<()> {
        if let Data::State(_, _, Some(p)) = e.data
            && self.profile.replace(p).is_some_and(|old| old != p)
        {
            return Err(INVALID);
        }
        self.bad |= conflict;
        if let Some(rev) = e.rev {
            self.bad |= rev == 0;
            self.highest_rev = self.highest_rev.max(rev);
        }
        let t = e.stamp.source;
        if let Data::Turn {
            thread,
            id,
            no,
            seq,
            kind,
            through,
        } = e.data
        {
            let boundary = (thread, id, no, kind, t, through);
            if let Some(old) = self.delivered.insert(seq, boundary) {
                return if old == boundary {
                    Ok(())
                } else {
                    Err(INVALID)
                };
            }
        }
        self.bad |= self.last.replace(t).is_some_and(|last| last > t);
        match e.data {
            Data::Gap { start, end, reason } => {
                self.bad |=
                    start > end || end > at || (e.rev.is_none() && reason != "unverified_turn");
                self.gap_seq = Some(self.gap_seq.unwrap_or(0).max(e.stamp.seq));
            }
            Data::State(from, to, _) => {
                self.bad |= e.rev != Some(self.state_rev + 1);
                self.state_rev = e.rev.unwrap_or(0);
                self.bad |= self.state != from || !legal(self.state, to);
                if matches!(
                    to,
                    "finished" | "stopped" | "failed_agent" | "failed_infra" | "superseded"
                ) {
                    self.ended.get_or_insert(t);
                }
                self.issued |= matches!(to, "dispatching" | "running" | "awaiting_input");
                if to == "running" {
                    self.running.get_or_insert(t);
                    self.start.get_or_insert(e.stamp);
                } else if let Some(s) = self.running.take() {
                    self.runs.push((s, t))
                }
                self.state = Some(to);
            }
            Data::Turn {
                thread,
                id,
                no,
                seq,
                kind,
                through,
            } => {
                self.bad |= self.thread.replace(thread).is_some_and(|old| old != thread)
                    || seq != self.seq + 1
                    || through < t;
                self.seq = seq;
                self.through = through;
                self.proof_seq = Some(e.stamp.seq);
                self.turn_boundary(id, no, kind, t);
            }
            Data::Interval(cat, s, end) => {
                let end = end.unwrap_or(at);
                self.bad |= s > end || end > at;
                if cat == "running" {
                    // Только журнал разработки может сам удостоверять активность.
                    if domain == Journal::Bb {
                        return Ok(());
                    }
                    if self.development_start.is_none_or(|old| s < old.source) {
                        self.development_start = Some(Stamp {
                            source: s,
                            ..e.stamp
                        });
                    }
                    self.development.push((s, end));
                } else {
                    self.intervals.push((cat, s, end));
                }
            }
            Data::Transition => {}
        }
        Ok(())
    }
    fn turn_boundary(&mut self, id: &'a str, no: u64, kind: &str, t: u64) {
        if kind == "start" {
            self.bad |= self.turn.is_some() || !self.turns.insert(id);
            self.turn = Some(id);
            self.open = Some(t);
        }
        self.bad |= self.turn != Some(id) || no != self.turns.len() as u64;
        match kind {
            "resume" => {
                self.bad |= !self.paused;
                self.open = Some(t);
                self.paused = false
            }
            "pause" | "end" => {
                if let Some(s) = self.open.take() {
                    self.boundaries.push((s, t))
                } else if kind == "pause" || !self.paused {
                    self.bad = true
                }
                self.paused = kind == "pause";
                if !self.paused {
                    self.turn = None
                }
            }
            _ => {}
        }
    }
    pub(super) fn finish(&mut self, at: u64, domain: Journal) -> Check<()> {
        if let Some(s) = self.running {
            self.runs.push((s, at))
        }
        if let Some(s) = self.open {
            self.boundaries.push((s, self.ended.unwrap_or(at)))
        }
        let standalone = domain == Journal::Development
            && self.state.is_none()
            && self.delivered.is_empty()
            && self.gap_seq.is_none();
        if standalone {
            self.start = self.development_start;
            self.boundaries = std::mem::take(&mut self.development);
            self.boundaries.sort_unstable();
            self.bad |= self.boundaries.windows(2).any(|w| w[0].1 > w[1].0);
            self.runs.clone_from(&self.boundaries);
        }
        let needs_stream = self.issued || !self.delivered.is_empty() || self.gap_seq.is_some();
        let stale = needs_stream
            && (self.seq == 0 || self.runs.is_empty() || self.through < self.ended.unwrap_or(at));
        let uncovered = self.gap_seq.is_some() && self.proof_seq <= self.gap_seq;
        let missing_state =
            !standalone && (self.state.is_none() || self.highest_rev > self.state_rev);
        if self.bad || missing_state || stale || uncovered {
            self.intervals.clear();
            return Ok(());
        }
        let mut active = 0u128;
        let mut j = 0;
        for &(s, end) in &self.runs {
            while j < self.boundaries.len() && self.boundaries[j].1 <= s {
                j += 1
            }
            for &(a, b) in &self.boundaries[j..] {
                if a >= end {
                    break;
                }
                let (l, r) = (s.max(a), end.min(b));
                if l < r {
                    active += u128::from(r - l);
                    self.intervals.push(("running", l, r))
                }
            }
        }
        self.intervals
            .sort_unstable_by_key(|&(cat, s, end)| (s, end, cat));
        if active > u128::from(MAX_MS) {
            return Err(LIMIT);
        }
        self.active = Some(active as u64);
        let first = self
            .intervals
            .first()
            .map(|v| v.1)
            .into_iter()
            .chain(self.start.map(|s| s.source))
            .min();
        let last = self
            .intervals
            .iter()
            .map(|v| v.2)
            .chain(self.last)
            .chain(self.turn.map(|_| self.ended.unwrap_or(at)))
            .max();
        self.elapsed = Some(last.zip(first).map_or(0, |(b, a)| b.saturating_sub(a)));
        Ok(())
    }
}

/// Строки прошлого входят в сумму, но не подтверждают текущую попытку.
pub fn stage_coverage<'a>(
    attempts: impl Iterator<Item = &'a Progress<'a>> + Clone,
    snapshot: Option<u64>,
    active_state: Option<&str>,
) -> Check<Option<u64>> {
    if let Some(state) = active_state {
        let mut live = attempts.clone().filter(|row| row.ended.is_none());
        let Some(current) = live.next() else {
            return Ok(None);
        };
        let compatible = current.state == Some("running")
            || (state == "paused" && current.state == Some("awaiting_input"));
        if live.next().is_some() || current.start.is_none() || !compatible {
            return Ok(None);
        }
    }
    stage_spent(attempts.map(|r| r.active), snapshot, active_state.is_some())
}
