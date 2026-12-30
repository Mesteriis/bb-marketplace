//! PR-05b (13а), D421: правило давности не даёт кампаниям голодать. Очереди не иссякают: на место выбранной
//! задачи встаёт новая задача той же кампании; `fairness` из ответа подаётся в следующий тик как есть.
use imperium_core::exec::decision::Intent;
use imperium_core::exec::limits::{Campaign, Fairness, Limits};
use imperium_core::exec::queue::{TickPolicy, TickSnapshot, tick};
use imperium_core::exec::ready::QueueTask;
use imperium_core::exec::select_executor::{Candidate, CandidateState};
use imperium_core::exec::task_machine::{Availability, TaskPhase};
use std::collections::BTreeMap;

/// Место задачи кампании `c` с порядковым номером `n` в очереди: (приоритет, время создания).
type Place = fn(c: u64, n: u64) -> (i64, u64);

/// Все задачи старшей кампании раньше задач младшей: разные приоритеты.
fn ranked(c: u64, n: u64) -> (i64, u64) {
    (100 - c as i64, n)
}

/// То же при равных приоритетах: кампания старше.
fn older(c: u64, n: u64) -> (i64, u64) {
    (0, c * 1_000_000 + n)
}

/// Равные приоритеты, задачи созданы вперемешку.
fn mixed(c: u64, n: u64) -> (i64, u64) {
    (0, n * 100 + c)
}

/// Две старшие кампании чередуются, третья младше.
fn two_over_one(c: u64, n: u64) -> (i64, u64) {
    (i64::from(c < 2), n * 100 + c)
}

fn task(campaign: u64, number: u64, place: Place) -> QueueTask {
    let (priority, created_ms) = place(campaign, number);
    QueueTask {
        id: format!("k{campaign}-{number:05}"),
        rev: 1,
        phase: TaskPhase::Ready,
        availability: Availability::Runnable,
        block_reason: None,
        has_live_assignment: false,
        priority,
        created_ms,
        campaign_id: format!("k{campaign}"),
        inputs_current: true,
        depends_on: Vec::new(),
        executors: vec![Candidate {
            node_id: "n1".into(),
            host_id: "h1".into(),
            state: CandidateState::Ok,
        }],
    }
}

/// Задача в снимке тика `number`: занятой кампании — с занятым исполнителем.
fn at_tick(task: &QueueTask, number: u64, busy: &impl Fn(u64, u64) -> bool) -> QueueTask {
    let mut seen = task.clone();
    if busy(
        number,
        seen.campaign_id[1..].parse().expect("номер кампании"),
    ) {
        seen.executors[0].state = CandidateState::Busy;
    }
    seen
}

struct Run {
    /// Кампания каждого слота и была ли причина `selected_fair`. Порядок — порядок выдачи, только пока за тик
    /// не больше одного слота: действия идут по очереди задач.
    slots: Vec<(String, bool)>,
    /// Наибольшее ожидание (в выдачах) у кампании, не получившей слота к концу тика.
    oldest: u64,
}

/// Заняты ли в тике `.0` все исполнители задач кампании `.1`.
type BusyAt = fn(u64, u64) -> bool;

fn never(_: u64, _: u64) -> bool {
    false
}

/// `capacity(tick)` — свободные слоты тика.
fn run(campaigns: u64, limit: u32, ticks: u64, capacity: impl Fn(u64) -> u32, place: Place) -> Run {
    contended(campaigns, limit, ticks, capacity, place, never)
}

