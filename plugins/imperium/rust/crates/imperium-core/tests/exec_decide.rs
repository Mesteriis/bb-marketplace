//! PR-05a: decide, правила S1–S8 (ADR-0012 §2) и формы выхода. Ожидания — литералы; границы «дольше порога» — строго больше.
use imperium_core::exec::decision::RULE_REASONS;
use imperium_core::exec::decision::{
    Action, DecideError, Decision, Dispatch, Explanation, Intent, Policy, Precondition, Signal,
    Snapshot, StatusCheck, TaskFact, check_bound, decide,
};
use imperium_core::exec::task_machine::{Availability, BLOCK_REASONS, TaskPhase};

// T = 1000 мс, T_settle = 500 мс (T_settle×4 = 2000 мс), пределы ADR-0012 §2
const POLICY: Policy = Policy {
    t_ms: 1000,
    t_settle_ms: 500,
    same_failure_limit: 2,
    max_continuations: 3,
    max_nudges: 2,
    max_status_requests: 1,
    no_executor_window_ms: 3_600_000,
};

fn base(id: &str) -> TaskFact {
    TaskFact {
        id: id.to_string(),
        rev: 7,
        phase: TaskPhase::Work,
        availability: Availability::Runnable,
        block_reason: None,
        phase_since_ms: 0,
        independent_review: false,
        fingerprint_repeats: 0,
        dispatch: Dispatch::None,
        budget_exceeded: false,
        finished_without_result_since_ms: None,
        continuations: 0,
        ready_without_executor_since_ms: None,
        no_executor_escalated_at_ms: None,
        handoff_unaccepted_since_ms: None,
        nudges: 0,
        quiet_since_ms: None,
        status_check: StatusCheck::None,
        status_requests: 0,
    }
}

fn run(tasks: Vec<TaskFact>, now: u64) -> Result<Decision, DecideError> {
    decide(&Snapshot { tasks }, Signal::Evaluate, &POLICY, now)
}

fn one(task: TaskFact, now: u64) -> Decision {
    run(vec![task], now).expect("снимок с уникальным id разбирается")
}

fn act(id: &str, intent: Intent, reason: &'static str) -> Action {
    Action {
        task_id: id.to_string(),
        intent,
        reason,
    }
}

fn nothing() -> Decision {
    Decision {
        actions: vec![],
        wake_at_ms: None,
        preconditions: vec![],
    }
}

// --- S4 (R12) ---------------------------------------------------------------

#[test]
fn s4_fingerprint_repeated_twice_escalates_with_reason_and_precondition() {
    let d = one(
        TaskFact {
            fingerprint_repeats: 2,
            ..base("t1")
        },
        10,
    );
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::Escalate, "same_failure_limit")]
    );
    assert_eq!(
        d.preconditions,
        vec![Precondition {
            entity: "task",
            id: "t1".into(),
            rev: 7
        }]
    );
}

#[test]
fn s4_fingerprint_once_is_nothing() {
    assert_eq!(
        one(
            TaskFact {
                fingerprint_repeats: 1,
                ..base("t1")
            },
            10
        ),
        nothing()
    );
}

// --- S7 (R13) ---------------------------------------------------------------

#[test]
fn s7_budget_exceeded_escalates_and_never_retries() {
    let d = one(
        TaskFact {
            budget_exceeded: true,
            finished_without_result_since_ms: Some(0),
            ..base("t1")
        },
        1001,
    );
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::Escalate, "budget_exceeded")]
    );
}

// --- S5 (R14) ---------------------------------------------------------------

fn review(since: u64) -> TaskFact {
    TaskFact {
        phase: TaskPhase::Review,
        phase_since_ms: since,
        ..base("t1")
    }
}

#[test]
fn s5_review_without_check_at_exactly_t_is_nothing_and_wakes_at_t_plus_1() {
    let d = one(review(0), 1000);
    assert_eq!(d.actions, vec![]);
    assert_eq!(d.wake_at_ms, Some(1001));
}

#[test]
fn s5_review_without_check_past_t_creates_review_assignment() {
    let d = one(review(0), 1001);
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::CreateAssignment, "acceptance_pending")]
    );
    assert_eq!(d.wake_at_ms, None);
}

#[test]
fn s5_with_independent_check_is_nothing_even_when_old() {
    assert_eq!(
        one(
            TaskFact {
                independent_review: true,
                ..review(0)
            },
            999_999
        ),
        nothing()
    );
}

// --- S6 (R15) ---------------------------------------------------------------

fn unknown(since: u64) -> TaskFact {
    TaskFact {
        dispatch: Dispatch::Unknown { since_ms: since },
        ..base("t1")
    }
}

