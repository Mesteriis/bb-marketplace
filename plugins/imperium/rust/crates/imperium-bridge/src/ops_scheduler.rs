//! ABI v1, PR-05b: `decide` с `signal.kind="tick"` над `imperium_core::exec::queue`. Здесь только разбор формы
//! входа тика (D377, T1284: строгие ключи, все поля обязательны); правила — в ядре. Ответ — форма PR-05a и
//! `placements` с выбранной парой на каждое `create_assignment` и `fairness` после выдач (D421).
use crate::codec::Value as V;
use crate::ops_exec::{
    INVALID, Object, Result, UNSUPPORTED, block_reason, count, encode, flag, get, ms, object, text,
};
use imperium_core::exec::limits::{Campaign, Fairness, Limits, Pause, Waiting};
use imperium_core::exec::queue::{Placement, TickError, TickPolicy, TickSnapshot, tick};
use imperium_core::exec::ready::{Dependency, QueueTask};
use imperium_core::exec::select_executor::{Candidate, CandidateState};
use imperium_core::exec::task_machine::{Availability, TaskPhase};

const TASK_KEYS: &str = "id rev phase availability block_reason has_live_assignment priority created campaign_id inputs_current depends_on executors";

/// Вызов `decide` с сигналом тика. Запрос с политикой надзора (`t_ms`) — это вход `evaluate`: `ops_exec` отвечает
/// на сигнал `tick` в нём `unsupported_value`, как до тика (литерал `exec-parity.test.ts`).
pub fn is_tick(payload: &V) -> bool {
    let kind = field(payload, "signal").and_then(|signal| field(signal, "kind"));
    let supervision = field(payload, "policy").and_then(|policy| field(policy, "t_ms"));
    supervision.is_none() && matches!(kind, Some(V::Str(kind)) if kind == "tick")
}

fn field<'a>(value: &'a V, key: &str) -> Option<&'a V> {
    let V::Object(pairs) = value else { return None };
    pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn list<T>(o: &Object, key: &str, item: fn(&V) -> Result<T>) -> Result<Vec<T>> {
    match get(o, key)? {
        V::Array(items) => items.iter().map(item).collect(),
        _ => Err(INVALID),
    }
}

fn integer(o: &Object, key: &str) -> Result<i64> {
    match get(o, key)? {
        V::Int(n) => Ok(*n),
        _ => Err(INVALID),
    }
}

/// Целое от 0: ревизия и счётчики.
fn natural(o: &Object, key: &str) -> Result<u64> {
    u64::try_from(integer(o, key)?).map_err(|_| INVALID)
}

fn optional_text(o: &Object, key: &str) -> Result<Option<String>> {
    match get(o, key)? {
        V::Null => Ok(None),
        V::Str(s) => Ok(Some(s.clone())),
        _ => Err(INVALID),
    }
}

fn dependency(v: &V) -> Result<Dependency> {
    let o = object(v, "task_id closed")?;
    Ok(Dependency {
        task_id: text(o, "task_id")?.to_string(),
        closed: flag(o, "closed")?,
    })
}

fn candidate(v: &V) -> Result<Candidate> {
    let o = object(v, "node_id host_id state")?;
    let state = match text(o, "state")? {
        "ok" => CandidateState::Ok,
        "busy" => CandidateState::Busy,
        "node_unreachable" => CandidateState::NodeUnreachable,
        "node_incompatible" => CandidateState::NodeIncompatible,
        _ => return Err(UNSUPPORTED),
    };
    Ok(Candidate {
        node_id: text(o, "node_id")?.to_string(),
        host_id: text(o, "host_id")?.to_string(),
        state,
    })
}

fn task(v: &V) -> Result<QueueTask> {
    let o = object(v, TASK_KEYS)?;
    Ok(QueueTask {
        id: text(o, "id")?.to_string(),
        rev: natural(o, "rev")?,
        phase: TaskPhase::parse(text(o, "phase")?).ok_or(UNSUPPORTED)?,
        availability: Availability::parse(text(o, "availability")?).ok_or(UNSUPPORTED)?,
        block_reason: block_reason(o)?,
        has_live_assignment: flag(o, "has_live_assignment")?,
        priority: integer(o, "priority")?,
        created_ms: ms(get(o, "created")?)?,
        campaign_id: text(o, "campaign_id")?.to_string(),
        inputs_current: flag(o, "inputs_current")?,
        depends_on: list(o, "depends_on", dependency)?,
        executors: list(o, "executors", candidate)?,
    })
}