fn contended(
    campaigns: u64,
    limit: u32,
    ticks: u64,
    capacity: impl Fn(u64) -> u32,
    place: Place,
    busy: impl Fn(u64, u64) -> bool,
) -> Run {
    // В очереди каждой кампании всегда достаточно задач на весь тик.
    let depth = 4;
    let mut waiting: BTreeMap<String, QueueTask> = BTreeMap::new();
    let mut next = vec![0u64; campaigns as usize];
    let mut add = |waiting: &mut BTreeMap<String, QueueTask>, c: u64| {
        let t = task(c, next[c as usize], place);
        next[c as usize] += 1;
        waiting.insert(t.id.clone(), t);
    };
    for _ in 0..depth {
        for c in 0..campaigns {
            add(&mut waiting, c);
        }
    }
    let mut fairness = Fairness::default();
    let mut slots = Vec::new();
    let mut oldest = 0;
    for number in 0..ticks {
        let snapshot = TickSnapshot {
            tasks: waiting
                .values()
                .map(|t| at_tick(t, number, &busy))
                .collect(),
            campaigns: (0..campaigns)
                .map(|c| Campaign {
                    id: format!("k{c}"),
                    pause: None,
                })
                .collect(),
            limits: Limits {
                parallel_capacity: capacity(number),
                parallel_used: 0,
            },
            fairness: fairness.clone(),
        };
        let result = tick(
            &snapshot,
            &TickPolicy {
                fair_run_limit: limit,
            },
        )
        .expect("снимок принят");
        // Порядок действий — порядок очереди; порядок выдач восстанавливается по одному слоту на тик либо
        // не важен (считаются числа).
        for action in &result.decision.actions {
            if action.intent == Intent::CreateAssignment {
                let taken = waiting.remove(&action.task_id).expect("задача очереди");
                slots.push((taken.campaign_id.clone(), action.reason == "selected_fair"));
                add(
                    &mut waiting,
                    taken.campaign_id[1..].parse().expect("номер кампании"),
                );
            }
        }
        fairness = result.fairness;
        let ages = fairness.waiting.iter().map(|w| fairness.slot_seq - w.since);
        oldest = ages.fold(oldest, u64::max);
    }
    Run { slots, oldest }
}

fn counts(run: &Run, campaigns: u64) -> Vec<usize> {
    (0..campaigns)
        .map(|c| {
            run.slots
                .iter()
                .filter(|(k, _)| *k == format!("k{c}"))
                .count()
        })
        .collect()
}

/// Наибольшее число выдач от слота кампании до следующего её слота.
fn between(run: &Run, name: &str) -> usize {
    let at: Vec<usize> = (0..run.slots.len())
        .filter(|&i| run.slots[i].0 == name)
        .collect();
    at.windows(2).map(|w| w[1] - w[0]).max().unwrap_or(0)
}

/// Наибольшее число выдач между слотами кампании, считая ожидание первого.
fn gaps(run: &Run, campaigns: u64) -> Vec<usize> {
    (0..campaigns)
        .map(|c| {
            let name = format!("k{c}");
            let mut last = 0;
            let mut widest = 0;
            for (i, (k, _)) in run.slots.iter().enumerate() {
                if *k == name {
                    widest = widest.max(i + 1 - last);
                    last = i + 1;
                }
            }
            widest.max(run.slots.len() - last)
        })
        .collect()
}

#[test]
fn three_and_five_campaigns_older_first() {
    let table: [(u64, u32, &[usize], &[usize]); 6] = [
        (3, 1, &[150, 75, 75], &[2, 4, 4]),
        (3, 2, &[200, 50, 50], &[2, 6, 6]),
        (3, 3, &[225, 38, 37], &[2, 8, 8]),
        (5, 1, &[150, 38, 38, 37, 37], &[2, 8, 8, 8, 8]),
        (5, 2, &[200, 25, 25, 25, 25], &[2, 12, 12, 12, 12]),
        (5, 3, &[225, 19, 19, 19, 18], &[2, 16, 16, 16, 16]),
    ];
    for place in [ranked as Place, older as Place] {
        for (campaigns, limit, slots, widest) in table {
            let result = run(campaigns, limit, 300, |_| 1, place);
            assert_eq!(counts(&result, campaigns), slots, "K={campaigns} L={limit}");
            assert_eq!(gaps(&result, campaigns), widest, "K={campaigns} L={limit}");
        }
    }
}

#[test]
fn mixed_creation_times_share_evenly_without_fairness() {
    let result = run(3, 2, 300, |_| 1, mixed);
    assert_eq!(counts(&result, 3), [100, 100, 100]);
    assert!(result.slots.iter().all(|(_, fair)| !fair));
}

#[test]
fn a_junior_campaign_behind_two_alternating_ones_is_served() {
    let result = run(3, 2, 300, |_| 1, two_over_one);
    assert_eq!(counts(&result, 3), [129, 129, 42]);
    assert_eq!(gaps(&result, 3)[2], 7);
}

#[test]
fn three_slots_a_tick_and_two_campaigns() {
    assert_eq!(counts(&run(3, 2, 300, |_| 3, ranked), 3), [600, 150, 150]);
    assert_eq!(counts(&run(2, 2, 300, |_| 1, ranked), 2), [200, 100]);
}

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