#[test]
fn s6_unknown_dispatch_at_settle_x4_is_nothing_and_wakes_at_limit_plus_1() {
    let d = one(unknown(0), 2000);
    assert_eq!(d.actions, vec![]);
    assert_eq!(d.wake_at_ms, Some(2001));
}

#[test]
fn s6_unknown_dispatch_past_settle_x4_escalates_and_never_retries() {
    let d = one(unknown(0), 2001);
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::Escalate, "unknown_attempt_state")]
    );
}

#[test]
fn s6_unknown_dispatch_with_finished_work_still_never_retries() {
    let d = one(
        TaskFact {
            finished_without_result_since_ms: Some(0),
            ..unknown(0)
        },
        1001,
    );
    assert_eq!(d.actions, vec![]);
    assert_eq!(d.wake_at_ms, Some(2001));
}

// --- S1 (R16) ---------------------------------------------------------------

#[test]
fn s1_finished_without_result_retries_below_continuation_limit() {
    let d = one(
        TaskFact {
            finished_without_result_since_ms: Some(0),
            continuations: 2,
            ..base("t1")
        },
        1001,
    );
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::Retry, "finished_without_result")]
    );
}

#[test]
fn s1_at_continuation_limit_escalates_instead_of_retry() {
    let d = one(
        TaskFact {
            finished_without_result_since_ms: Some(0),
            continuations: 3,
            ..base("t1")
        },
        1001,
    );
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::Escalate, "max_continuations")]
    );
}

// --- S2 (R17) ---------------------------------------------------------------

fn ready_without_executor(since: u64) -> TaskFact {
    TaskFact {
        phase: TaskPhase::Ready,
        ready_without_executor_since_ms: Some(since),
        ..base("t1")
    }
}

#[test]
fn s2_ready_without_executor_at_t_is_nothing_past_t_escalates() {
    let at = one(ready_without_executor(0), 1000);
    assert_eq!(at.actions, vec![]);
    assert_eq!(at.wake_at_ms, Some(1001));
    assert_eq!(
        one(ready_without_executor(0), 1001).actions,
        vec![act("t1", Intent::Escalate, "no_executor")]
    );
}

#[test]
fn s2_applies_only_in_ready_phase() {
    let in_work = TaskFact {
        phase: TaskPhase::Work,
        ..ready_without_executor(0)
    };
    assert_eq!(one(in_work, 5000).actions, vec![]);
}

// --- S3 (R18) ---------------------------------------------------------------

fn handoff(since: u64, nudges: u32) -> TaskFact {
    TaskFact {
        handoff_unaccepted_since_ms: Some(since),
        nudges,
        ..base("t1")
    }
}

#[test]
fn s3_at_t_is_nothing_and_wakes_at_t_plus_1() {
    let d = one(handoff(0, 0), 1000);
    assert_eq!(d.actions, vec![]);
    assert_eq!(d.wake_at_ms, Some(1001));
}

#[test]
fn s3_below_nudge_limit_nudges_the_recipient_and_wakes_at_now_plus_t() {
    let d = one(handoff(0, 1), 1001);
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::NudgeRecipient, "handoff_unaccepted")]
    );
    assert_eq!(d.wake_at_ms, Some(2001));
}

#[test]
fn s3_at_nudge_limit_proposes_replacement_instead_of_nudging() {
    let d = one(handoff(0, 2), 1001);
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::ProposeReplacement, "max_nudges")]
    );
    assert_eq!(d.wake_at_ms, None);
}

// --- S8 (R19) ---------------------------------------------------------------

#[test]
fn s8_silence_without_facts_requests_status_and_wakes_at_t_plus_1() {
    let quiet = TaskFact {
        quiet_since_ms: Some(0),
        ..base("t1")
    };
    assert_eq!(one(quiet.clone(), 1000), nothing_wake(1001));
    let d = one(quiet, 1001);
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::RequestStatus, "unknown_attempt_state")]
    );
    assert_eq!(d.wake_at_ms, Some(2001), "срок ответа = now + T");
}

#[test]
fn s8_silence_alone_never_retries_or_escalates() {
    let d = one(
        TaskFact {
            quiet_since_ms: Some(0),
            ..base("t1")
        },
        5000,
    );
    assert!(
        d.actions
            .iter()
            .all(|a| a.intent != Intent::Retry && a.intent != Intent::Escalate),
        "тишина сама: {:?}",
        d.actions
    );
}

