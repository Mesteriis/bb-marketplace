//! Состояния назначения `assignment.state` (data-schema §0a.4). Переходы — в `exec::transition`.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssignmentState {
    Offered,
    Accepted,
    Active,
    Completed,
    Withdrawn,
    Superseded,
}

impl AssignmentState {
    pub const ALL: [AssignmentState; 6] = [
        AssignmentState::Offered,
        AssignmentState::Accepted,
        AssignmentState::Active,
        AssignmentState::Completed,
        AssignmentState::Withdrawn,
        AssignmentState::Superseded,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            AssignmentState::Offered => "offered",
            AssignmentState::Accepted => "accepted",
            AssignmentState::Active => "active",
            AssignmentState::Completed => "completed",
            AssignmentState::Withdrawn => "withdrawn",
            AssignmentState::Superseded => "superseded",
        }
    }

    pub fn parse(name: &str) -> Option<AssignmentState> {
        AssignmentState::ALL
            .into_iter()
            .find(|s| s.as_str() == name)
    }
}

/// Допустимые переходы `assignment.state` — из data-schema §0a.4.
pub const TRANSITIONS: &[(&str, &[&str])] = &[
    ("offered", &["accepted", "withdrawn", "superseded"]),
    ("accepted", &["active", "withdrawn", "superseded"]),
    ("active", &["completed", "withdrawn", "superseded"]),
    ("completed", &[]),
    ("withdrawn", &[]),
    ("superseded", &[]),
];
