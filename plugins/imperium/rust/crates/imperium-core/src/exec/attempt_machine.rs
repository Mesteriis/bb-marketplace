//! Состояния попытки `execution_attempt.execution_state` (data-schema §0). Переходы — в `exec::transition`.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecutionState {
    None,
    Queued,
    Dispatching,
    Running,
    AwaitingInput,
    StopRequested,
    Stopped,
    Finished,
    FailedAgent,
    FailedInfra,
    Lost,
    Unknown,
    Superseded,
}

impl ExecutionState {
    pub const ALL: [ExecutionState; 13] = [
        ExecutionState::None,
        ExecutionState::Queued,
        ExecutionState::Dispatching,
        ExecutionState::Running,
        ExecutionState::AwaitingInput,
        ExecutionState::StopRequested,
        ExecutionState::Stopped,
        ExecutionState::Finished,
        ExecutionState::FailedAgent,
        ExecutionState::FailedInfra,
        ExecutionState::Lost,
        ExecutionState::Unknown,
        ExecutionState::Superseded,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ExecutionState::None => "none",
            ExecutionState::Queued => "queued",
            ExecutionState::Dispatching => "dispatching",
            ExecutionState::Running => "running",
            ExecutionState::AwaitingInput => "awaiting_input",
            ExecutionState::StopRequested => "stop_requested",
            ExecutionState::Stopped => "stopped",
            ExecutionState::Finished => "finished",
            ExecutionState::FailedAgent => "failed_agent",
            ExecutionState::FailedInfra => "failed_infra",
            ExecutionState::Lost => "lost",
            ExecutionState::Unknown => "unknown",
            ExecutionState::Superseded => "superseded",
        }
    }

    pub fn parse(name: &str) -> Option<ExecutionState> {
        ExecutionState::ALL.into_iter().find(|s| s.as_str() == name)
    }
}

/// Допустимые переходы `execution_state` — построчно из data-schema §0a.2.
pub const TRANSITIONS: &[(&str, &[&str])] = &[
    ("none", &["queued"]),
    ("queued", &["dispatching", "stop_requested", "superseded"]),
    (
        "dispatching",
        &[
            "running",
            "unknown",
            "failed_infra",
            "stop_requested",
            "lost",
            "stopped",
            "superseded",
        ],
    ),
    (
        "running",
        &[
            "awaiting_input",
            "finished",
            "failed_agent",
            "failed_infra",
            "lost",
            "stop_requested",
            "unknown",
            "stopped",
            "superseded",
        ],
    ),
    (
        "awaiting_input",
        &[
            "running",
            "stop_requested",
            "lost",
            "unknown",
            "failed_agent",
            "failed_infra",
            "stopped",
            "superseded",
        ],
    ),
    (
        "stop_requested",
        &[
            "stopped",
            "lost",
            "unknown",
            "finished",
            "failed_agent",
            "failed_infra",
            "superseded",
        ],
    ),
    (
        "lost",
        &[
            "running",
            "awaiting_input",
            "finished",
            "failed_agent",
            "failed_infra",
            "stopped",
            "unknown",
            "superseded",
        ],
    ),
    (
        "unknown",
        &[
            "dispatching",
            "running",
            "awaiting_input",
            "finished",
            "failed_agent",
            "failed_infra",
            "lost",
            "stopped",
            "superseded",
        ],
    ),
    ("stopped", &[]),
    ("finished", &[]),
    ("failed_agent", &[]),
    ("failed_infra", &[]),
    ("superseded", &[]),
];