#[test]
fn s8_facts_explain_silence_waits_with_wake_at_now_plus_t() {
    let t = TaskFact {
        quiet_since_ms: Some(0),
        status_check: StatusCheck::Explained {
            by: Explanation::ApprovalRequired,
        },
        ..base("t1")
    };
    let d = one(t, 1001);
    assert_eq!(
        d.actions,
        vec![act("t1", Intent::WaitUntil, "approval_required")]
    );
    assert_eq!(d.wake_at_ms, Some(2001));
}

#[test]
fn s8_not_working_confirmed_retries_below_continuation_limit() {
    let t = TaskFact {
        quiet_since_ms: Some(0),
        status_check: StatusCheck::NotWorking,
        continuations: 2,
        ..base("t1")
    };
    assert_eq!(
        one(t, 1001).actions,
        vec![act("t1", Intent::Retry, "finished_without_result")]
    );
}

#[test]
fn s8_not_working_confirmed_at_limit_escalates() {
    let t = TaskFact {
        quiet_since_ms: Some(0),
        status_check: StatusCheck::NotWorking,
        continuations: 3,
        ..base("t1")
    };
    assert_eq!(
        one(t, 1001).actions,
        vec![act("t1", Intent::Escalate, "max_continuations")]
    );
}

#[test]
fn s8_requested_status_waits_until_deadline_then_escalates() {
    let t = TaskFact {
        quiet_since_ms: Some(0),
        status_check: StatusCheck::Requested { until_ms: 1500 },
        status_requests: 1,
        ..base("t1")
    };
    let before = one(t.clone(), 1001);
    assert_eq!(
        before.actions,
        vec![act("t1", Intent::WaitUntil, "unknown_attempt_state")]
    );
    assert_eq!(
        before.wake_at_ms,
        Some(1501),
        "срок включительно: проснуться после него"
    );
    assert_eq!(
        one(t, 1600).actions,
        vec![act("t1", Intent::Escalate, "unknown_attempt_state")]
    );
}

#[test]
fn s8_requested_status_still_waits_exactly_at_deadline() {
    // срок ответа включительно: при now == until ещё ждём, эскалация — только после срока
    let t = TaskFact {
        quiet_since_ms: Some(0),
        status_check: StatusCheck::Requested { until_ms: 1500 },
        ..base("t1")
    };
    let at = one(t, 1500);
    assert_eq!(
        at.actions,
        vec![act("t1", Intent::WaitUntil, "unknown_attempt_state")]
    );
    assert_eq!(at.wake_at_ms, Some(1501));
}

#[test]
fn s8_at_t_is_nothing_and_wakes_at_t_plus_1() {
    let t = TaskFact {
        quiet_since_ms: Some(0),
        ..base("t1")
    };
    assert_eq!(one(t, 1000), nothing_wake(1001));
}

fn nothing_wake(wake: u64) -> Decision {
    Decision {
        actions: vec![],
        wake_at_ms: Some(wake),
        preconditions: vec![],
    }
}

#[test]
fn actions_sorted_by_reason_when_rule_order_differs() {
    // правила дают same_failure_limit раньше continuation_limit; канон — по причине
    let t = TaskFact {
        fingerprint_repeats: 2,
        finished_without_result_since_ms: Some(0),
        continuations: 3,
        ..base("t1")
    };
    assert_eq!(
        one(t, 1001).actions,
        vec![
            act("t1", Intent::Escalate, "max_continuations"),
            act("t1", Intent::Escalate, "same_failure_limit"),
        ]
    );
}

#[test]
fn s8_does_not_apply_in_ready_phase() {
    let t = TaskFact {
        quiet_since_ms: Some(0),
        phase: TaskPhase::Ready,
        ..base("t1")
    };
    assert_eq!(one(t, 5000).actions, vec![]);
}

// --- R1–R4, R11: форма выхода, таймеры, предусловия ---------------------------

#[test]
fn wake_at_is_the_earliest_pending_timer_across_tasks() {
    // a: S2 таймер 1001; b: S8 таймер 1501 → min = 1001
    let a = ready_without_executor(0);
    let b = TaskFact {
        quiet_since_ms: Some(500),
        ..base("b")
    };
    assert_eq!(run(vec![b, a], 0).unwrap().wake_at_ms, Some(1001));
}

#[test]
fn wake_at_is_null_when_no_timer_is_pending() {
    assert_eq!(one(base("t1"), 5).wake_at_ms, None);
}

