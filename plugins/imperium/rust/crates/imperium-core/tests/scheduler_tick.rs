//! PR-05b: тик планировщика — проверки (1)–(6) карточки и P6B-01 (3) (справедливость). Ожидания — литералы.
use imperium_core::exec::decision::Intent::{CreateAssignment, ReserveSlot, WaitUntil};
use imperium_core::exec::decision::{Intent, Precondition};
use imperium_core::exec::limits::{Campaign, Fairness, Limits, Pause, Waiting};
use imperium_core::exec::queue::{Placement, Tick, TickError, TickPolicy, TickSnapshot, tick};
use imperium_core::exec::ready::{Dependency, QueueTask};
use imperium_core::exec::select_executor::{Candidate, CandidateState};
use imperium_core::exec::task_machine::{Availability, TaskPhase};

const POLICY: TickPolicy = TickPolicy { fair_run_limit: 2 };

fn candidate(node: &str, host: &str, state: CandidateState) -> Candidate {
    Candidate {
        node_id: node.into(),
        host_id: host.into(),
        state,
    }
}

fn ok(node: &str, host: &str) -> Candidate {
    candidate(node, host, CandidateState::Ok)
}

fn task(id: &str) -> QueueTask {
    QueueTask {
        id: id.into(),
        rev: 1,
        phase: TaskPhase::Ready,
        availability: Availability::Runnable,
        block_reason: None,
        has_live_assignment: false,
        priority: 0,
        created_ms: 0,
        campaign_id: "c".into(),
        inputs_current: true,
        depends_on: Vec::new(),
        executors: vec![ok("n1", "h1")],
    }
}

fn of(campaign: &str, id: &str, priority: i64) -> QueueTask {
    QueueTask {
        campaign_id: campaign.into(),
        priority,
        ..task(id)
    }
}

fn blocked(id: &str, availability: Availability, reason: &'static str) -> QueueTask {
    QueueTask {
        availability,
        block_reason: Some(reason),
        ..task(id)
    }
}

fn campaign(id: &str) -> Campaign {
    Campaign {
        id: id.into(),
        pause: None,
    }
}

/// Состояние после `run` выдач подряд кампании `last`.
fn after(mut snapshot: TickSnapshot, last: &str, run: u32) -> TickSnapshot {
    snapshot.fairness = Fairness {
        last_campaign: Some(last.into()),
        run,
        slot_seq: u64::from(run),
        waiting: Vec::new(),
    };
    snapshot
}

