//! PR-05b, README §2.5б: время тика растёт линейно (с логарифмом) по каждому измерению входа — числу задач,
//! зависимостей и кандидатов одной задачи, числу кампаний. Сравниваются лучшие из повторов на удвоении размера.
use imperium_core::exec::limits::{Campaign, Fairness, Limits, Waiting};
use imperium_core::exec::queue::{TickPolicy, TickSnapshot, tick};
use imperium_core::exec::ready::{Dependency, QueueTask};
use imperium_core::exec::select_executor::{Candidate, CandidateState};
use imperium_core::exec::task_machine::{Availability, TaskPhase};
use std::hint::black_box;
use std::time::{Duration, Instant};

const NOISE_FLOOR: Duration = Duration::from_millis(10);
const HANG: Duration = Duration::from_secs(120);

fn candidate(i: usize) -> Candidate {
    Candidate {
        node_id: format!("n{i}"),
        host_id: format!("h{i}"),
        state: CandidateState::Ok,
    }
}

fn task(i: usize, campaign: String, priority: i64) -> QueueTask {
    QueueTask {
        id: format!("t{i:06}"),
        rev: 1,
        phase: TaskPhase::Ready,
        availability: Availability::Runnable,
        block_reason: None,
        has_live_assignment: false,
        priority,
        created_ms: i as u64,
        campaign_id: campaign,
        inputs_current: true,
        depends_on: Vec::new(),
        executors: vec![candidate(1)],
    }
}

fn campaign(id: String) -> Campaign {
    Campaign { id, pause: None }
}

fn snapshot(tasks: Vec<QueueTask>, campaigns: Vec<Campaign>) -> TickSnapshot {
    let capacity = tasks.len() as u32;
    TickSnapshot {
        tasks,
        campaigns,
        limits: Limits {
            parallel_capacity: capacity,
            parallel_used: 0,
        },
        fairness: Fairness::default(),
    }
}

/// Две кампании, большая всегда впереди: каждый третий слот — по справедливости.
fn many_tasks(n: usize) -> TickSnapshot {
    let tasks = (0..n)
        .map(|i| {
            let big = i % 8 != 0;
            task(i, if big { "big" } else { "small" }.into(), i64::from(big))
        })
        .collect();
    snapshot(
        tasks,
        vec![campaign("big".into()), campaign("small".into())],
    )
}

fn many_dependencies(n: usize) -> TickSnapshot {
    let mut one = task(0, "c".into(), 0);
    one.depends_on = (0..n)
        .map(|i| Dependency {
            task_id: format!("d{i}"),
            closed: true,
        })
        .collect();
    snapshot(vec![one], vec![campaign("c".into())])
}

fn many_executors(n: usize) -> TickSnapshot {
    let mut one = task(0, "c".into(), 0);
    one.executors = (0..n).map(candidate).collect();
    snapshot(vec![one], vec![campaign("c".into())])
}

/// Каждая кампания уже ждёт, причём с разных выдач: правило давности работает на каждом слоте.
fn many_campaigns(n: usize) -> TickSnapshot {
    let tasks = (0..n).map(|i| task(i, format!("c{i}"), 0)).collect();
    let campaigns = (0..n).map(|i| campaign(format!("c{i}"))).collect();
    let mut s = snapshot(tasks, campaigns);
    s.fairness = Fairness {
        last_campaign: Some("c0".into()),
        run: 5,
        slot_seq: n as u64,
        waiting: (0..n)
            .map(|i| Waiting {
                campaign_id: format!("c{i}"),
                since: (i % 7) as u64,
            })
            .collect(),
    };
    s
}

/// У всех задач одни и те же кандидаты: выбор пары с учётом прежних выдач тика.
fn many_tasks_many_executors(n: usize) -> TickSnapshot {
    let tasks = (0..n)
        .map(|i| {
            let mut t = task(i, "c".into(), 0);
            t.executors = (0..16).map(candidate).collect();
            t
        })
        .collect();
    snapshot(tasks, vec![campaign("c".into())])
}

fn best(input: &TickSnapshot) -> Duration {
    (0..5)
        .map(|_| {
            let start = Instant::now();
            black_box(
                tick(black_box(input), &TickPolicy { fair_run_limit: 2 }).expect("снимок принят"),
            );
            start.elapsed()
        })
        .min()
        .expect("есть повторы")
}

fn assert_grows_linearly(name: &str, build: fn(usize) -> TickSnapshot) {
    let started = Instant::now();
    let mut previous: Option<Duration> = None;
    for size in [4_000, 8_000, 16_000, 32_000] {
        let time = best(&build(size));
        eprintln!("{name} {size}: {time:?}");
        if let Some(before) = previous {
            assert!(
                time <= before.max(NOISE_FLOOR) * 3,
                "{name} {size}: {before:?} → {time:?}"
            );
        }
        previous = Some(time);
        assert!(started.elapsed() < HANG, "{name}: зависание");
    }
}

#[test]
fn tasks() {
    assert_grows_linearly("задачи", many_tasks);
}

#[test]
fn dependencies_of_one_task() {
    assert_grows_linearly("зависимости", many_dependencies);
}

#[test]
fn executors_of_one_task() {
    assert_grows_linearly("кандидаты", many_executors);
}

#[test]
fn tasks_with_shared_executors() {
    assert_grows_linearly("задачи с общими кандидатами", many_tasks_many_executors);
}

#[test]
fn campaigns() {
    assert_grows_linearly("кампании", many_campaigns);
}