#[test]
fn preconditions_list_only_tasks_with_actions_sorted_by_id() {
    let b = TaskFact {
        budget_exceeded: true,
        rev: 11,
        ..base("b")
    };
    let a = TaskFact {
        fingerprint_repeats: 2,
        rev: 3,
        ..base("a")
    };
    let quiet = TaskFact {
        fingerprint_repeats: 1,
        rev: 9,
        ..base("c")
    };
    let d = run(vec![b, quiet, a], 10).unwrap();
    assert_eq!(
        d.preconditions,
        vec![
            Precondition {
                entity: "task",
                id: "a".into(),
                rev: 3
            },
            Precondition {
                entity: "task",
                id: "b".into(),
                rev: 11
            },
        ]
    );
}

#[test]
fn actions_are_canonical_by_task_then_intent_then_reason() {
    // две эскалации одной задачи: порядок по причине, а не по порядку правил
    let t = TaskFact {
        budget_exceeded: true,
        fingerprint_repeats: 2,
        ..base("t1")
    };
    let d = one(t, 10);
    assert_eq!(
        d.actions,
        vec![
            act("t1", Intent::Escalate, "budget_exceeded"),
            act("t1", Intent::Escalate, "same_failure_limit"),
        ]
    );
}

#[test]
fn duplicate_task_ids_are_refused() {
    assert_eq!(
        run(vec![base("t"), base("t")], 10),
        Err(DecideError::DuplicateTaskId)
    );
}

#[test]
fn zero_same_failure_limit_policy_is_refused() {
    let bad = Policy {
        same_failure_limit: 0,
        ..POLICY
    };
    let r = decide(
        &Snapshot {
            tasks: vec![base("t1")],
        },
        Signal::Evaluate,
        &bad,
        10,
    );
    assert_eq!(r, Err(DecideError::InvalidPolicy));
}

#[test]
fn action_without_task_or_with_foreign_task_is_refused() {
    let snap = Snapshot {
        tasks: vec![base("t1")],
    };
    let ok = Decision {
        actions: vec![act("t1", Intent::Escalate, "budget_exceeded")],
        wake_at_ms: None,
        preconditions: vec![],
    };
    assert_eq!(check_bound(&ok, &snap), Ok(()));
    let foreign = Decision {
        actions: vec![act("zz", Intent::Escalate, "budget_exceeded")],
        ..ok.clone()
    };
    assert_eq!(
        check_bound(&foreign, &snap),
        Err(DecideError::ForeignIntent)
    );
    let orphan = Decision {
        actions: vec![act("", Intent::Escalate, "budget_exceeded")],
        ..ok.clone()
    };
    assert_eq!(check_bound(&orphan, &snap), Err(DecideError::ForeignIntent));
    let no_reason = Decision {
        actions: vec![act("t1", Intent::Escalate, "")],
        ..ok.clone()
    };
    assert_eq!(
        check_bound(&no_reason, &snap),
        Err(DecideError::ForeignIntent)
    );
}

// --- R10–R11: детерминизм и перестановка -----------------------------------

fn mixed() -> Vec<TaskFact> {
    vec![
        TaskFact {
            budget_exceeded: true,
            ..base("t-b")
        },
        TaskFact {
            fingerprint_repeats: 2,
            rev: 3,
            ..base("t-a")
        },
        TaskFact {
            phase: TaskPhase::Review,
            phase_since_ms: 0,
            ..base("t-c")
        },
        TaskFact {
            dispatch: Dispatch::Unknown { since_ms: 0 },
            ..base("t-d")
        },
    ]
}

#[test]
fn two_calls_with_same_input_give_identical_output() {
    assert_eq!(run(mixed(), 5000).unwrap(), run(mixed(), 5000).unwrap());
}

#[test]
fn permuting_snapshot_tasks_does_not_change_output() {
    let forward = run(mixed(), 5000).unwrap();
    let mut reversed = mixed();
    reversed.reverse();
    assert_eq!(run(reversed, 5000).unwrap(), forward);
}

// --- R23: 100 000 входов, без паники ---------------------------------------

struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.0 >> 11
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn flag(&mut self) -> bool {
        self.below(2) == 1
    }
}

