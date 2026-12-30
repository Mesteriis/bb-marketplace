//! PR-05a: таблица «состояние × сигнал → допустимые намерения» из ADR-0012 §2, data-schema §0a.3/§0a.7 и
//! литералов T1149 (ответы архитектора и владельца). На каждую строку и на каждый запрет — тест;
//! ожидания — литералы из требований, не из кода. Саму таблицу см. в документации модуля `exec::decision`.
use imperium_core::exec::decision::{
    Action, DecideError, Dispatch, Explanation, Intent, Policy, RULE_REASONS, Signal, Snapshot,
    StatusCheck, TaskFact, decide,
};
use imperium_core::exec::task_machine::{Availability, BLOCK_REASONS, TaskPhase};

// T = 1000 мс, T_settle = 500 мс (T_settle×4 = 2000 мс), пределы ADR-0012 §2 и ответы владельца
const POLICY: Policy = Policy {
    t_ms: 1000,
    t_settle_ms: 500,
    same_failure_limit: 2,
    max_continuations: 3,
    max_nudges: 2,
    max_status_requests: 1,
    no_executor_window_ms: 3_600_000,
};

/// Момент, когда все пороги заведомо пройдены (T и T_settle×4).
const LATE: u64 = 5000;
const HOUR: u64 = 3_600_000;

