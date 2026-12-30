//! Состояния передачи `handoff.state` (data-schema §0a.5). Переходы — в `exec::transition`.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HandoffState {
    AwaitingAcceptance,
    Unavailable,
    Accepted,
    Failed,
}

impl HandoffState {
    pub const ALL: [HandoffState; 4] = [
        HandoffState::AwaitingAcceptance,
        HandoffState::Unavailable,
        HandoffState::Accepted,
        HandoffState::Failed,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            HandoffState::AwaitingAcceptance => "awaiting_acceptance",
            HandoffState::Unavailable => "unavailable",
            HandoffState::Accepted => "accepted",
            HandoffState::Failed => "failed",
        }
    }

    pub fn parse(name: &str) -> Option<HandoffState> {
        HandoffState::ALL.into_iter().find(|s| s.as_str() == name)
    }
}

/// Допустимые переходы `handoff.state` — из data-schema §0a.5.
pub const TRANSITIONS: &[(&str, &[&str])] = &[
    (
        "awaiting_acceptance",
        &["accepted", "unavailable", "failed"],
    ),
    ("unavailable", &["awaiting_acceptance", "failed"]),
    ("accepted", &[]),
    ("failed", &[]),
];
