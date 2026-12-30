//! Готовность задачи в очереди тика (PR-05b, проверки (1), (2)). Факты (закрыта ли зависимость, актуальны ли
//! входы) считает вызывающий; здесь только старшинство причин (data-schema §0a.3; T1284).

use super::limits::Pause;
use super::select_executor::{Candidate, occupied, unsuitable};
use super::task_machine::{Availability, TaskPhase};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dependency {
    pub task_id: String,
    pub closed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueueTask {
    pub id: String,
    pub rev: u64,
    pub phase: TaskPhase,
    pub availability: Availability,
    /// `task.block_reason` (data-schema §0).
    pub block_reason: Option<&'static str>,
    /// У задачи уже есть назначение в живом состоянии: тик его не повторяет (D421).
    pub has_live_assignment: bool,
    pub priority: i64,
    pub created_ms: u64,
    pub campaign_id: String,
    pub inputs_current: bool,
    pub depends_on: Vec<Dependency>,
    pub executors: Vec<Candidate>,
}

/// T1284 (3): в перечне причин нет своей для неактуальных входов.
const STALE_INPUTS_REASON: &str = "context_missing";

/// T1284 (4): свои причины тик пересчитывает по фактам и записанному значению не верит; прочие — чужие.
const OWN_REASONS: [&str; 5] = [
    "dependency_open",
    "no_executor",
    "node_unreachable",
    "node_incompatible",
    STALE_INPUTS_REASON,
];

/// `runnable` ⇔ причины нет (ограничение таблицы `task`); причина паузы ⇔ `paused` (D421).
pub fn is_consistent(task: &QueueTask) -> bool {
    let pause_reason = matches!(
        task.block_reason,
        Some("paused_by_owner" | "paused_unverified")
    );
    (task.availability == Availability::Runnable) == task.block_reason.is_none()
        && (task.availability == Availability::Paused) == pause_reason
}

fn foreign_reason(task: &QueueTask) -> Option<&'static str> {
    task.block_reason.filter(|r| !OWN_REASONS.contains(r))
}

fn open_dependency(task: &QueueTask) -> Option<&'static str> {
    task.depends_on
        .iter()
        .any(|d| !d.closed)
        .then_some("dependency_open")
}

/// Где задача очереди стоит по таблице тика. От этого зависит и стаж её кампании (D427): держат его
/// претенденты — `Busy` и `Candidate`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// Строки 1–6: запустить нельзя и при свободной ёмкости.
    Stopped(&'static str),
    /// Строка 7: останавливает только занятый узел.
    Busy(&'static str),
    /// Готова, дальше решают только слоты.
    Candidate,
}

/// Старшинство — строки 1–7 таблицы тика (D406).
pub fn standing(task: &QueueTask, campaign_pause: Option<Pause>) -> Standing {
    match obstacle(task, campaign_pause) {
        Some(reason) => Standing::Stopped(reason),
        None => occupied(&task.executors).map_or(Standing::Candidate, Standing::Busy),
    }
}

/// Строки 1–6: пауза задачи и кампании (как записаны), чужая причина, открытая зависимость, нет исполнителя,
/// неактуальные входы.
fn obstacle(task: &QueueTask, campaign_pause: Option<Pause>) -> Option<&'static str> {
    if task.availability == Availability::Paused {
        return task.block_reason;
    }
    campaign_pause
        .map(Pause::reason)
        .or_else(|| foreign_reason(task))
        .or_else(|| open_dependency(task))
        .or_else(|| unsuitable(&task.executors))
        .or_else(|| (!task.inputs_current).then_some(STALE_INPUTS_REASON))
}