fn fact(phase: TaskPhase) -> TaskFact {
    TaskFact {
        id: "t1".into(),
        rev: 1,
        phase,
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

fn eval_with(policy: &Policy, task: TaskFact, now: u64) -> (Vec<Action>, Option<u64>) {
    let d = decide(
        &Snapshot { tasks: vec![task] },
        Signal::Evaluate,
        policy,
        now,
    )
    .expect("валидный снимок");
    (d.actions, d.wake_at_ms)
}

/// Решение одной задачи на момент `now`: (действия, wakeAt).
fn eval(task: TaskFact, now: u64) -> (Vec<Action>, Option<u64>) {
    eval_with(&POLICY, task, now)
}

fn act(intent: Intent, reason: &'static str) -> Action {
    Action {
        task_id: "t1".into(),
        intent,
        reason,
    }
}

fn retry() -> Action {
    act(Intent::Retry, "finished_without_result")
}
fn limit() -> Action {
    act(Intent::Escalate, "max_continuations")
}
fn nudge() -> Action {
    act(Intent::NudgeRecipient, "handoff_unaccepted")
}
fn replace() -> Action {
    act(Intent::ProposeReplacement, "max_nudges")
}
fn create_review() -> Action {
    act(Intent::CreateAssignment, "acceptance_pending")
}
fn budget() -> Action {
    act(Intent::Escalate, "budget_exceeded")
}
fn repeated() -> Action {
    act(Intent::Escalate, "same_failure_limit")
}
/// S6 и неотвеченный запрос S8 называют одну причину.
fn escalate_unknown() -> Action {
    act(Intent::Escalate, "unknown_attempt_state")
}
fn no_executor() -> Action {
    act(Intent::Escalate, "no_executor")
}
fn ask_status() -> Action {
    act(Intent::RequestStatus, "unknown_attempt_state")
}
fn wait_status() -> Action {
    act(Intent::WaitUntil, "unknown_attempt_state")
}

// Сигналы каждой строки таблицы: по одному на правило.
fn s1(phase: TaskPhase) -> TaskFact {
    TaskFact {
        finished_without_result_since_ms: Some(0),
        ..fact(phase)
    }
}
fn s2(phase: TaskPhase) -> TaskFact {
    TaskFact {
        ready_without_executor_since_ms: Some(0),
        ..fact(phase)
    }
}
fn s3(phase: TaskPhase, nudges: u32) -> TaskFact {
    TaskFact {
        handoff_unaccepted_since_ms: Some(0),
        nudges,
        // ревью уже есть: S5 в строках S3 не участвует
        independent_review: true,
        ..fact(phase)
    }
}
fn s4(phase: TaskPhase) -> TaskFact {
    TaskFact {
        fingerprint_repeats: 2,
        independent_review: true,
        ..fact(phase)
    }
}
fn s5(phase: TaskPhase) -> TaskFact {
    fact(phase)
}
fn s6(phase: TaskPhase) -> TaskFact {
    TaskFact {
        dispatch: Dispatch::Unknown { since_ms: 0 },
        independent_review: true,
        ..fact(phase)
    }
}
fn s7(phase: TaskPhase) -> TaskFact {
    TaskFact {
        budget_exceeded: true,
        independent_review: true,
        ..fact(phase)
    }
}
/// S8: тишина с 0; у отправленного запроса `status_requests = 1`.
fn s8(phase: TaskPhase, status_check: StatusCheck) -> TaskFact {
    TaskFact {
        quiet_since_ms: Some(0),
        status_check,
        status_requests: u32::from(matches!(status_check, StatusCheck::Requested { .. })),
        independent_review: true,
        ..fact(phase)
    }
}

/// Строка таблицы: какие правила действуют в фазе; остальные сигналы дают пустой выход.
fn row(phase: TaskPhase, expected: [Vec<Action>; 8]) {
    let independent = |t: TaskFact| TaskFact {
        independent_review: true,
        ..t
    };
    let signals: [(&str, TaskFact); 8] = [
        ("S1", independent(s1(phase))),
        ("S2", independent(s2(phase))),
        ("S3", s3(phase, 0)),
        ("S4", s4(phase)),
        ("S5", s5(phase)),
        ("S6", s6(phase)),
        ("S7", s7(phase)),
        ("S8", s8(phase, StatusCheck::None)),
    ];
    for ((name, task), want) in signals.into_iter().zip(expected) {
        assert_eq!(eval(task, LATE).0, want, "фаза {phase:?}, сигнал {name}");
    }
}

#[test]
fn row_inbox_allows_nothing() {
    row(TaskPhase::Inbox, Default::default());
}

#[test]
fn row_analysis_allows_every_rule_but_s2_and_s5() {
    row(
        TaskPhase::Analysis,
        [
            vec![retry()],
            vec![],
            vec![nudge()],
            vec![repeated()],
            vec![],
            vec![escalate_unknown()],
            vec![budget()],
            vec![ask_status()],
        ],
    );
}

#[test]
fn row_ready_allows_s2_s4_s6_s7() {
    row(
        TaskPhase::Ready,
        [
            vec![],
            vec![no_executor()],
            vec![],
            vec![repeated()],
            vec![],
            vec![escalate_unknown()],
            vec![budget()],
            vec![],
        ],
    );
}

#[test]
fn row_work_allows_s1_s3_s4_s6_s7_s8() {
    row(
        TaskPhase::Work,
        [
            vec![retry()],
            vec![],
            vec![nudge()],
            vec![repeated()],
            vec![],
            vec![escalate_unknown()],
            vec![budget()],
            vec![ask_status()],
        ],
    );
}

#[test]
fn row_review_allows_s1_s3_s4_s5_s6_s7_s8() {
    row(
        TaskPhase::Review,
        [
            vec![retry()],
            vec![],
            vec![nudge()],
            vec![repeated()],
            vec![create_review()],
            vec![escalate_unknown()],
            vec![budget()],
            vec![ask_status()],
        ],
    );
}

#[test]
fn row_terminal_phases_allow_nothing_even_with_every_signal() {
    for phase in [
        TaskPhase::Accepted,
        TaskPhase::Archived,
        TaskPhase::Cancelled,
    ] {
        row(phase, Default::default());
        let all = TaskFact {
            finished_without_result_since_ms: Some(0),
            fingerprint_repeats: 2,
            budget_exceeded: true,
            dispatch: Dispatch::Unknown { since_ms: 0 },
            handoff_unaccepted_since_ms: Some(0),
            quiet_since_ms: Some(0),
            ready_without_executor_since_ms: Some(0),
            ..fact(phase)
        };
        assert_eq!(
            eval(all, LATE),
            (vec![], None),
            "терминальная фаза {phase:?}"
        );
    }
}

#[test]
fn row_inbox_has_no_timers() {
    let all = TaskFact {
        dispatch: Dispatch::Unknown { since_ms: 0 },
        ready_without_executor_since_ms: Some(0),
        quiet_since_ms: Some(0),
        handoff_unaccepted_since_ms: Some(0),
        finished_without_result_since_ms: Some(0),
        ..fact(TaskPhase::Inbox)
    };
    assert_eq!(eval(all, 0), (vec![], None));
}

#[test]
fn no_rule_issues_reserve_slot_or_reassign() {
    // reserve_slot — за тиком PR-05b, reassign — за правилом ADR-0003 §6
    for phase in TaskPhase::ALL {
        for task in [
            s1(phase),
            s2(phase),
            s3(phase, 0),
            s3(phase, 9),
            s4(phase),
            s5(phase),
            s6(phase),
            s7(phase),
            s8(phase, StatusCheck::None),
            s8(phase, StatusCheck::NotWorking),
        ] {
            let actions = eval(task, LATE).0;
            assert!(
                actions
                    .iter()
                    .all(|a| !matches!(a.intent, Intent::ReserveSlot | Intent::Reassign)),
                "{phase:?}: {actions:?}"
            );
        }
    }
}

// --- ворота запускающих решений: каждый запрет × каждое запускающее решение ---

/// Все пути, которые в исправной задаче выдают запуск.
fn launch_paths() -> [(&'static str, TaskFact, Action); 3] {
    [
        ("S1 retry", s1(TaskPhase::Work), retry()),
        (
            "S8 retry",
            s8(TaskPhase::Work, StatusCheck::NotWorking),
            retry(),
        ),
        ("S5 create", s5(TaskPhase::Review), create_review()),
    ]
}

#[test]
fn launch_paths_are_open_for_a_runnable_task() {
    for (name, task, want) in launch_paths() {
        assert_eq!(eval(task, LATE).0, vec![want], "{name}");
    }
}

#[test]
fn every_non_runnable_availability_forbids_every_launch() {
    for availability in [
        Availability::Blocked,
        Availability::WaitingDecision,
        Availability::NeedsContext,
        Availability::Paused,
        Availability::Unknown,
    ] {
        for (name, task, _) in launch_paths() {
            let t = TaskFact {
                availability,
                ..task
            };
            assert_eq!(eval(t, LATE).0, vec![], "{availability:?}: {name}");
        }
    }
}

/// Единственное исключение из запрета запусков (глоссарий §3: «Нет независимой проверки» → назначить ревью).
fn acceptance_pending(task: TaskFact) -> TaskFact {
    TaskFact {
        availability: Availability::WaitingDecision,
        block_reason: Some("acceptance_pending"),
        ..task
    }
}

#[test]
fn acceptance_pending_in_review_still_allows_creating_the_review() {
    let t = acceptance_pending(s5(TaskPhase::Review));
    assert_eq!(eval(t, LATE).0, vec![create_review()]);
}

#[test]
fn acceptance_pending_exception_is_only_for_creating_a_review() {
    for (name, task) in [
        ("S1 retry", s1(TaskPhase::Review)),
        ("S8 retry", s8(TaskPhase::Review, StatusCheck::NotWorking)),
    ] {
        assert_eq!(eval(acceptance_pending(task), LATE).0, vec![], "{name}");
    }
}

#[test]
fn other_waiting_reasons_and_other_availabilities_forbid_the_review() {
    for (availability, block_reason) in [
        (Availability::WaitingDecision, Some("decision_pending")),
        (Availability::WaitingDecision, Some("approval_required")),
        (Availability::WaitingDecision, None),
        (Availability::Blocked, Some("acceptance_pending")),
        (Availability::Paused, Some("acceptance_pending")),
        (Availability::Unknown, Some("acceptance_pending")),
        (Availability::NeedsContext, Some("context_missing")),
        (Availability::Unknown, Some("safe_mode")),
    ] {
        let t = TaskFact {
            availability,
            block_reason,
            ..s5(TaskPhase::Review)
        };
        assert_eq!(eval(t, LATE).0, vec![], "{availability:?}/{block_reason:?}");
    }
}

#[test]
fn budget_exceeded_forbids_every_launch() {
    for (name, task, _) in launch_paths() {
        let t = TaskFact {
            budget_exceeded: true,
            ..task
        };
        assert_eq!(eval(t, LATE).0, vec![budget()], "{name}");
    }
}

#[test]
fn unknown_dispatch_forbids_every_launch() {
    for (name, task, _) in launch_paths() {
        let t = TaskFact {
            dispatch: Dispatch::Unknown { since_ms: LATE },
            ..task
        };
        assert_eq!(eval(t, LATE).0, vec![], "{name}");
    }
}

#[test]
fn repeated_fingerprint_forbids_every_launch() {
    for (name, task, _) in launch_paths() {
        let t = TaskFact {
            fingerprint_repeats: 2,
            ..task
        };
        assert_eq!(eval(t, LATE).0, vec![repeated()], "{name}");
    }
}

#[test]
fn gates_keep_nudge_replacement_status_request_and_escalation() {
    for availability in [
        Availability::Blocked,
        Availability::WaitingDecision,
        Availability::NeedsContext,
        Availability::Paused,
        Availability::Unknown,
    ] {
        let check = |task: TaskFact, want: Action| {
            let t = TaskFact {
                availability,
                budget_exceeded: false,
                ..task
            };
            assert_eq!(eval(t, LATE).0, vec![want], "{availability:?}");
        };
        check(s3(TaskPhase::Work, 0), nudge());
        check(s3(TaskPhase::Work, 2), replace());
        check(s8(TaskPhase::Work, StatusCheck::None), ask_status());
        check(
            TaskFact {
                continuations: 3,
                ..s1(TaskPhase::Work)
            },
            limit(),
        );
    }
    // бюджет и неизвестный исход не гасят напоминание и предложение замены
    let over_budget = TaskFact {
        budget_exceeded: true,
        ..s3(TaskPhase::Work, 2)
    };
    assert_eq!(eval(over_budget, LATE).0, vec![budget(), replace()]);
    let unknown = TaskFact {
        dispatch: Dispatch::Unknown { since_ms: LATE },
        ..s3(TaskPhase::Work, 0)
    };
    assert_eq!(eval(unknown, LATE).0, vec![nudge()]);
}

// --- S1 + S8: одна задача — одно продолжение ---------------------------------

fn finished_and_quiet(status_check: StatusCheck) -> TaskFact {
    TaskFact {
        finished_without_result_since_ms: Some(0),
        ..s8(TaskPhase::Work, status_check)
    }
}

#[test]
fn finished_and_confirmed_not_working_give_exactly_one_retry() {
    assert_eq!(
        eval(finished_and_quiet(StatusCheck::NotWorking), LATE).0,
        vec![retry()]
    );
}

#[test]
fn finished_and_confirmed_not_working_at_limit_give_exactly_one_escalation() {
    let t = TaskFact {
        continuations: 3,
        ..finished_and_quiet(StatusCheck::NotWorking)
    };
    assert_eq!(eval(t, LATE).0, vec![limit()]);
}

#[test]
fn finished_thread_is_not_asked_for_status() {
    // тред завершён: тишина объяснена самим фактом завершения (S1), а не зависанием
    for status in [
        StatusCheck::None,
        StatusCheck::Requested { until_ms: 6000 },
        StatusCheck::Requested { until_ms: 100 },
    ] {
        assert_eq!(
            eval(finished_and_quiet(status), LATE).0,
            vec![retry()],
            "{status:?}"
        );
    }
}

/// Единственное исключение из S1: P6B-06 (3) «turn.failed rate-limit → ожидание, а не перезапуск».
#[test]
fn finished_by_rate_limit_waits_instead_of_retrying_or_escalating() {
    let explained = StatusCheck::Explained {
        by: Explanation::RateLimited,
    };
    for continuations in [0, 3] {
        let t = TaskFact {
            continuations,
            ..finished_and_quiet(explained)
        };
        assert_eq!(
            eval(t, LATE),
            (
                vec![act(Intent::WaitUntil, "rate_limited")],
                Some(LATE + 1000)
            ),
            "continuations={continuations}"
        );
    }
}

#[test]
fn finished_with_any_other_fact_follows_s1() {
    // у документов нет исключения для этих фактов: тред завершён без результата → продолжение
    for by in [
        Explanation::ToolBusy,
        Explanation::ApprovalRequired,
        Explanation::NodeUnreachable,
    ] {
        let t = finished_and_quiet(StatusCheck::Explained { by });
        assert_eq!(eval(t.clone(), LATE).0, vec![retry()], "{by:?}");
        let exhausted = TaskFact {
            continuations: 3,
            ..t
        };
        assert_eq!(eval(exhausted, LATE).0, vec![limit()], "{by:?}");
    }
}

#[test]
fn received_result_disables_s1_and_s8() {
    // S3: «результат получен» — значит S1 («нет result») и подозрение на зависание не применимы
    let both = TaskFact {
        finished_without_result_since_ms: Some(0),
        quiet_since_ms: Some(0),
        status_check: StatusCheck::NotWorking,
        ..s3(TaskPhase::Work, 2)
    };
    assert_eq!(eval(both, LATE).0, vec![replace()]);
    let waiting = TaskFact {
        finished_without_result_since_ms: Some(0),
        quiet_since_ms: Some(0),
        ..s3(TaskPhase::Work, 0)
    };
    assert_eq!(eval(waiting, LATE).0, vec![nudge()]);
}

// --- S3 ----------------------------------------------------------------------

#[test]
fn s3_nudges_below_the_limit_and_proposes_replacement_from_the_limit() {
    for (nudges, want, wake) in [
        (0, nudge(), Some(LATE + 1000)),
        (1, nudge(), Some(LATE + 1000)),
        (2, replace(), None),
        (3, replace(), None),
    ] {
        assert_eq!(
            eval(s3(TaskPhase::Work, nudges), LATE),
            (vec![want], wake),
            "nudges={nudges}"
        );
    }
    let at = s3(TaskPhase::Work, 2);
    assert_eq!(eval(at, 1000), (vec![], Some(1001)));
}

// --- S8: все состояния проверки статуса --------------------------------------

#[test]
fn s8_table_of_status_check_states() {
    let explained = |by| StatusCheck::Explained { by };
    let cases: [(StatusCheck, u32, Vec<Action>); 10] = [
        (StatusCheck::None, 0, vec![ask_status()]),
        (
            StatusCheck::Requested { until_ms: 6000 },
            0,
            vec![wait_status()],
        ),
        (
            StatusCheck::Requested { until_ms: LATE },
            0,
            vec![wait_status()],
        ),
        (
            StatusCheck::Requested { until_ms: 4999 },
            0,
            vec![escalate_unknown()],
        ),
        (
            explained(Explanation::ToolBusy),
            0,
            vec![act(Intent::WaitUntil, "tool_busy")],
        ),
        (
            explained(Explanation::ApprovalRequired),
            0,
            vec![act(Intent::WaitUntil, "approval_required")],
        ),
        (
            explained(Explanation::RateLimited),
            3,
            vec![act(Intent::WaitUntil, "rate_limited")],
        ),
        (
            explained(Explanation::NodeUnreachable),
            3,
            vec![act(Intent::WaitUntil, "node_unreachable")],
        ),
        (StatusCheck::NotWorking, 2, vec![retry()]),
        (StatusCheck::NotWorking, 3, vec![limit()]),
    ];
    for (status_check, continuations, want) in cases {
        let t = TaskFact {
            continuations,
            ..s8(TaskPhase::Work, status_check)
        };
        assert_eq!(eval(t, LATE).0, want, "{status_check:?}/{continuations}");
    }
}

/// Литералы T1149 В2: тишина с 0, T = 1000.
#[test]
fn s8_literals_of_one_allowed_request() {
    let quiet = |status_check, status_requests| TaskFact {
        status_check,
        status_requests,
        ..s8(TaskPhase::Work, StatusCheck::None)
    };
    let requested = StatusCheck::Requested { until_ms: 2001 };
    assert_eq!(
        eval(quiet(StatusCheck::None, 0), 1001),
        (vec![ask_status()], Some(2001))
    );
    assert_eq!(
        eval(quiet(requested, 1), 2001),
        (vec![wait_status()], Some(2002))
    );
    assert_eq!(
        eval(quiet(requested, 1), 2002),
        (vec![escalate_unknown()], None)
    );
    // запросы исчерпаны, а ожидающего запроса нет — тоже вопрос владельцу
    assert_eq!(
        eval(quiet(StatusCheck::None, 1), 2002),
        (vec![escalate_unknown()], None)
    );
}

#[test]
fn s8_literals_of_two_allowed_requests() {
    let policy = Policy {
        max_status_requests: 2,
        ..POLICY
    };
    let t = |status_requests| TaskFact {
        status_requests,
        ..s8(TaskPhase::Work, StatusCheck::Requested { until_ms: 2001 })
    };
    assert_eq!(
        eval_with(&policy, t(1), 2002),
        (vec![ask_status()], Some(3002))
    );
    assert_eq!(
        eval_with(&policy, t(2), 2002),
        (vec![escalate_unknown()], None)
    );
}

#[test]
fn silence_alone_never_retries_reassigns_or_escalates_before_a_missed_check() {
    for now in [1001, 2001, 10_000, 1_000_000_000] {
        for continuations in [0, 2, 3, 100] {
            for status_check in [
                StatusCheck::None,
                StatusCheck::Requested { until_ms: now },
                StatusCheck::Requested { until_ms: u64::MAX },
            ] {
                let t = TaskFact {
                    continuations,
                    ..s8(TaskPhase::Work, status_check)
                };
                let actions = eval(t, now).0;
                assert!(
                    actions.iter().all(|a| !matches!(
                        a.intent,
                        Intent::Retry | Intent::Reassign | Intent::Escalate
                    )),
                    "{status_check:?} now={now}: {actions:?}"
                );
            }
        }
    }
}

#[test]
fn unanswered_status_request_never_retries_or_reassigns() {
    for continuations in [0, 2, 3] {
        let t = TaskFact {
            continuations,
            ..s8(TaskPhase::Work, StatusCheck::Requested { until_ms: 1500 })
        };
        assert_eq!(eval(t, 1501), (vec![escalate_unknown()], None));
    }
}

#[test]
fn unknown_dispatch_and_unanswered_request_stay_two_escalations() {
    // объединять нельзя: в выходе не было бы видно, что сработали и S6, и S8
    let t = TaskFact {
        dispatch: Dispatch::Unknown { since_ms: 0 },
        ..s8(TaskPhase::Work, StatusCheck::Requested { until_ms: 1500 })
    };
    assert_eq!(
        eval(t, LATE).0,
        vec![escalate_unknown(), escalate_unknown()]
    );
}

// --- S1: срок результата — общий T (T1149 В5) --------------------------------

#[test]
fn s1_acts_only_past_t_after_the_thread_finished() {
    let t = TaskFact {
        finished_without_result_since_ms: Some(700),
        ..fact(TaskPhase::Work)
    };
    // срок T = 1000: ровно на сроке ещё ждём
    assert_eq!(eval(t.clone(), 1700), (vec![], Some(1701)));
    assert_eq!(eval(t, 1701), (vec![retry()], None));
}

#[test]
fn finished_thread_before_the_deadline_is_neither_asked_nor_escalated() {
    let t = TaskFact {
        finished_without_result_since_ms: Some(LATE),
        continuations: 3,
        ..s8(TaskPhase::Work, StatusCheck::Requested { until_ms: 0 })
    };
    assert_eq!(eval(t, LATE), (vec![], Some(LATE + 1001)));
}

// --- один запуск на задачу: получатель уже назначен --------------------------

#[test]
fn review_with_an_unaccepted_handoff_does_not_create_a_second_assignment() {
    for (nudges, want) in [(0, nudge()), (2, replace())] {
        let t = TaskFact {
            independent_review: false,
            ..s3(TaskPhase::Review, nudges)
        };
        assert_eq!(eval(t, LATE).0, vec![want], "nudges={nudges}");
    }
}

#[test]
fn review_with_a_live_attempt_does_not_create_a_second_assignment() {
    // тред попытки известен снимку: молчит или завершён без результата
    let finished = TaskFact {
        finished_without_result_since_ms: Some(0),
        ..fact(TaskPhase::Review)
    };
    assert_eq!(eval(finished, LATE).0, vec![retry()]);
    let asked = TaskFact {
        quiet_since_ms: Some(0),
        ..fact(TaskPhase::Review)
    };
    assert_eq!(eval(asked, LATE).0, vec![ask_status()]);
    let recently_quiet = TaskFact {
        quiet_since_ms: Some(LATE),
        ..fact(TaskPhase::Review)
    };
    assert_eq!(eval(recently_quiet, LATE).0, vec![]);
}

// --- S2: один раз за окно (T1149 В4) -----------------------------------------

fn s2_escalated_at(at: u64) -> TaskFact {
    TaskFact {
        no_executor_escalated_at_ms: Some(at),
        ..s2(TaskPhase::Ready)
    }
}

#[test]
fn s2_is_silent_up_to_the_end_of_the_window_and_escalates_after_it() {
    let t = s2_escalated_at(0);
    assert_eq!(eval(t.clone(), HOUR), (vec![], Some(HOUR + 1)));
    assert_eq!(eval(t, HOUR + 1), (vec![no_executor()], None));
}

#[test]
fn s2_window_comes_from_the_policy() {
    let policy = Policy {
        no_executor_window_ms: 2000,
        ..POLICY
    };
    let t = s2_escalated_at(3000);
    assert_eq!(eval_with(&policy, t.clone(), 5000), (vec![], Some(5001)));
    assert_eq!(eval_with(&policy, t, 5001), (vec![no_executor()], None));
}

// --- политика: нули отвергаются ----------------------------------------------

#[test]
fn zero_limits_and_window_are_refused() {
    for bad in [
        Policy {
            same_failure_limit: 0,
            ..POLICY
        },
        Policy {
            max_status_requests: 0,
            ..POLICY
        },
        Policy {
            no_executor_window_ms: 0,
            ..POLICY
        },
    ] {
        let r = decide(&Snapshot { tasks: vec![] }, Signal::Evaluate, &bad, 1);
        assert_eq!(r, Err(DecideError::InvalidPolicy), "{bad:?}");
    }
}

// --- wakeAt ------------------------------------------------------------------

/// Инвариант T1149: wakeAt, если задан, строго позже now. Перебор моментов вокруг всех порогов.
#[test]
fn wake_at_is_always_strictly_after_now() {
    let tasks = |phase| {
        [
            s1(phase),
            s2(phase),
            s2_escalated_at(0),
            s3(phase, 0),
            s3(phase, 2),
            s5(phase),
            s6(phase),
            s8(phase, StatusCheck::None),
            s8(phase, StatusCheck::Requested { until_ms: 1000 }),
            s8(phase, StatusCheck::Requested { until_ms: 2001 }),
            s8(
                phase,
                StatusCheck::Explained {
                    by: Explanation::ToolBusy,
                },
            ),
        ]
    };
    for t_ms in [0, 1000] {
        let policy = Policy { t_ms, ..POLICY };
        for now in [0, 1, 999, 1000, 1001, 2000, 2001, 2002, HOUR, HOUR + 1] {
            for phase in TaskPhase::ALL {
                for task in tasks(phase) {
                    let (_, wake) = eval_with(&policy, task.clone(), now);
                    assert!(
                        wake.is_none_or(|w| w > now),
                        "now={now} wake={wake:?}: {task:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn zero_t_policy_still_wakes_in_the_future() {
    let policy = Policy { t_ms: 0, ..POLICY };
    assert_eq!(
        eval_with(&policy, s8(TaskPhase::Work, StatusCheck::None), 7),
        (vec![ask_status()], Some(8))
    );
    assert_eq!(
        eval_with(&policy, s3(TaskPhase::Work, 0), 7),
        (vec![nudge()], Some(8))
    );
}

#[test]
fn wake_per_state_matches_table() {
    // ready: S2 — since + T + 1
    assert_eq!(eval(s2(TaskPhase::Ready), 0).1, Some(1001));
    // review: S5 — phase_since + T + 1
    assert_eq!(eval(s5(TaskPhase::Review), 0).1, Some(1001));
    // S6 в analysis, ready, work и review — since + 4·T_settle + 1
    for phase in [
        TaskPhase::Analysis,
        TaskPhase::Ready,
        TaskPhase::Work,
        TaskPhase::Review,
    ] {
        assert_eq!(eval(s6(phase), 0).1, Some(2001), "{phase:?}");
    }
    // S1, S3 и S8 в analysis, work и review — since + T + 1; в ready они не действуют
    for phase in [TaskPhase::Analysis, TaskPhase::Work, TaskPhase::Review] {
        assert_eq!(eval(s3(phase, 0), 0).1, Some(1001), "S3 {phase:?}");
        assert_eq!(
            eval(s8(phase, StatusCheck::None), 0).1,
            Some(1001),
            "S8 {phase:?}"
        );
    }
    assert_eq!(eval(s3(TaskPhase::Ready, 0), 0).1, None);
    assert_eq!(eval(s8(TaskPhase::Ready, StatusCheck::None), 0).1, None);
}

#[test]
fn nudge_wakes_at_now_plus_t() {
    assert_eq!(eval(s3(TaskPhase::Work, 0), 1500).1, Some(2500));
}

// --- привязка действий: пустой id не проходит --------------------------------

#[test]
fn a_task_with_empty_id_and_an_action_is_refused_by_decide() {
    let t = TaskFact {
        id: String::new(),
        ..s4(TaskPhase::Work)
    };
    let r = decide(
        &Snapshot { tasks: vec![t] },
        Signal::Evaluate,
        &POLICY,
        LATE,
    );
    assert_eq!(r, Err(DecideError::ForeignIntent));
}

// --- перечни причин ----------------------------------------------------------

#[test]
fn block_reasons_of_the_core_match_data_schema_section_0() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../docs/architecture/data-schema.md");
    let doc = std::fs::read_to_string(path).expect("data-schema.md читается");
    let line = doc
        .lines()
        .find(|l| l.starts_with("| `task.block_reason`"))
        .expect("строка block_reason в §0");
    let cell = line.split('|').nth(2).unwrap();
    // в ячейке §0 есть пояснения со своими словами в кавычках: порядок значений берём из §0b.1
    let labels = doc
        .lines()
        .find(|l| l.starts_with("| `status.blockReason`"))
        .expect("строка status.blockReason в §0b.1");
    let listed: Vec<&str> = labels
        .split('|')
        .nth(2)
        .unwrap()
        .split('`')
        .skip(1)
        .step_by(2)
        .collect();
    assert_eq!(BLOCK_REASONS.to_vec(), listed);
    for reason in &listed {
        assert!(cell.contains(&format!("`{reason}`")), "{reason} нет в §0");
    }
}

#[test]
fn rule_reasons_are_a_separate_list_from_block_reasons() {
    assert_eq!(
        RULE_REASONS,
        [
            "finished_without_result",
            "handoff_unaccepted",
            "max_continuations",
            "max_nudges",
            "rate_limited",
            "same_failure_limit",
            "tool_busy",
        ]
    );
    assert!(RULE_REASONS.iter().all(|r| !BLOCK_REASONS.contains(r)));
}
