//! PR-05b (8): 100 000 случайных снимков из зёрен 1…1000 — без паники, детерминированно и с инвариантами выдачи.
use imperium_core::exec::decision::Intent;
use imperium_core::exec::limits::{Campaign, Fairness, Limits, Pause, Waiting};
use imperium_core::exec::queue::{Tick, TickPolicy, TickSnapshot, tick};
use imperium_core::exec::ready::{Dependency, QueueTask};
use imperium_core::exec::select_executor::{Candidate, CandidateState};
use imperium_core::exec::task_machine::{Availability, TaskPhase};

struct Lcg(u64);

impl Lcg {
    fn below(&mut self, limit: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        (self.0 >> 33) % limit
    }
}

fn candidate(rng: &mut Lcg) -> Candidate {
    let states = [
        CandidateState::Ok,
        CandidateState::NodeUnreachable,
        CandidateState::NodeIncompatible,
        CandidateState::Busy,
    ];
    Candidate {
        node_id: format!("n{}", rng.below(3)),
        host_id: format!("h{}", rng.below(3)),
        state: states[rng.below(4) as usize],
    }
}

/// Пары без повторов; повтор изредка оставляется, чтобы отказ тоже проверялся.
fn candidates(rng: &mut Lcg) -> Vec<Candidate> {
    let mut list: Vec<Candidate> = (0..rng.below(4)).map(|_| candidate(rng)).collect();
    if rng.below(50) != 0 {
        let mut seen = std::collections::BTreeSet::new();
        list.retain(|c| seen.insert((c.node_id.clone(), c.host_id.clone())));
    }
    list
}

/// Иногда намеренно негодный: пустой или повторный id, причина без пары, незнакомая кампания.
fn task(rng: &mut Lcg, i: u64) -> QueueTask {
    let availability = if rng.below(4) == 0 {
        Availability::Paused
    } else {
        Availability::Runnable
    };
    let reason = (availability == Availability::Paused).then_some("paused_by_owner");
    QueueTask {
        id: match rng.below(200) {
            0 => String::new(),
            1 => "t0".into(),
            _ => format!("t{i}"),
        },
        rev: rng.below(5),
        phase: if rng.below(5) == 0 {
            TaskPhase::Work
        } else {
            TaskPhase::Ready
        },
        availability,
        block_reason: if rng.below(100) == 0 { None } else { reason },
        has_live_assignment: rng.below(6) == 0,
        priority: rng.below(5) as i64 - 2,
        created_ms: rng.below(4),
        // Изредка — кампания вне снимка.
        campaign_id: format!("c{}", if rng.below(20) == 0 { 3 } else { i % 3 }),
        inputs_current: rng.below(8) != 0,
        depends_on: (0..rng.below(3))
            .map(|d| Dependency {
                task_id: format!("d{d}"),
                closed: rng.below(4) != 0,
            })
            .collect(),
        executors: candidates(rng),
    }
}

/// Изредка негодное: незнакомая кампания или ожидание из будущего.
fn waiting(rng: &mut Lcg, slot_seq: u64) -> Vec<Waiting> {
    let mut list = Vec::new();
    for i in 0..3 {
        if rng.below(2) == 0 {
            let campaign = if rng.below(60) == 0 { 7 } else { i };
            let future = rng.below(60) == 0;
            let since = if future {
                slot_seq + 1
            } else {
                rng.below(slot_seq + 1)
            };
            list.push(Waiting {
                campaign_id: format!("c{campaign}"),
                since,
            });
        }
    }
    list
}

fn fairness(rng: &mut Lcg) -> Fairness {
    let slot_seq = rng.below(30);
    let last = (rng.below(3) != 0).then(|| format!("c{}", rng.below(3)));
    Fairness {
        run: if last.is_some() {
            rng.below(5) as u32
        } else {
            0
        },
        last_campaign: last,
        slot_seq,
        waiting: waiting(rng, slot_seq),
    }
}

