//! Фазы задачи `task.phase` (data-schema §0). Допустимые переходы — в `exec::transition`.

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum TaskPhase {
    Inbox,
    Analysis,
    Ready,
    Work,
    Review,
    Accepted,
    Archived,
    Cancelled,
}

impl TaskPhase {
    pub const ALL: [TaskPhase; 8] = [
        TaskPhase::Inbox,
        TaskPhase::Analysis,
        TaskPhase::Ready,
        TaskPhase::Work,
        TaskPhase::Review,
        TaskPhase::Accepted,
        TaskPhase::Archived,
        TaskPhase::Cancelled,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            TaskPhase::Inbox => "inbox",
            TaskPhase::Analysis => "analysis",
            TaskPhase::Ready => "ready",
            TaskPhase::Work => "work",
            TaskPhase::Review => "review",
            TaskPhase::Accepted => "accepted",
            TaskPhase::Archived => "archived",
            TaskPhase::Cancelled => "cancelled",
        }
    }

    pub fn parse(name: &str) -> Option<TaskPhase> {
        TaskPhase::ALL.into_iter().find(|p| p.as_str() == name)
    }
}

/// Значения `task.block_reason` (data-schema §0).
pub const BLOCK_REASONS: [&str; 24] = [
    "dependency_open",
    "decision_pending",
    "context_missing",
    "no_executor",
    "node_unreachable",
    "node_incompatible",
    "node_draining",
    "model_unavailable",
    "skill_missing",
    "mcp_tool_missing",
    "auth_expired",
    "budget_exceeded",
    "paused_by_owner",
    "paused_unverified",
    "unknown_attempt_state",
    "acceptance_pending",
    "controller_unavailable",
    "policy_denied",
    "config_violation",
    "enforcement_unavailable",
    "node_quarantined",
    "approval_required",
    "write_scope_conflict",
    "safe_mode",
];

pub fn parse_block_reason(name: &str) -> Option<&'static str> {
    BLOCK_REASONS.into_iter().find(|r| *r == name)
}

/// `task.availability` (data-schema §0, §0a.3): не автомат, переходы между значениями не ограничены.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Availability {
    Runnable,
    Blocked,
    WaitingDecision,
    NeedsContext,
    Paused,
    Unknown,
}

impl Availability {
    pub const ALL: [Availability; 6] = [
        Availability::Runnable,
        Availability::Blocked,
        Availability::WaitingDecision,
        Availability::NeedsContext,
        Availability::Paused,
        Availability::Unknown,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Availability::Runnable => "runnable",
            Availability::Blocked => "blocked",
            Availability::WaitingDecision => "waiting_decision",
            Availability::NeedsContext => "needs_context",
            Availability::Paused => "paused",
            Availability::Unknown => "unknown",
        }
    }

    pub fn parse(name: &str) -> Option<Availability> {
        Availability::ALL.into_iter().find(|a| a.as_str() == name)
    }
}

/// Допустимые переходы `task.phase` — построчно из data-schema §0a.1. Пары вне таблицы запрещены.
pub const TRANSITIONS: &[(&str, &[&str])] = &[
    ("inbox", &["analysis", "cancelled", "archived"]),
    ("analysis", &["ready", "inbox", "cancelled", "archived"]),
    ("ready", &["work", "analysis", "cancelled", "archived"]),
    ("work", &["review", "ready", "analysis", "cancelled"]),
    ("review", &["accepted", "work", "analysis", "cancelled"]),
    ("accepted", &["archived"]),
    ("archived", &[]),
    ("cancelled", &[]),
];
