//! ABI v1, PR-05a: операции `decide` и `transition` над чистым ядром `imperium_core::exec`.
//! Форма проверяется здесь (строгие ключи, время строкой мс, закрытые перечни); правил нет — они в ядре.
use crate::codec::Value as V;
use imperium_core::exec::decision::{
    DecideError, Decision, Dispatch, Explanation, Intent, Policy, Signal, Snapshot, StatusCheck,
    TaskFact, decide,
};
use imperium_core::exec::task_machine::{Availability, TaskPhase, parse_block_reason};
use imperium_core::exec::{Machine, TransitionError, transition};

pub(crate) type Result<T> = std::result::Result<T, &'static str>;
pub(crate) type Object = [(String, V)];

pub(crate) const INVALID: &str = "invalid_request";
pub(crate) const UNSUPPORTED: &str = "unsupported_value";

pub(crate) fn object<'a>(v: &'a V, keys: &str) -> Result<&'a Object> {
    let V::Object(o) = v else { return Err(INVALID) };
    if o.iter()
        .any(|(k, _)| !keys.split_ascii_whitespace().any(|s| s == k))
    {
        return Err(INVALID);
    }
    Ok(o)
}

pub(crate) fn get<'a>(o: &'a Object, key: &str) -> Result<&'a V> {
    o.iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v)
        .ok_or(INVALID)
}

pub(crate) fn text<'a>(o: &'a Object, key: &str) -> Result<&'a str> {
    match get(o, key)? {
        V::Str(s) => Ok(s),
        _ => Err(INVALID),
    }
}

/// Время мс — строка из цифр (ADR-0013 §3: без BigInt через границу).
pub(crate) fn ms(v: &V) -> Result<u64> {
    match v {
        V::Str(s) if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) => {
            s.parse().map_err(|_| INVALID)
        }
        _ => Err(INVALID),
    }
}

fn opt_ms(o: &Object, key: &str) -> Result<Option<u64>> {
    match get(o, key)? {
        V::Null => Ok(None),
        v => ms(v).map(Some),
    }
}

pub(crate) fn count(o: &Object, key: &str) -> Result<u32> {
    match get(o, key)? {
        V::Int(n) => u32::try_from(*n).map_err(|_| INVALID),
        _ => Err(INVALID),
    }
}

pub(crate) fn flag(o: &Object, key: &str) -> Result<bool> {
    match get(o, key)? {
        V::Bool(b) => Ok(*b),
        _ => Err(INVALID),
    }
}

/// Факты проверки статуса: `explained` принимает только факты из закрытого перечня (T1137, шаг 2).
fn status_check(v: &V) -> Result<StatusCheck> {
    let o = object(v, "state until by")?;
    match text(o, "state")? {
        "none" => Ok(StatusCheck::None),
        "requested" => Ok(StatusCheck::Requested {
            until_ms: ms(get(o, "until")?)?,
        }),
        "explained" => Ok(StatusCheck::Explained {
            by: explanation(text(o, "by")?)?,
        }),
        "not_working" => Ok(StatusCheck::NotWorking),
        _ => Err(UNSUPPORTED),
    }
}

fn explanation(name: &str) -> Result<Explanation> {
    match name {
        "tool_busy" => Ok(Explanation::ToolBusy),
        "approval_required" => Ok(Explanation::ApprovalRequired),
        "rate_limited" => Ok(Explanation::RateLimited),
        "node_unreachable" => Ok(Explanation::NodeUnreachable),
        _ => Err(UNSUPPORTED),
    }
}

pub(crate) fn block_reason(o: &Object) -> Result<Option<&'static str>> {
    match get(o, "block_reason")? {
        V::Null => Ok(None),
        V::Str(s) => parse_block_reason(s).map(Some).ok_or(UNSUPPORTED),
        _ => Err(INVALID),
    }
}

fn dispatch(v: &V) -> Result<Dispatch> {
    let o = object(v, "state since")?;
    match text(o, "state")? {
        "none" => Ok(Dispatch::None),
        "sent" => Ok(Dispatch::Sent),
        "unknown" => Ok(Dispatch::Unknown {
            since_ms: ms(get(o, "since")?)?,
        }),
        _ => Err(UNSUPPORTED),
    }
}

const TASK_KEYS: &str = "id rev phase availability block_reason phase_since independent_review fingerprint_repeats dispatch budget_exceeded finished_without_result_since continuations ready_without_executor_since no_executor_escalated_at handoff_unaccepted_since nudges quiet_since status_check status_requests";