fn snapshot(rng: &mut Lcg) -> TickSnapshot {
    TickSnapshot {
        tasks: (0..rng.below(8)).map(|i| task(rng, i)).collect(),
        campaigns: (0..3)
            .map(|i| Campaign {
                id: format!("c{i}"),
                pause: (rng.below(6) == 0).then_some(Pause::Unverified),
            })
            .collect(),
        limits: Limits {
            parallel_capacity: rng.below(6) as u32,
            parallel_used: rng.below(3) as u32,
        },
        fairness: fairness(rng),
    }
}

/// В очереди тика — задачи фазы `ready` без живого назначения.
fn queued(task: &QueueTask) -> bool {
    task.phase == TaskPhase::Ready && !task.has_live_assignment
}

fn count(t: &Tick, intent: Intent) -> usize {
    t.decision
        .actions
        .iter()
        .filter(|a| a.intent == intent)
        .count()
}

fn check(s: &TickSnapshot, t: &Tick) {
    let starts = count(t, Intent::CreateAssignment);
    assert!(starts <= s.limits.free_slots() as usize);
    assert_eq!(starts, count(t, Intent::ReserveSlot));
    let started: Vec<&str> = t
        .decision
        .actions
        .iter()
        .filter(|a| a.intent == Intent::CreateAssignment)
        .map(|a| a.task_id.as_str())
        .collect();
    let placed: Vec<&str> = t.placements.iter().map(|p| p.task_id.as_str()).collect();
    assert_eq!(started, placed);
    check_order(s, t);
    assert_eq!(t.fairness.slot_seq, s.fairness.slot_seq + starts as u64);
    assert!(
        t.fairness
            .waiting
            .iter()
            .all(|w| w.since <= t.fairness.slot_seq)
    );
    let queued = s.tasks.iter().filter(|x| queued(x)).count();
    assert_eq!(starts + count(t, Intent::WaitUntil), queued);
    assert_eq!(t.decision.preconditions.len(), queued);
    for p in &t.placements {
        let owner = s
            .tasks
            .iter()
            .find(|x| x.id == p.task_id)
            .expect("задача снимка");
        assert_ne!(owner.availability, Availability::Paused);
        assert!(owner.depends_on.iter().all(|d| d.closed) && owner.inputs_current);
        assert!(owner.executors.iter().any(|c| {
            c.state == CandidateState::Ok && c.node_id == p.node_id && c.host_id == p.host_id
        }));
    }
}

/// Задачи в ответе — в порядке очереди; у выбранной `reserve_slot` стоит прямо перед `create_assignment`.
fn check_order(s: &TickSnapshot, t: &Tick) {
    let mut queue: Vec<&QueueTask> = s.tasks.iter().filter(|x| queued(x)).collect();
    queue.sort_by(|a, b| {
        b.priority
            .cmp(&a.priority)
            .then(a.created_ms.cmp(&b.created_ms))
            .then(a.id.cmp(&b.id))
    });
    let mut listed: Vec<&str> = t
        .decision
        .actions
        .iter()
        .map(|a| a.task_id.as_str())
        .collect();
    listed.dedup();
    assert_eq!(
        listed,
        queue.iter().map(|x| x.id.as_str()).collect::<Vec<_>>()
    );
    for (i, action) in t.decision.actions.iter().enumerate() {
        if action.intent == Intent::CreateAssignment {
            let before = &t.decision.actions[i - 1];
            assert_eq!(
                (before.intent, &before.task_id),
                (Intent::ReserveSlot, &action.task_id)
            );
        }
    }
}

#[test]
fn hundred_thousand_inputs_from_1000_seeds() {
    let (mut calls, mut accepted) = (0, 0);
    for seed in 1..=1000u64 {
        let mut rng = Lcg(seed);
        for _ in 0..100 {
            let s = snapshot(&mut rng);
            let policy = TickPolicy {
                fair_run_limit: rng.below(4) as u32,
            };
            let first = tick(&s, &policy);
            assert_eq!(first, tick(&s, &policy), "seed {seed}");
            if let Ok(t) = &first {
                check(&s, t);
                accepted += 1;
            }
            calls += 1;
        }
    }
    assert_eq!(calls, 100_000);
    assert!(accepted > 15_000, "годных снимков мало: {accepted}");
}