fn random_snapshot(rng: &mut Lcg) -> Vec<TaskFact> {
    let count = 1 + rng.below(3) as usize;
    (0..count)
        .map(|i| TaskFact {
            id: format!("t{i}"),
            rev: rng.below(1000),
            phase: TaskPhase::ALL[rng.below(8) as usize],
            availability: Availability::ALL[rng.below(6) as usize],
            block_reason: match rng.below(3) {
                0 => None,
                1 => Some("acceptance_pending"),
                _ => Some(BLOCK_REASONS[rng.below(24) as usize]),
            },
            phase_since_ms: rng.below(5000),
            independent_review: rng.flag(),
            fingerprint_repeats: rng.below(4) as u32,
            dispatch: match rng.below(3) {
                0 => Dispatch::None,
                1 => Dispatch::Unknown {
                    since_ms: rng.below(5000),
                },
                _ => Dispatch::Sent,
            },
            budget_exceeded: rng.flag(),
            finished_without_result_since_ms: rng.flag().then(|| rng.below(5000)),
            continuations: rng.below(5) as u32,
            ready_without_executor_since_ms: rng.flag().then(|| rng.below(5000)),
            no_executor_escalated_at_ms: rng.flag().then(|| rng.below(5000)),
            handoff_unaccepted_since_ms: rng.flag().then(|| rng.below(5000)),
            nudges: rng.below(4) as u32,
            quiet_since_ms: rng.flag().then(|| rng.below(5000)),
            status_check: match rng.below(4) {
                0 => StatusCheck::None,
                1 => StatusCheck::Requested {
                    until_ms: rng.below(5000),
                },
                2 => StatusCheck::Explained {
                    by: [
                        Explanation::ToolBusy,
                        Explanation::ApprovalRequired,
                        Explanation::RateLimited,
                        Explanation::NodeUnreachable,
                    ][rng.below(4) as usize],
                },
                _ => StatusCheck::NotWorking,
            },
            status_requests: rng.below(3) as u32,
        })
        .collect()
}

/// Свойства из требований: запуск только при runnable без бюджета/unknown/повтора и не более одного на задачу,
/// без дубликатов действий, ничего в inbox и терминальных фазах, wakeAt строго в будущем.
fn assert_invariants(snap: &Snapshot, d: &Decision, now: u64) {
    assert!(d.wake_at_ms.is_none_or(|w| w > now), "wakeAt {:?}", d);
    let mut seen = std::collections::BTreeMap::new();
    let mut launched = std::collections::BTreeSet::new();
    for a in &d.actions {
        // S6 и неотвеченный запрос S8 называют одну причину и остаются двумя действиями: в выходе
        // нет другого признака, что сработали оба правила. Прочие действия не повторяются.
        let both_rules = a.intent == Intent::Escalate && a.reason == "unknown_attempt_state";
        let times = seen
            .entry((a.task_id.clone(), a.intent, a.reason))
            .or_insert(0);
        *times += 1;
        assert!(
            *times <= 1 + u32::from(both_rules),
            "повтор действия: {d:?}"
        );
        assert!(
            BLOCK_REASONS.contains(&a.reason) || RULE_REASONS.contains(&a.reason),
            "причина вне перечней: {a:?}"
        );
        let t = snap.tasks.iter().find(|t| t.id == a.task_id).unwrap();
        assert!(
            matches!(
                t.phase,
                TaskPhase::Analysis | TaskPhase::Ready | TaskPhase::Work | TaskPhase::Review
            ),
            "действие в фазе {:?}",
            t.phase
        );
        if a.intent.is_launch() {
            assert!(launched.insert(a.task_id.clone()), "два запуска: {d:?}");
            let waiting_for_review = t.phase == TaskPhase::Review
                && t.availability == Availability::WaitingDecision
                && t.block_reason == Some("acceptance_pending")
                && a.intent == Intent::CreateAssignment;
            assert!(
                t.availability == Availability::Runnable || waiting_for_review,
                "{a:?}"
            );
            assert!(
                !matches!(a.intent, Intent::ReserveSlot | Intent::Reassign),
                "{a:?}"
            );
            if a.intent == Intent::CreateAssignment {
                assert!(
                    t.handoff_unaccepted_since_ms.is_none()
                        && t.finished_without_result_since_ms.is_none()
                        && t.quiet_since_ms.is_none(),
                    "второе назначение: {t:?}"
                );
            }
            assert!(!t.budget_exceeded, "{a:?}");
            assert!(!matches!(t.dispatch, Dispatch::Unknown { .. }), "{a:?}");
            assert!(t.fingerprint_repeats < 2, "{a:?}");
        }
    }
}

#[test]
fn hundred_thousand_inputs_from_1000_seeds_do_not_panic_and_are_deterministic() {
    let mut calls = 0usize;
    for seed in 1..=1000u64 {
        let mut rng = Lcg(seed);
        for _ in 0..100 {
            let tasks = random_snapshot(&mut rng);
            let snap = Snapshot {
                tasks: tasks.clone(),
            };
            let first = run(tasks.clone(), 4321).expect("уникальные id");
            let second = run(tasks, 4321).expect("уникальные id");
            assert_eq!(first, second);
            assert_eq!(check_bound(&first, &snap), Ok(()));
            assert_invariants(&snap, &first, 4321);
            calls += 1;
        }
    }
    assert_eq!(calls, 100_000);
}