/// Кампании снимка — все, названные задачами: без паузы; состояние справедливости пустое.
fn snapshot(tasks: Vec<QueueTask>, capacity: u32) -> TickSnapshot {
    let ids: std::collections::BTreeSet<&str> =
        tasks.iter().map(|t| t.campaign_id.as_str()).collect();
    let campaigns = ids.into_iter().map(campaign).collect();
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

fn with_campaigns(mut snapshot: TickSnapshot, campaigns: Vec<Campaign>) -> TickSnapshot {
    snapshot.campaigns = campaigns;
    snapshot
}

fn run(snapshot: &TickSnapshot) -> Tick {
    tick(snapshot, &POLICY).expect("снимок принят")
}

type Act = (String, Intent, &'static str);

fn acts(t: &Tick) -> Vec<Act> {
    t.decision
        .actions
        .iter()
        .map(|a| (a.task_id.clone(), a.intent, a.reason))
        .collect()
}

fn chosen(id: &str, reason: &'static str) -> [Act; 2] {
    [
        (id.into(), ReserveSlot, reason),
        (id.into(), CreateAssignment, reason),
    ]
}

fn waits(id: &str, reason: &'static str) -> Act {
    (id.into(), WaitUntil, reason)
}

/// Причина выбора по задачам: только пары create_assignment + reserve_slot.
fn picks(t: &Tick) -> Vec<(String, &'static str)> {
    t.decision
        .actions
        .iter()
        .filter(|a| a.intent == CreateAssignment)
        .map(|a| (a.task_id.clone(), a.reason))
        .collect()
}

fn pick(id: &str, reason: &'static str) -> (String, &'static str) {
    (id.into(), reason)
}

// --- (9) сквозной литерал карточки (D406) ------------------------------------------------

#[test]
fn the_end_to_end_literal_of_the_card() {
    let t1 = QueueTask {
        rev: 3,
        created_ms: 1000,
        campaign_id: "c1".into(),
        depends_on: vec![Dependency {
            task_id: "t0".into(),
            closed: true,
        }],
        executors: vec![ok("n1", "h1"), candidate("n2", "h1", CandidateState::Busy)],
        ..task("t1")
    };
    let result = run(&with_campaigns(snapshot(vec![t1], 2), vec![campaign("c1")]));
    assert_eq!(result.fairness, state("c1", 1, 1, &[]));
    assert_eq!(acts(&result), chosen("t1", "selected"));
    assert_eq!(result.decision.wake_at_ms, None);
    assert_eq!(result.decision.preconditions, [pre("t1", 3)]);
    assert_eq!(placed(&result), [("t1", "n1", "h1")]);
}

#[test]
fn actions_and_placements_follow_the_queue_not_the_task_id() {
    let z = QueueTask {
        priority: 5,
        ..task("z")
    };
    let blocked = QueueTask {
        priority: 3,
        executors: Vec::new(),
        ..task("m")
    };
    let result = run(&snapshot(vec![task("a"), blocked, z], 5));
    let mut expected = chosen("z", "selected").to_vec();
    expected.push(waits("m", "no_executor"));
    expected.extend(chosen("a", "selected"));
    assert_eq!(acts(&result), expected);
    let order: Vec<&str> = result
        .placements
        .iter()
        .map(|p| p.task_id.as_str())
        .collect();
    assert_eq!(order, ["z", "a"]);
}

// --- (1) зависимости --------------------------------------------------------------------

fn dependent(closed: bool) -> TickSnapshot {
    let a = QueueTask {
        phase: TaskPhase::Review,
        ..task("A")
    };
    let b = QueueTask {
        depends_on: vec![Dependency {
            task_id: "A".into(),
            closed,
        }],
        ..task("B")
    };
    snapshot(vec![a, b], 5)
}

#[test]
fn open_dependency_keeps_the_task_out() {
    let result = run(&dependent(false));
    assert_eq!(acts(&result), [waits("B", "dependency_open")]);
    assert_eq!(result.placements, []);
}

#[test]
fn closed_dependency_lets_the_task_start() {
    assert_eq!(acts(&run(&dependent(true))), chosen("B", "selected"));
}

#[test]
fn one_open_dependency_among_closed_is_enough() {
    let mut s = dependent(true);
    s.tasks[1].depends_on.push(Dependency {
        task_id: "C".into(),
        closed: false,
    });
    assert_eq!(acts(&run(&s)), [waits("B", "dependency_open")]);
}

// --- (2) паузы и записанные причины ------------------------------------------------------

#[test]
fn owner_pause_wins_at_any_limit() {
    for capacity in [0, 1, 1000] {
        let s = snapshot(
            vec![blocked("t1", Availability::Paused, "paused_by_owner")],
            capacity,
        );
        assert_eq!(acts(&run(&s)), [waits("t1", "paused_by_owner")]);
    }
}

#[test]
fn a_paused_campaign_gives_its_pause_as_the_reason_and_does_not_touch_others() {
    for (pause, reason) in [
        (Pause::ByOwner, "paused_by_owner"),
        (Pause::Unverified, "paused_unverified"),
    ] {
        let mut paused = campaign("A");
        paused.pause = Some(pause);
        let s = with_campaigns(
            snapshot(vec![of("A", "a1", 9), of("B", "b1", 0)], 5),
            vec![paused, campaign("B")],
        );
        let mut expected = vec![waits("a1", reason)];
        expected.extend(chosen("b1", "selected"));
        assert_eq!(acts(&run(&s)), expected);
    }
}

#[test]
fn a_campaign_pause_is_senior_to_a_foreign_reason() {
    let mut paused = campaign("A");
    paused.pause = Some(Pause::ByOwner);
    let mut t = blocked("t1", Availability::WaitingDecision, "decision_pending");
    t.campaign_id = "A".into();
    let s = with_campaigns(snapshot(vec![t], 5), vec![paused]);
    assert_eq!(acts(&run(&s)), [waits("t1", "paused_by_owner")]);
}

#[test]
fn own_pause_of_a_task_is_kept_under_a_paused_campaign() {
    let mut paused = campaign("A");
    paused.pause = Some(Pause::ByOwner);
    let mut t = blocked("t1", Availability::Paused, "paused_unverified");
    t.campaign_id = "A".into();
    let s = with_campaigns(snapshot(vec![t], 5), vec![paused]);
    assert_eq!(acts(&run(&s)), [waits("t1", "paused_unverified")]);
}

// --- записанные причины: чужие возвращаются, свои пересчитываются (T1284 (4)) -------------

#[test]
fn a_foreign_reason_is_passed_through() {
    for (availability, reason) in [
        (Availability::WaitingDecision, "decision_pending"),
        (Availability::Blocked, "budget_exceeded"),
        (Availability::Unknown, "safe_mode"),
        (Availability::Paused, "paused_unverified"),
    ] {
        let mut t = blocked("t1", availability, reason);
        t.depends_on = vec![Dependency {
            task_id: "A".into(),
            closed: false,
        }];
        assert_eq!(acts(&run(&snapshot(vec![t], 5))), [waits("t1", reason)]);
    }
}

#[test]
fn an_own_reason_is_not_believed_once_the_facts_are_fine() {
    for (availability, reason) in [
        (Availability::Blocked, "dependency_open"),
        (Availability::Blocked, "no_executor"),
        (Availability::Blocked, "node_unreachable"),
        (Availability::Blocked, "node_incompatible"),
        (Availability::NeedsContext, "context_missing"),
    ] {
        let mut t = blocked("t1", availability, reason);
        t.depends_on = vec![Dependency {
            task_id: "A".into(),
            closed: true,
        }];
        assert_eq!(
            acts(&run(&snapshot(vec![t], 5))),
            chosen("t1", "selected"),
            "{reason}"
        );
    }
}

#[test]
fn reasons_go_by_seniority() {
    let open = Dependency {
        task_id: "A".into(),
        closed: false,
    };
    let mut all_wrong = task("t1");
    all_wrong.depends_on = vec![open];
    all_wrong.executors = Vec::new();
    all_wrong.inputs_current = false;
    let reason =
        |t: &QueueTask, capacity: u32| acts(&run(&snapshot(vec![t.clone()], capacity)))[0].2;
    assert_eq!(reason(&all_wrong, 0), "dependency_open");
    all_wrong.depends_on.clear();
    assert_eq!(reason(&all_wrong, 0), "no_executor");
    all_wrong.executors = vec![ok("n1", "h1")];
    assert_eq!(reason(&all_wrong, 0), "context_missing");
    all_wrong.inputs_current = true;
    assert_eq!(reason(&all_wrong, 0), "limit_reached");
}

#[test]
fn stale_inputs_wait_for_context() {
    let t = QueueTask {
        inputs_current: false,
        ..task("t1")
    };
    assert_eq!(
        acts(&run(&snapshot(vec![t], 5))),
        [waits("t1", "context_missing")]
    );
}

#[test]
fn only_the_ready_phase_is_queued() {
    for phase in TaskPhase::ALL {
        let t = QueueTask {
            phase,
            ..task("t1")
        };
        let n = run(&snapshot(vec![t], 5)).decision.actions.len();
        assert_eq!(
            n,
            if phase == TaskPhase::Ready { 2 } else { 0 },
            "{phase:?}"
        );
    }
}

// --- (3) лимит ----------------------------------------------------------------------------

#[test]
fn capacity_two_of_three_ready() {
    let result = run(&snapshot(vec![task("t1"), task("t2"), task("t3")], 2));
    let mut expected = Vec::new();
    expected.extend(chosen("t1", "selected"));
    expected.extend(chosen("t2", "selected"));
    expected.push(waits("t3", "limit_reached"));
    assert_eq!(acts(&result), expected);
    assert_eq!(result.decision.wake_at_ms, None);
}

#[test]
fn used_slots_are_subtracted_and_overuse_is_zero() {
    let mut s = snapshot(vec![task("t1"), task("t2")], 2);
    s.limits.parallel_used = 1;
    assert_eq!(picks(&run(&s)), [pick("t1", "selected")]);
    s.limits.parallel_used = 7;
    assert_eq!(picks(&run(&s)), []);
}

#[test]
fn a_task_that_cannot_start_takes_no_slot() {
    let t1 = QueueTask {
        executors: Vec::new(),
        priority: 9,
        ..task("t1")
    };
    let result = run(&snapshot(vec![t1, task("t2")], 1));
    let mut expected = vec![waits("t1", "no_executor")];
    expected.extend(chosen("t2", "selected"));
    assert_eq!(acts(&result), expected);
}

// --- (4) порядок --------------------------------------------------------------------------

fn created(id: &str, created_ms: u64) -> QueueTask {
    QueueTask {
        created_ms,
        ..task(id)
    }
}

#[test]
fn equal_priority_goes_by_creation_then_id_in_any_input_order() {
    let all = [created("b", 5), created("c", 3), created("a", 3)];
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        let tasks: Vec<QueueTask> = order.iter().map(|&i| all[i].clone()).collect();
        assert_eq!(
            picks(&run(&snapshot(tasks.clone(), 1))),
            [pick("a", "selected")]
        );
        assert_eq!(
            picks(&run(&snapshot(tasks, 2))),
            [pick("a", "selected"), pick("c", "selected")]
        );
    }
}

#[test]
fn a_larger_priority_goes_first() {
    let urgent = QueueTask {
        priority: 5,
        ..created("z", 100)
    };
    let s = snapshot(vec![created("a", 1), urgent], 1);
    assert_eq!(picks(&run(&s)), [pick("z", "selected")]);
    let lowered = QueueTask {
        priority: -1,
        ..created("a", 1)
    };
    let s = snapshot(vec![lowered, created("b", 100)], 1);
    assert_eq!(picks(&run(&s)), [pick("b", "selected")]);
}

// --- справедливость (P6B-01 (3), R11-17; ПТУ-7; правило давности D421) --------------------

#[test]
fn a_small_campaign_gets_a_slot_after_two_of_the_big_one() {
    let mut tasks: Vec<QueueTask> = (0..20).map(|i| of("big", &format!("b{i:02}"), 5)).collect();
    tasks.extend([of("small", "s1", 0), of("small", "s2", 0)]);
    assert_eq!(
        picks(&run(&snapshot(tasks, 3))),
        [
            pick("b00", "selected"),
            pick("b01", "selected"),
            pick("s1", "selected_fair")
        ]
    );
}

#[test]
fn slots_taken_in_earlier_ticks_count() {
    let s = after(
        snapshot(
            vec![of("big", "b1", 5), of("big", "b2", 5), of("small", "s1", 0)],
            2,
        ),
        "big",
        2,
    );
    assert_eq!(
        picks(&run(&s)),
        [pick("b1", "selected"), pick("s1", "selected_fair")]
    );
}

#[test]
fn without_a_foreign_queue_a_campaign_is_not_limited() {
    let s = after(
        snapshot(
            vec![of("big", "b1", 0), of("big", "b2", 0), of("big", "b3", 0)],
            3,
        ),
        "big",
        7,
    );
    assert_eq!(
        picks(&run(&s)),
        [
            pick("b1", "selected"),
            pick("b2", "selected"),
            pick("b3", "selected")
        ]
    );
}

fn at(campaign: &str, id: &str, created_ms: u64) -> QueueTask {
    QueueTask {
        created_ms,
        ..of(campaign, id, 0)
    }
}

fn state(last: &str, run: u32, slot_seq: u64, waiting: &[(&str, u64)]) -> Fairness {
    Fairness {
        last_campaign: Some(last.into()),
        run,
        slot_seq,
        waiting: waiting
            .iter()
            .map(|&(id, since)| Waiting {
                campaign_id: id.into(),
                since,
            })
            .collect(),
    }
}

#[test]
fn the_fairness_literal_of_the_card() {
    let mut tasks = vec![
        at("c1", "a1", 1),
        at("c1", "a2", 2),
        at("c1", "a3", 3),
        at("c2", "b1", 4),
    ];
    let result = run(&snapshot(tasks.clone(), 3));
    let mut expected = chosen("a1", "selected").to_vec();
    expected.extend(chosen("a2", "selected"));
    expected.push(waits("a3", "limit_reached"));
    expected.extend(chosen("b1", "selected_fair"));
    assert_eq!(acts(&result), expected);
    assert_eq!(result.fairness, state("c2", 1, 3, &[("c1", 2)]));
    tasks.pop();
    let alone = run(&snapshot(tasks, 3));
    assert_eq!(
        picks(&alone),
        [
            pick("a1", "selected"),
            pick("a2", "selected"),
            pick("a3", "selected")
        ]
    );
}

#[test]
fn a_campaign_keeps_its_waiting_while_there_are_no_free_slots() {
    let mut s = snapshot(vec![at("c1", "a1", 1), at("c2", "b1", 2)], 0);
    s.fairness = state("c1", 2, 9, &[("c1", 9), ("c2", 4)]);
    assert_eq!(run(&s).fairness, state("c1", 2, 9, &[("c1", 9), ("c2", 4)]));
}

#[test]
fn a_new_campaign_starts_waiting_now_and_one_without_candidates_leaves() {
    let mut s = snapshot(vec![at("c2", "b1", 1)], 0);
    s.campaigns.push(campaign("c1"));
    s.fairness = state("c1", 1, 9, &[("c1", 3)]);
    assert_eq!(run(&s).fairness, state("c1", 1, 9, &[("c2", 9)]));
}

#[test]
fn a_campaign_with_only_busy_executors_keeps_its_waiting() {
    let busy = |campaign: &str, id: &str| QueueTask {
        executors: vec![candidate("n1", "h1", CandidateState::Busy)],
        ..at(campaign, id, 2)
    };
    let mut s = snapshot(
        vec![at("c1", "a1", 1), busy("c2", "b1"), busy("c3", "d1")],
        1,
    );
    // c2 ждёт с 3-й выдачи и стаж сохраняет; c3 ждать начинает; свободна только c1.
    s.fairness = state("c1", 1, 9, &[("c2", 3)]);
    let result = run(&s);
    assert_eq!(picks(&result), [pick("a1", "selected")]);
    assert_eq!(result.fairness, state("c1", 2, 10, &[("c2", 3), ("c3", 9)]));
}

#[test]
fn a_campaign_with_a_busy_task_keeps_waiting_after_its_slot() {
    let busy = QueueTask {
        executors: vec![candidate("n1", "h1", CandidateState::Busy)],
        ..at("c1", "a2", 2)
    };
    let mut s = snapshot(vec![at("c1", "a1", 1), busy], 1);
    s.fairness = state("c1", 1, 9, &[("c1", 3)]);
    assert_eq!(run(&s).fairness, state("c1", 2, 10, &[("c1", 10)]));
}

#[test]
fn the_threshold_counts_only_campaigns_with_candidates() {
    let busy = QueueTask {
        executors: vec![candidate("n1", "h1", CandidateState::Busy)],
        ..at("c3", "d1", 3)
    };
    // Претендентов три, кандидатов два: порог 3, а не 6 — c2 ждёт ровно 3.
    let mut s = snapshot(vec![at("c1", "a1", 1), at("c2", "b1", 2), busy], 1);
    s.fairness = state("c1", 1, 10, &[("c1", 10), ("c2", 7), ("c3", 5)]);
    assert_eq!(picks(&run(&s)), [pick("b1", "selected_fair")]);
}

#[test]
fn a_campaign_stopped_before_capacity_loses_its_waiting() {
    let stale = QueueTask {
        inputs_current: false,
        ..at("c2", "b1", 2)
    };
    let mut s = snapshot(vec![at("c1", "a1", 1), stale], 0);
    s.fairness = state("c1", 1, 9, &[("c1", 3), ("c2", 4)]);
    assert_eq!(run(&s).fairness, state("c1", 1, 9, &[("c1", 3)]));
}

// --- (13в) завершённая кампания в состоянии; (13г) предел счёта -----------------------------

#[test]
fn a_finished_campaign_in_the_state_is_dropped_not_refused() {
    let mut s = snapshot(vec![at("c1", "a1", 1)], 0);
    s.fairness = state("cX", 2, 9, &[("cX", 3), ("c1", 5)]);
    let expected = Fairness {
        last_campaign: None,
        run: 0,
        slot_seq: 9,
        waiting: state("c1", 0, 0, &[("c1", 5)]).waiting,
    };
    for _ in 0..3 {
        assert_eq!(run(&s).fairness, expected);
    }
}

#[test]
fn after_a_finished_campaign_the_first_slot_goes_as_with_no_last_one() {
    // Серия 2 чужой кампании не мешает первой по очереди.
    let mut s = snapshot(vec![at("c1", "a1", 1), at("c2", "b1", 2)], 1);
    s.fairness = state("cX", 2, 9, &[]);
    let result = run(&s);
    assert_eq!(picks(&result), [pick("a1", "selected")]);
    assert_eq!(result.fairness, state("c1", 1, 10, &[("c2", 9)]));
}

#[test]
fn a_slot_count_that_would_leave_exact_integers_is_refused() {
    let at_limit = |slot_seq: u64, capacity: u32| {
        let mut s = snapshot(vec![at("c1", "a1", 1)], capacity);
        s.fairness = Fairness {
            slot_seq,
            ..Fairness::default()
        };
        tick(&s, &POLICY)
    };
    assert_eq!(
        at_limit(9_007_199_254_740_991, 1).expect_err("отказ"),
        TickError::SlotCountOverflow
    );
    assert_eq!(
        at_limit(9_007_199_254_740_989, 3).expect_err("отказ"),
        TickError::SlotCountOverflow
    );
    // Предел — по всей ёмкости, занятые слоты его не уменьшают.
    let mut full = snapshot(vec![at("c1", "a1", 1)], 1);
    full.limits.parallel_used = 1;
    full.fairness = Fairness {
        slot_seq: 9_007_199_254_740_991,
        ..Fairness::default()
    };
    assert_eq!(
        tick(&full, &POLICY).expect_err("отказ"),
        TickError::SlotCountOverflow
    );
    let last = at_limit(9_007_199_254_740_990, 1).expect("принят");
    assert_eq!(last.fairness.slot_seq, 9_007_199_254_740_991);
}

#[test]
fn an_overdue_campaign_goes_before_the_queue() {
    // Три кампании, L=2: порог 6 выдач. c3 ждёт 6 — идёт раньше c1 и c2.
    let tasks = vec![at("c1", "a1", 1), at("c2", "b1", 2), at("c3", "d1", 3)];
    let mut s = snapshot(tasks, 1);
    s.fairness = state("c1", 1, 10, &[("c1", 10), ("c2", 8), ("c3", 4)]);
    assert_eq!(picks(&run(&s)), [pick("d1", "selected_fair")]);
    s.fairness = state("c1", 1, 10, &[("c1", 10), ("c2", 8), ("c3", 5)]);
    assert_eq!(picks(&run(&s)), [pick("a1", "selected")]);
}

#[test]
fn of_equally_waiting_overdue_campaigns_the_earlier_in_the_queue_gets_the_slot() {
    // Три кампании, L=2: порог 6. c2 и c3 ждут по 6 — решает очередь, а не имя кампании.
    let equal = |second: u64, third: u64| {
        let tasks = vec![
            at("c1", "a1", 1),
            at("c2", "b1", second),
            at("c3", "d1", third),
        ];
        let mut s = snapshot(tasks, 1);
        s.fairness = state("c1", 1, 10, &[("c1", 10), ("c2", 4), ("c3", 4)]);
        picks(&run(&s))
    };
    assert_eq!(equal(2, 3), [pick("b1", "selected_fair")]);
    assert_eq!(equal(3, 2), [pick("d1", "selected_fair")]);
}

#[test]
fn the_threshold_follows_the_campaigns_left_in_the_same_tick() {
    // Первый слот: K=3, порог 6 — c2 (ждёт 6). У c2 задач не осталось: K=2, порог 3 — c3 (ждёт 4).
    let tasks = vec![
        at("c1", "a1", 1),
        at("c1", "a2", 2),
        at("c2", "b1", 3),
        at("c3", "d1", 4),
    ];
    let mut s = snapshot(tasks, 2);
    s.fairness = state("c1", 1, 10, &[("c1", 10), ("c2", 4), ("c3", 7)]);
    assert_eq!(
        picks(&run(&s)),
        [pick("b1", "selected_fair"), pick("d1", "selected_fair")]
    );
}

#[test]
fn the_largest_limits_of_series_and_counter_do_not_wrap() {
    let unbounded = TickPolicy {
        fair_run_limit: u32::MAX,
    };
    let mut s = snapshot(vec![at("c1", "a1", 1), at("c2", "b1", 2)], 1);
    // Порог при L = 2^32−1 — 2^32, а не 0: c2 с ожиданием 100 вне очереди не идёт.
    s.fairness = state("c1", 1, 100, &[("c1", 100), ("c2", 0)]);
    let result = tick(&s, &unbounded).expect("снимок принят");
    assert_eq!(picks(&result), [pick("a1", "selected")]);
    // Серия на пределе счётчика не обнуляется.
    let mut alone = snapshot(vec![at("c1", "a1", 1)], 1);
    alone.fairness = state("c1", u32::MAX, 10, &[("c1", 10)]);
    let result = tick(&alone, &unbounded).expect("снимок принят");
    assert_eq!(result.fairness, state("c1", u32::MAX, 11, &[]));
}

#[test]
fn an_exhausted_series_yields_to_the_campaign_waiting_longest() {
    let tasks = vec![at("c1", "a1", 1), at("c2", "b1", 2), at("c3", "d1", 3)];
    let mut s = snapshot(tasks, 1);
    s.fairness = state("c1", 2, 10, &[("c1", 10), ("c2", 9), ("c3", 8)]);
    assert_eq!(picks(&run(&s)), [pick("d1", "selected_fair")]);
    // Равное ожидание — по очереди.
    s.fairness = state("c1", 2, 10, &[("c1", 10), ("c2", 8), ("c3", 8)]);
    assert_eq!(picks(&run(&s)), [pick("b1", "selected_fair")]);
}

// --- (15) назначенная задача ----------------------------------------------------------------

#[test]
fn a_task_with_a_live_assignment_gets_nothing_and_takes_no_slot() {
    let a = QueueTask {
        has_live_assignment: true,
        ..created("A", 1)
    };
    let mut s = snapshot(vec![a, created("B", 2)], 2);
    s.limits.parallel_used = 1;
    let result = run(&s);
    assert_eq!(acts(&result), chosen("B", "selected"));
    assert_eq!(result.decision.preconditions, [pre("B", 1)]);
    assert_eq!(placed(&result), [("B", "n1", "h1")]);
}

// --- (5) исполнитель ----------------------------------------------------------------------

fn with_executors(executors: Vec<Candidate>) -> TickSnapshot {
    snapshot(
        vec![QueueTask {
            executors,
            ..task("t1")
        }],
        5,
    )
}

#[test]
fn unsuitable_candidates_name_the_reason() {
    use CandidateState::{NodeIncompatible as Old, NodeUnreachable as Gone};
    for (states, reason) in [
        (vec![Gone], "node_unreachable"),
        (vec![Gone, Gone], "node_unreachable"),
        (vec![Old, Old], "node_incompatible"),
        (vec![Gone, Old], "no_executor"),
        (vec![], "no_executor"),
    ] {
        let executors = states
            .iter()
            .enumerate()
            .map(|(i, &state)| candidate("n", &format!("h{i}"), state))
            .collect();
        let result = run(&with_executors(executors));
        assert_eq!(acts(&result), [waits("t1", reason)], "{states:?}");
        assert_eq!(result.placements, []);
    }
}

#[test]
fn an_unreachable_node_is_skipped_and_the_smallest_suitable_pair_is_placed() {
    let executors = vec![
        ok("n2", "h1"),
        candidate("n0", "h0", CandidateState::NodeUnreachable),
        ok("n1", "h2"),
        ok("n1", "h1"),
    ];
    let result = run(&with_executors(executors));
    assert_eq!(
        result.placements,
        [Placement {
            task_id: "t1".into(),
            node_id: "n1".into(),
            host_id: "h1".into()
        }]
    );
}

#[test]
fn a_busy_executor_is_a_limit_not_a_missing_one() {
    use CandidateState::{Busy, NodeIncompatible as Old, NodeUnreachable as Gone};
    for states in [
        vec![Busy],
        vec![Busy, Busy],
        vec![Busy, Gone],
        vec![Old, Busy],
    ] {
        let executors = states
            .iter()
            .enumerate()
            .map(|(i, &state)| candidate("n", &format!("h{i}"), state))
            .collect();
        let mut s = with_executors(executors);
        assert_eq!(acts(&run(&s)), [waits("t1", "limit_reached")], "{states:?}");
        // Неактуальные входы старше занятости (строка 6 раньше строки 7).
        s.tasks[0].inputs_current = false;
        assert_eq!(
            acts(&run(&s)),
            [waits("t1", "context_missing")],
            "{states:?}"
        );
    }
}

#[test]
fn a_busy_pair_is_never_chosen() {
    let executors = vec![candidate("n0", "h0", CandidateState::Busy), ok("n1", "h1")];
    assert_eq!(
        placed(&run(&with_executors(executors))),
        [("t1", "n1", "h1")]
    );
}

fn placed(t: &Tick) -> Vec<(&str, &str, &str)> {
    t.placements
        .iter()
        .map(|p| (p.task_id.as_str(), p.node_id.as_str(), p.host_id.as_str()))
        .collect()
}

#[test]
fn pairs_are_spread_by_the_fewest_issues_of_this_tick() {
    let two = |id: &str| QueueTask {
        executors: vec![ok("n2", "h1"), ok("n1", "h1")],
        ..task(id)
    };
    let s = snapshot(vec![two("t1"), two("t2"), two("t3")], 3);
    let expected = [("t1", "n1", "h1"), ("t2", "n2", "h1"), ("t3", "n1", "h1")];
    assert_eq!(placed(&run(&s)), expected);
    let mut permuted = s.clone();
    permuted.tasks.reverse();
    for t in &mut permuted.tasks {
        t.executors.reverse();
    }
    assert_eq!(placed(&run(&permuted)), expected);
}

#[test]
fn spreading_follows_the_queue_order_not_the_task_id() {
    let two = |id: &str, priority: i64| QueueTask {
        priority,
        executors: vec![ok("n1", "h1"), ok("n2", "h1")],
        ..task(id)
    };
    let result = run(&snapshot(vec![two("a", 0), two("z", 5)], 2));
    // z первой в очереди получает n1, a — n2; записи идут в порядке действий.
    assert_eq!(placed(&result), [("z", "n1", "h1"), ("a", "n2", "h1")]);
}

#[test]
fn a_task_waiting_for_a_slot_is_not_placed() {
    let result = run(&snapshot(vec![task("t1"), task("t2")], 1));
    let placed: Vec<&str> = result
        .placements
        .iter()
        .map(|p| p.task_id.as_str())
        .collect();
    assert_eq!(placed, ["t1"]);
}

// --- (6) предусловия, детерминизм, отказы --------------------------------------------------

fn pre(id: &str, rev: u64) -> Precondition {
    Precondition {
        entity: "task",
        id: id.into(),
        rev,
    }
}

#[test]
fn preconditions_carry_the_revision_of_the_snapshot() {
    for rev in [4, 9] {
        let s = snapshot(vec![QueueTask { rev, ..task("t1") }], 5);
        assert_eq!(run(&s).decision.preconditions, [pre("t1", rev)]);
    }
}

#[test]
fn input_order_changes_nothing() {
    let mut t1 = of("A", "t1", 1);
    t1.executors = vec![ok("n2", "h2"), ok("n1", "h1")];
    t1.depends_on = vec![
        Dependency {
            task_id: "d1".into(),
            closed: true,
        },
        Dependency {
            task_id: "d2".into(),
            closed: true,
        },
    ];
    let forward = with_campaigns(
        snapshot(vec![t1.clone(), of("B", "t2", 0), task("t3")], 2),
        vec![campaign("A"), campaign("B"), campaign("c")],
    );
    let mut backward = forward.clone();
    backward.tasks.reverse();
    backward.campaigns.reverse();
    for t in &mut backward.tasks {
        t.executors.reverse();
        t.depends_on.reverse();
    }
    assert_eq!(run(&forward), run(&backward));
}

#[test]
fn a_broken_snapshot_is_refused_as_a_whole() {
    let refused = |s: TickSnapshot, policy: TickPolicy| tick(&s, &policy).expect_err("отказ");
    assert_eq!(
        refused(snapshot(vec![task("t1"), task("t1")], 1), POLICY),
        TickError::DuplicateId
    );
    assert_eq!(
        refused(
            with_campaigns(snapshot(vec![], 1), vec![campaign("A"), campaign("A")]),
            POLICY
        ),
        TickError::DuplicateId
    );
    assert_eq!(
        refused(snapshot(vec![task("")], 1), POLICY),
        TickError::EmptyId
    );
    for (node, host) in [("", "h1"), ("n1", "")] {
        let mut nameless_pair = task("t1");
        nameless_pair.phase = TaskPhase::Work;
        nameless_pair.executors = vec![candidate(node, host, CandidateState::Busy)];
        assert_eq!(
            refused(snapshot(vec![nameless_pair], 1), POLICY),
            TickError::EmptyId
        );
    }
    assert_eq!(
        refused(
            with_campaigns(snapshot(vec![of("A", "t1", 0)], 1), vec![campaign("B")]),
            POLICY
        ),
        TickError::UnknownCampaign
    );
    let mut nameless = snapshot(vec![task("t1")], 1);
    nameless.campaigns.clear();
    assert_eq!(refused(nameless, POLICY), TickError::UnknownCampaign);
    let mut reason_on_runnable = task("t1");
    reason_on_runnable.block_reason = Some("dependency_open");
    assert_eq!(
        refused(snapshot(vec![reason_on_runnable], 1), POLICY),
        TickError::InconsistentTask
    );
    let mut blocked_without_reason = task("t1");
    blocked_without_reason.availability = Availability::Blocked;
    assert_eq!(
        refused(snapshot(vec![blocked_without_reason], 1), POLICY),
        TickError::InconsistentTask
    );
    assert_eq!(
        refused(
            snapshot(vec![task("t1")], 1),
            TickPolicy { fair_run_limit: 0 }
        ),
        TickError::InvalidPolicy
    );
    for (availability, reason) in [
        (Availability::Paused, "dependency_open"),
        (Availability::Blocked, "paused_by_owner"),
        (Availability::Unknown, "paused_unverified"),
    ] {
        let s = snapshot(vec![blocked("t1", availability, reason)], 1);
        assert_eq!(
            refused(s, POLICY),
            TickError::InconsistentTask,
            "{availability:?} {reason}"
        );
    }
    let mut twice = task("t1");
    twice.executors = vec![ok("n1", "h1"), candidate("n1", "h1", CandidateState::Busy)];
    assert_eq!(
        refused(snapshot(vec![twice], 1), POLICY),
        TickError::DuplicateId
    );
}

#[test]
fn a_broken_fairness_state_is_refused() {
    let refused = |fairness: Fairness| {
        let mut s = snapshot(vec![of("A", "t1", 0)], 1);
        s.fairness = fairness;
        tick(&s, &POLICY).expect_err("отказ")
    };
    assert_eq!(
        refused(state("A", 1, 5, &[("B", 1), ("B", 2)])),
        TickError::BadFairness
    );
    assert_eq!(
        refused(state("A", 1, 5, &[("B", 6)])),
        TickError::BadFairness
    );
    assert_eq!(
        refused(state("A", 1, 5, &[("A", 1), ("A", 2)])),
        TickError::BadFairness
    );
    assert_eq!(
        refused(state("A", 1, 5, &[("A", 6)])),
        TickError::BadFairness
    );
    let nobody = Fairness {
        run: 1,
        ..Fairness::default()
    };
    assert_eq!(refused(nobody), TickError::BadFairness);
}