/// Приоритет каждой задачи и порядок создания — случайные, но повторяемые.
fn scattered(c: u64, n: u64) -> (i64, u64) {
    let mut rng = Lcg(c * 7_919 + n * 104_729 + 3);
    (rng.below(4) as i64, rng.below(1_000))
}

/// У кампании с большим номером все задачи младше — но не всегда по одному и тому же признаку.
fn steep(c: u64, n: u64) -> (i64, u64) {
    (-(c as i64) * 3 - i64::from(n.is_multiple_of(2)), n)
}

/// Граница карточки при кандидате у каждой кампании (`P = K`): `(P − 1) · (L + 1) + P − 1`.
fn bound(campaigns: u64, limit: u32) -> usize {
    ((campaigns - 1) * (u64::from(limit) + 1) + campaigns - 1) as usize
}

const PLACES: [Place; 5] = [ranked, older, mixed, scattered, steep];

/// Случайная, но повторяемая ёмкость тика от 0 до `most`.
fn varying(seed: usize, most: u64) -> impl Fn(u64) -> u32 {
    move |t| Lcg(seed as u64 * 1_000 + t + 1).below(most + 1) as u32
}

#[test]
fn every_campaign_gets_a_slot_within_the_bound() {
    for campaigns in 2..=8u64 {
        for limit in 1..=4u32 {
            let mut widest = 0;
            for (seed, place) in PLACES.into_iter().enumerate() {
                // Один слот за тик и тики без свободных слотов: порядок слотов — порядок выдачи.
                for result in [
                    run(campaigns, limit, 400, |_| 1, place),
                    run(campaigns, limit, 800, varying(seed, 1), place),
                ] {
                    widest = widest.max(gaps(&result, campaigns).into_iter().max().unwrap_or(0));
                }
            }
            eprintln!(
                "разрыв K={campaigns} L={limit}: {widest} из {}",
                bound(campaigns, limit)
            );
            assert!(
                widest <= bound(campaigns, limit),
                "K={campaigns} L={limit}: {widest}"
            );
        }
    }
}

#[test]
fn with_several_slots_a_tick_nobody_is_left_waiting_past_the_bound() {
    for campaigns in 2..=8u64 {
        for limit in 1..=4u32 {
            for (seed, place) in PLACES.into_iter().enumerate() {
                for result in [
                    run(campaigns, limit, 200, |_| 3, place),
                    run(campaigns, limit, 400, varying(seed, 3), place),
                ] {
                    assert!(
                        (result.oldest as usize) < bound(campaigns, limit),
                        "K={campaigns} L={limit}: ждёт {}",
                        result.oldest
                    );
                    assert!(counts(&result, campaigns).iter().all(|&n| n > 0));
                }
            }
        }
    }
}

// --- (13б) занятые узлы стаж не отнимают (ревью T1303); числа плана, не из кода ядра ---------

/// Каждый второй тик заняты все.
fn every_other(t: u64, _: u64) -> bool {
    t % 2 == 1
}

/// Каждый второй тик занята только третья кампания.
fn third_every_other(t: u64, c: u64) -> bool {
    c == 2 && t % 2 == 1
}

#[test]
fn all_executors_busy_every_other_tick_keep_the_waiting() {
    let result = contended(3, 2, 600, |_| 1, older, every_other as BusyAt);
    assert_eq!(counts(&result, 3), [200, 50, 50]);
    assert_eq!(gaps(&result, 3), [2, 6, 6]);
}

#[test]
fn a_campaign_busy_every_other_tick_is_not_starved() {
    let result = contended(3, 2, 600, |_| 1, older, third_every_other as BusyAt);
    assert_eq!(counts(&result, 3), [302, 150, 148]);
    // «Разрыв между слотами» плана — 6; первого слота от пустого состояния третья ждёт 7, в границе 8.
    assert_eq!(between(&result, "k2"), 6);
    assert_eq!(gaps(&result, 3)[2], 7);
}

/// Та же занятость в чётных тиках.
fn third_every_even(t: u64, c: u64) -> bool {
    c == 2 && t.is_multiple_of(2)
}

#[test]
fn the_other_phase_of_the_busy_campaign() {
    let result = contended(3, 2, 600, |_| 1, older, third_every_even as BusyAt);
    assert_eq!(counts(&result, 3), [301, 150, 149]);
}