fn pause(o: &Object) -> Result<Option<Pause>> {
    match get(o, "pause")? {
        V::Null => Ok(None),
        V::Str(kind) => match kind.as_str() {
            "paused_by_owner" => Ok(Some(Pause::ByOwner)),
            "paused_unverified" => Ok(Some(Pause::Unverified)),
            _ => Err(UNSUPPORTED),
        },
        _ => Err(INVALID),
    }
}

fn campaign(v: &V) -> Result<Campaign> {
    let o = object(v, "id pause")?;
    Ok(Campaign {
        id: text(o, "id")?.to_string(),
        pause: pause(o)?,
    })
}

fn limits(v: &V) -> Result<Limits> {
    let o = object(v, "parallel_capacity parallel_used")?;
    Ok(Limits {
        parallel_capacity: count(o, "parallel_capacity")?,
        parallel_used: count(o, "parallel_used")?,
    })
}

fn waiting(v: &V) -> Result<Waiting> {
    let o = object(v, "campaign_id since")?;
    Ok(Waiting {
        campaign_id: text(o, "campaign_id")?.to_string(),
        since: natural(o, "since")?,
    })
}

fn fairness(v: &V) -> Result<Fairness> {
    let o = object(v, "last_campaign run slot_seq waiting")?;
    Ok(Fairness {
        last_campaign: optional_text(o, "last_campaign")?,
        run: count(o, "run")?,
        slot_seq: natural(o, "slot_seq")?,
        waiting: list(o, "waiting", waiting)?,
    })
}

fn snapshot(v: &V) -> Result<TickSnapshot> {
    let o = object(v, "tasks campaigns limits fairness")?;
    Ok(TickSnapshot {
        tasks: list(o, "tasks", task)?,
        campaigns: list(o, "campaigns", campaign)?,
        limits: limits(get(o, "limits")?)?,
        fairness: fairness(get(o, "fairness")?)?,
    })
}

fn placement(p: Placement) -> V {
    V::Object(vec![
        ("task_id".into(), V::Str(p.task_id)),
        ("node_id".into(), V::Str(p.node_id)),
        ("host_id".into(), V::Str(p.host_id)),
    ])
}

/// Счётчик выдач: значение вне грамматики ответа отвергнет кодек.
fn number(n: u64) -> V {
    V::Int(i64::try_from(n).unwrap_or(i64::MAX))
}

fn state(f: Fairness) -> V {
    let waiting = f.waiting.into_iter().map(|w| {
        V::Object(vec![
            ("campaign_id".into(), V::Str(w.campaign_id)),
            ("since".into(), number(w.since)),
        ])
    });
    V::Object(vec![
        (
            "last_campaign".into(),
            f.last_campaign.map_or(V::Null, V::Str),
        ),
        ("run".into(), V::Int(i64::from(f.run))),
        ("slot_seq".into(), number(f.slot_seq)),
        ("waiting".into(), V::Array(waiting.collect())),
    ])
}

/// Ответ тика: три поля PR-05a, как у `evaluate`, `placements` (T1284 (1)) и `fairness` (D421).
fn response(decision: V, placements: Vec<Placement>, fairness: Fairness) -> V {
    let V::Object(mut fields) = decision else {
        return decision;
    };
    let pairs = placements.into_iter().map(placement).collect();
    fields.push(("placements".into(), V::Array(pairs)));
    fields.push(("fairness".into(), state(fairness)));
    V::Object(fields)
}

/// Отказ тика: код и, где план называет поле, его имя.
pub struct Refusal {
    pub code: &'static str,
    pub field: Option<&'static str>,
}

impl From<&'static str> for Refusal {
    fn from(code: &'static str) -> Self {
        Refusal { code, field: None }
    }
}

fn refusal(error: TickError) -> Refusal {
    let overflow = error == TickError::SlotCountOverflow;
    Refusal {
        code: INVALID,
        field: overflow.then_some("fairness.slot_seq"),
    }
}

/// `now` обязателен по форме вызова, но тик его не использует: таймеров у тика нет (D377).
pub fn run(payload: &V) -> std::result::Result<V, Refusal> {
    let o = object(payload, "snapshot signal policy now")?;
    object(get(o, "signal")?, "kind")?;
    ms(get(o, "now")?)?;
    let policy = object(get(o, "policy")?, "fair_run_limit")?;
    let policy = TickPolicy {
        fair_run_limit: count(policy, "fair_run_limit")?,
    };
    let result = tick(&snapshot(get(o, "snapshot")?)?, &policy).map_err(refusal)?;
    let decision = encode(result.decision);
    Ok(response(decision, result.placements, result.fairness))
}
