//! Контракт решений оркестрации в ядре (PR-05a): автоматы `task`/`attempt`/`assignment`/`handoff` и `decide`.
//! Переходы — строго по таблицам data-schema §0a; предусловия §0a.7 проверяют модули-владельцы, не домен.

pub mod assignment_machine;
pub mod attempt_machine;
pub mod decision;
pub mod handoff_machine;
pub mod limits;
pub mod queue;
pub mod ready;
pub mod select_executor;
pub mod task_machine;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Machine {
    Task,
    Attempt,
    Assignment,
    Handoff,
}

impl Machine {
    pub fn parse(name: &str) -> Option<Machine> {
        match name {
            "task" => Some(Machine::Task),
            "attempt" => Some(Machine::Attempt),
            "assignment" => Some(Machine::Assignment),
            "handoff" => Some(Machine::Handoff),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransitionError {
    /// Пара (состояние, событие) не разрешена таблицей §0a: состояние не меняется.
    InvalidTransition,
    /// Неизвестное состояние или событие для данной машины.
    UnsupportedValue,
}

type Table = &'static [(&'static str, &'static [&'static str])];

fn table(machine: Machine) -> Table {
    match machine {
        Machine::Task => task_machine::TRANSITIONS,
        Machine::Attempt => attempt_machine::TRANSITIONS,
        Machine::Assignment => assignment_machine::TRANSITIONS,
        Machine::Handoff => handoff_machine::TRANSITIONS,
    }
}

/// Переход `state → event` (событие — целевое состояние). Состояния машины — ключи её таблицы §0a,
/// поэтому неизвестное имя даёт `UnsupportedValue`, а известная, но запрещённая пара — `InvalidTransition`.
/// Возвращает целевое состояние; при ошибке состояние не меняется (его решает вызывающий).
pub fn transition(
    machine: Machine,
    state: &str,
    event: &str,
) -> Result<&'static str, TransitionError> {
    let table = table(machine);
    let known = |name: &str| table.iter().find(|(s, _)| *s == name).map(|(s, _)| *s);
    let from = known(state).ok_or(TransitionError::UnsupportedValue)?;
    let to = known(event).ok_or(TransitionError::UnsupportedValue)?;
    let allowed = table
        .iter()
        .find(|(s, _)| *s == from)
        .is_some_and(|(_, targets)| targets.contains(&to));
    if allowed {
        Ok(to)
    } else {
        Err(TransitionError::InvalidTransition)
    }
}