fn task(v: &V) -> Result<TaskFact> {
    let o = object(v, TASK_KEYS)?;
    let phase = TaskPhase::parse(text(o, "phase")?).ok_or(UNSUPPORTED)?;
    let rev = match get(o, "rev")? {
        V::Int(n) => u64::try_from(*n).map_err(|_| INVALID)?,
        _ => return Err(INVALID),
    };
    Ok(TaskFact {
        id: text(o, "id")?.to_string(),
        rev,
        phase,
        availability: Availability::parse(text(o, "availability")?).ok_or(UNSUPPORTED)?,
        block_reason: block_reason(o)?,
        phase_since_ms: ms(get(o, "phase_since")?)?,
        independent_review: flag(o, "independent_review")?,
        fingerprint_repeats: count(o, "fingerprint_repeats")?,
        dispatch: dispatch(get(o, "dispatch")?)?,
        budget_exceeded: flag(o, "budget_exceeded")?,
        finished_without_result_since_ms: opt_ms(o, "finished_without_result_since")?,
        continuations: count(o, "continuations")?,
        ready_without_executor_since_ms: opt_ms(o, "ready_without_executor_since")?,
        no_executor_escalated_at_ms: opt_ms(o, "no_executor_escalated_at")?,
        handoff_unaccepted_since_ms: opt_ms(o, "handoff_unaccepted_since")?,
        nudges: count(o, "nudges")?,
        quiet_since_ms: opt_ms(o, "quiet_since")?,
        status_check: status_check(get(o, "status_check")?)?,
        status_requests: count(o, "status_requests")?,
    })
}

fn snapshot(v: &V) -> Result<Snapshot> {
    let o = object(v, "tasks")?;
    let V::Array(items) = get(o, "tasks")? else {
        return Err(INVALID);
    };
    Ok(Snapshot {
        tasks: items.iter().map(task).collect::<Result<Vec<_>>>()?,
    })
}

fn policy(v: &V) -> Result<Policy> {
    let o = object(
        v,
        "t_ms t_settle_ms same_failure_limit max_continuations max_nudges max_status_requests no_executor_window_ms",
    )?;
    Ok(Policy {
        t_ms: ms(get(o, "t_ms")?)?,
        t_settle_ms: ms(get(o, "t_settle_ms")?)?,
        same_failure_limit: count(o, "same_failure_limit")?,
        max_continuations: count(o, "max_continuations")?,
        max_nudges: count(o, "max_nudges")?,
        max_status_requests: count(o, "max_status_requests")?,
        no_executor_window_ms: ms(get(o, "no_executor_window_ms")?)?,
    })
}

fn signal(v: &V) -> Result<Signal> {
    let o = object(v, "kind")?;
    match text(o, "kind")? {
        "evaluate" => Ok(Signal::Evaluate),
        _ => Err(UNSUPPORTED),
    }
}

fn intent_name(i: Intent) -> &'static str {
    match i {
        Intent::CreateAssignment => "create_assignment",
        Intent::ReserveSlot => "reserve_slot",
        Intent::Retry => "retry",
        Intent::Reassign => "reassign",
        Intent::Escalate => "escalate",
        Intent::WaitUntil => "wait_until",
        Intent::RequestStatus => "request_status",
        Intent::NudgeRecipient => "nudge_recipient",
        Intent::ProposeReplacement => "propose_replacement",
    }
}

fn s(text: &str) -> V {
    V::Str(text.to_string())
}

pub(crate) fn encode(d: Decision) -> V {
    V::Object(vec![
        (
            "actions".into(),
            V::Array(
                d.actions
                    .into_iter()
                    .map(|a| {
                        V::Object(vec![
                            ("task_id".into(), V::Str(a.task_id)),
                            ("intent".into(), s(intent_name(a.intent))),
                            ("reason".into(), s(a.reason)),
                        ])
                    })
                    .collect(),
            ),
        ),
        (
            "wakeAt".into(),
            d.wake_at_ms.map_or(V::Null, |t| V::Str(t.to_string())),
        ),
        (
            "preconditions".into(),
            V::Array(
                d.preconditions
                    .into_iter()
                    .map(|p| {
                        V::Object(vec![
                            ("entity".into(), s(p.entity)),
                            ("id".into(), V::Str(p.id)),
                            ("rev".into(), V::Int(p.rev as i64)),
                        ])
                    })
                    .collect(),
            ),
        ),
    ])
}

/// `decide`: снимок, сигнал, политика и `now` (строка мс) → намерения, причины, wakeAt, предусловия.
fn run_decide(payload: &V) -> Result<V> {
    let o = object(payload, "snapshot signal policy now")?;
    let snap = snapshot(get(o, "snapshot")?)?;
    let sig = signal(get(o, "signal")?)?;
    let pol = policy(get(o, "policy")?)?;
    let now = ms(get(o, "now")?)?;
    match decide(&snap, sig, &pol, now) {
        Ok(d) => Ok(encode(d)),
        Err(
            DecideError::DuplicateTaskId | DecideError::InvalidPolicy | DecideError::ForeignIntent,
        ) => Err(INVALID),
    }
}

/// `transition`: машина, текущее состояние и событие (целевое состояние). Ошибка — код, состояние не меняется.
fn run_transition(payload: &V) -> Result<V> {
    let o = object(payload, "machine state event")?;
    let machine = Machine::parse(text(o, "machine")?).ok_or(UNSUPPORTED)?;
    match transition(machine, text(o, "state")?, text(o, "event")?) {
        Ok(state) => Ok(V::Object(vec![("state".into(), s(state))])),
        Err(TransitionError::InvalidTransition) => Err("invalid_transition"),
        Err(TransitionError::UnsupportedValue) => Err(UNSUPPORTED),
    }
}

/// Точка входа диспетчера: `op` уже выбран диспетчером (`decide` или `transition`).
pub fn run(op: &str, payload: &V) -> Result<V> {
    match op {
        "decide" => run_decide(payload),
        "transition" => run_transition(payload),
        _ => Err(UNSUPPORTED),
    }
}