#[test]
fn a_campaign_busy_for_fifty_ticks_takes_the_first_slot_when_free() {
    // Тики 0…49 третья занята, тик 50 — пятьдесят первый.
    let result = contended(3, 2, 51, |_| 1, older, |t, c| c == 2 && t < 50);
    assert_eq!(result.slots[50], ("k2".to_string(), true));
    assert_eq!(counts(&result, 3)[2], 1);
}

// --- граница по кампаниям с претендентами (ревью T1303-r1, D428) -----------------------------

/// Повторяемое независимое значение на тройку (зерно, тик, кампания): соседние тики не связаны (splitmix64).
fn scramble(seed: u64, tick: u64, campaign: u64) -> u64 {
    let mut x = (seed << 40 ^ tick << 8 ^ campaign).wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

/// Пять кампаний, претендент у каждой в каждом тике; кандидат — у случайной части, `odds` из 8. Возвращает
/// наибольшее число выдач подряд, в которых кампания имела кандидата и слота не получила.
fn worst_miss(limit: u32, seed: u64, odds: u64, place: Place) -> usize {
    let busy = move |t: u64, c: u64| scramble(seed, t, c) % 8 >= odds;
    let ticks = 3_000;
    let result = contended(5, limit, ticks, |_| 1, place, busy);
    let mut issued = result.slots.iter();
    let mut missed = [0usize; 5];
    let mut worst = 0;
    for t in 0..ticks {
        let candidates: Vec<u64> = (0..5).filter(|&c| !busy(t, c)).collect();
        if candidates.is_empty() {
            continue;
        }
        let taken = &issued.next().expect("слот тика с кандидатом").0;
        for c in 0..5 {
            let waits = !busy(t, c) && *taken != format!("k{c}");
            missed[c as usize] = if waits { missed[c as usize] + 1 } else { 0 };
        }
        worst = worst.max(missed.into_iter().max().unwrap_or(0));
    }
    assert!(issued.next().is_none(), "слот без кандидата");
    worst
}

#[test]
fn a_campaign_that_keeps_a_candidate_is_bounded_by_the_claimants() {
    // Наибольшее в этом случайном переборе при P = 5 (границы плана — 11, 15, 19).
    for (limit, found) in [(1u32, 8usize), (2, 12), (3, 16)] {
        let mut worst = 0;
        for seed in 0..40 {
            for odds in [1, 2, 4, 6, 7] {
                let place = PLACES[(seed % 5) as usize];
                worst = worst.max(worst_miss(limit, seed, odds, place));
            }
        }
        assert_eq!(worst, found, "L={limit}");
    }
}

// --- худшие пути пяти кампаний: пропуск достигает точного максимума ---------------------------

/// Тик пути: маска кампаний, перед ним заменённых новыми; маска кампаний с кандидатом; первая по очереди; получающая
/// слот (при равном ожидании она стоит в очереди второй).
type Step = (u8, u8, u8, u8);

/// (`fair_run_limit`, пропуск первой кампании, путь). Найдены перебором по правилу карточки, не по коду ядра. Первые
/// три — кампании постоянные (10 / 14 / 18), последние три — ушедшую сменяет новая: ровно граница плана
/// `(P − 1)·(L + 1) + P − 2` (11 / 15 / 19).
const WORST: [(u32, usize, &[Step]); 6] = [
    (
        1,
        10,
        &[
            (0, 3, 1, 1),
            (0, 5, 2, 2),
            (0, 7, 1, 1),
            (0, 7, 2, 2),
            (0, 15, 1, 1),
            (0, 15, 2, 2),
            (0, 31, 1, 1),
            (0, 31, 2, 2),
            (0, 9, 3, 3),
            (0, 17, 4, 4),
        ],
    ),
    (
        2,
        14,
        &[
            (0, 3, 1, 1),
            (0, 3, 1, 1),
            (0, 5, 2, 2),
            (0, 7, 2, 2),
            (0, 7, 1, 1),
            (0, 7, 1, 1),
            (0, 15, 2, 2),
            (0, 15, 2, 2),
            (0, 15, 1, 1),
            (0, 31, 1, 1),
            (0, 31, 2, 2),
            (0, 31, 2, 2),
            (0, 9, 3, 3),
            (0, 17, 4, 4),
        ],
    ),
    (
        3,
        18,
        &[
            (0, 3, 1, 1),
            (0, 3, 1, 1),
            (0, 3, 1, 1),
            (0, 5, 2, 2),
            (0, 7, 2, 2),
            (0, 7, 2, 2),
            (0, 7, 1, 1),
            (0, 7, 1, 1),
            (0, 15, 1, 1),
            (0, 15, 2, 2),
            (0, 15, 2, 2),
            (0, 15, 2, 2),
            (0, 31, 1, 1),
            (0, 31, 1, 1),
            (0, 31, 1, 1),
            (0, 31, 2, 2),
            (0, 9, 3, 3),
            (0, 17, 4, 4),
        ],
    ),
    (
        1,
        11,
        &[
            (0, 3, 1, 1),
            (2, 3, 1, 1),
            (2, 7, 1, 1),
            (2, 7, 1, 1),
            (2, 15, 1, 1),
            (2, 15, 1, 1),
            (2, 31, 1, 1),
            (2, 31, 1, 1),
            (0, 5, 2, 2),
            (0, 9, 3, 3),
            (0, 17, 4, 4),
        ],
    ),
    (
        2,
        15,
        &[
            (0, 3, 1, 1),
            (0, 3, 1, 1),
            (2, 3, 1, 1),
            (0, 7, 1, 1),
            (2, 7, 1, 1),
            (0, 7, 1, 1),
            (2, 15, 1, 1),
            (0, 15, 1, 1),
            (2, 15, 1, 1),
            (0, 31, 1, 1),
            (2, 31, 1, 1),
            (0, 31, 1, 1),
            (0, 5, 2, 2),
            (0, 9, 3, 3),
            (0, 17, 4, 4),
        ],
    ),
    (
        3,
        19,
        &[
            (0, 3, 1, 1),
            (2, 3, 1, 1),
            (0, 3, 1, 1),
            (0, 3, 1, 1),
            (2, 7, 1, 1),
            (0, 7, 1, 1),
            (0, 7, 1, 1),
            (2, 7, 1, 1),
            (0, 15, 1, 1),
            (0, 15, 1, 1),
            (2, 15, 1, 1),
            (0, 15, 1, 1),
            (0, 31, 1, 1),
            (2, 31, 1, 1),
            (0, 31, 1, 1),
            (0, 31, 1, 1),
            (0, 5, 2, 2),
            (0, 9, 3, 3),
            (0, 17, 4, 4),
        ],
    ),
];

/// Снимок тика: у каждой из пяти кампаний одна задача-претендент; её идентификатор называет поколение кампании.
fn step_snapshot(names: &[String], step: Step, fairness: Fairness) -> TickSnapshot {
    let (_, candidates, first, chosen) = step;
    let tasks = (0..5u8).map(|c| {
        let mut t = task(u64::from(c), 0, older);
        t.campaign_id = names[usize::from(c)].clone();
        t.priority = i64::from(c == first) * 2 + i64::from(c == chosen);
        t.created_ms = u64::from(c);
        if candidates >> c & 1 == 0 {
            t.executors[0].state = CandidateState::Busy;
        }
        t
    });
    TickSnapshot {
        tasks: tasks.collect(),
        campaigns: names
            .iter()
            .map(|id| Campaign {
                id: id.clone(),
                pause: None,
            })
            .collect(),
        limits: Limits {
            parallel_capacity: 1,
            parallel_used: 0,
        },
        fairness,
    }
}

/// Проходит путь на ядре и возвращает наибольшее число выдач подряд мимо первой кампании при её кандидате.
fn replay(limit: u32, path: &[Step]) -> usize {
    let mut names: Vec<String> = (0..5).map(|c| format!("k{c}-0")).collect();
    let mut fairness = Fairness::default();
    let (mut missed, mut worst) = (0, 0);
    for (number, &step) in path.iter().enumerate() {
        let (replaced, candidates, _, chosen) = step;
        for c in (0..5).filter(|c| replaced >> c & 1 == 1) {
            names[c] = format!("k{c}-{number}");
        }
        let policy = TickPolicy {
            fair_run_limit: limit,
        };
        let result = tick(&step_snapshot(&names, step, fairness), &policy).expect("снимок принят");
        let taken = &result.placements[0].task_id;
        assert_eq!(taken, &format!("k{chosen}-00000"), "шаг {number}");
        let waits = candidates & 1 == 1 && chosen != 0;
        missed = if waits { missed + 1 } else { 0 };
        worst = worst.max(missed);
        fairness = result.fairness;
    }
    worst
}

#[test]
fn the_worst_paths_of_five_campaigns_reach_the_exact_maximum() {
    for (limit, miss, path) in WORST {
        assert_eq!(replay(limit, path), miss, "L={limit}");
    }
}
