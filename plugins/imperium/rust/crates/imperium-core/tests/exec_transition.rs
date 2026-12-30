//! PR-05a, R5–R9: автоматы состояний. Пары берутся разбором data-schema.md §0a (первичный контракт),
//! не из кода и не из копии в тесте; полный перебор матрицы состояний.
use imperium_core::exec::{Machine, TransitionError, transition};
use std::collections::BTreeSet;

type Pairs = BTreeSet<(String, String)>;

fn document() -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../docs/architecture/data-schema.md");
    std::fs::read_to_string(path).expect("data-schema.md читается")
}

/// Раздел от заголовка `### <number>.` до следующего заголовка.
fn section<'a>(doc: &'a str, number: &str) -> &'a str {
    let start = doc
        .find(&format!("\n### {number}."))
        .unwrap_or_else(|| panic!("раздел {number} в документе"));
    let rest = &doc[start + 1..];
    let end = rest[3..].find("\n##").map_or(rest.len(), |i| i + 3);
    &rest[..end]
}

/// Текст в обратных кавычках; пояснения в круглых скобках отбрасываются.
fn names(cell: &str) -> Vec<String> {
    let mut depth = 0u32;
    let plain: String = cell
        .chars()
        .filter(|c| {
            match c {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    return false;
                }
                _ => {}
            }
            depth == 0
        })
        .collect();
    plain
        .split('`')
        .skip(1)
        .step_by(2)
        .map(str::to_string)
        .collect()
}

/// Строки таблицы раздела: (состояния первой ячейки, цели второй ячейки).
fn table_rows(section: &str) -> Vec<(Vec<String>, Vec<String>)> {
    section
        .lines()
        .filter(|l| l.starts_with("| `"))
        .map(|l| {
            let cells: Vec<&str> = l.split('|').collect();
            (names(cells[1]), names(cells[2]))
        })
        .collect()
}

/// Машинный литерал раздела: `a:[b,c]; d:[]`.
fn literal_rows(section: &str) -> Vec<(Vec<String>, Vec<String>)> {
    let line = section
        .lines()
        .find(|l| l.starts_with("Литерал"))
        .expect("строка «Литерал» в разделе");
    line.split('`')
        .nth(1)
        .expect("литерал в обратных кавычках")
        .split(';')
        .map(|row| {
            let (from, targets) = row.split_once(':').expect("строка литерала «a:[..]»");
            let targets = targets.trim().trim_start_matches('[').trim_end_matches(']');
            (
                vec![from.trim().to_string()],
                targets
                    .split(',')
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .map(str::to_string)
                    .collect(),
            )
        })
        .collect()
}

/// (состояния, допустимые пары) из строк таблицы.
fn matrix(rows: Vec<(Vec<String>, Vec<String>)>) -> (BTreeSet<String>, Pairs) {
    let mut states = BTreeSet::new();
    let mut pairs = Pairs::new();
    for (froms, targets) in rows {
        for from in froms {
            assert!(states.insert(from.clone()), "состояние {from} дважды");
            for to in &targets {
                assert!(
                    pairs.insert((from.clone(), to.clone())),
                    "пара {from}->{to} дважды"
                );
            }
        }
    }
    (states, pairs)
}

/// Словарь §0 для колонки (`task.phase`, `execution_attempt.execution_state`).
fn vocabulary(doc: &str, column: &str) -> BTreeSet<String> {
    let line = doc
        .lines()
        .find(|l| l.starts_with(&format!("| `{column}` |")))
        .expect("строка словаря §0");
    names(line.split('|').nth(2).unwrap()).into_iter().collect()
}

fn full_matrix(machine: Machine, number: &str, column: Option<&str>) {
    let doc = document();
    let text = section(&doc, number);
    let (states, allowed) = matrix(table_rows(text));
    assert_eq!(
        (states.clone(), allowed.clone()),
        matrix(literal_rows(text)),
        "таблица и литерал раздела {number} расходятся"
    );
    if let Some(column) = column {
        assert_eq!(states, vocabulary(&doc, column), "словарь §0 {column}");
    }
    assert!(!allowed.is_empty(), "пары разобраны");
    let mut count = 0;
    for from in &states {
        for to in &states {
            let got = transition(machine, from, to);
            if allowed.contains(&(from.clone(), to.clone())) {
                count += 1;
                assert_eq!(got, Ok(to.as_str()), "допустимый переход {from} -> {to}");
            } else {
                assert_eq!(
                    got,
                    Err(TransitionError::InvalidTransition),
                    "запрещённая пара {from} -> {to}"
                );
            }
        }
    }
    assert_eq!(count, allowed.len(), "все пары раздела {number} проверены");
}

#[test]
fn task_phase_full_matrix_matches_0a1() {
    full_matrix(Machine::Task, "0a.1", Some("task.phase"));
}

#[test]
fn attempt_state_full_matrix_matches_0a2() {
    full_matrix(
        Machine::Attempt,
        "0a.2",
        Some("execution_attempt.execution_state"),
    );
}

#[test]
fn assignment_state_full_matrix_matches_0a4() {
    full_matrix(Machine::Assignment, "0a.4", None);
}

#[test]
fn handoff_state_full_matrix_matches_0a5() {
    full_matrix(Machine::Handoff, "0a.5", None);
}

#[test]
fn literal_negative_examples_from_spec() {
    // §0a.1: review→ready и work→archived запрещены; accepted→work запрещён (негативная проверка карточки)
    assert_eq!(
        transition(Machine::Task, "review", "ready"),
        Err(TransitionError::InvalidTransition)
    );
    assert_eq!(
        transition(Machine::Task, "work", "archived"),
        Err(TransitionError::InvalidTransition)
    );
    assert_eq!(
        transition(Machine::Task, "accepted", "work"),
        Err(TransitionError::InvalidTransition)
    );
    // §0a.2: queued→unknown запрещён (правило момента перехода)
    assert_eq!(
        transition(Machine::Attempt, "queued", "unknown"),
        Err(TransitionError::InvalidTransition)
    );
    // самопереход запрещён
    assert_eq!(
        transition(Machine::Attempt, "running", "running"),
        Err(TransitionError::InvalidTransition)
    );
    // терминальное состояние не покидается
    assert_eq!(
        transition(Machine::Attempt, "finished", "running"),
        Err(TransitionError::InvalidTransition)
    );
}

#[test]
fn unknown_values_are_unsupported_not_invalid() {
    // ADR-0013 §3: неизвестное значение перечисления — unsupported_value, а не паника и не invalid_transition
    assert_eq!(
        transition(Machine::Task, "inbox", "nope"),
        Err(TransitionError::UnsupportedValue)
    );
    assert_eq!(
        transition(Machine::Task, "nope", "inbox"),
        Err(TransitionError::UnsupportedValue)
    );
    assert_eq!(
        transition(Machine::Handoff, "", "accepted"),
        Err(TransitionError::UnsupportedValue)
    );
}

#[test]
fn machine_names_parse_exactly() {
    assert_eq!(Machine::parse("task"), Some(Machine::Task));
    assert_eq!(Machine::parse("attempt"), Some(Machine::Attempt));
    assert_eq!(Machine::parse("assignment"), Some(Machine::Assignment));
    assert_eq!(Machine::parse("handoff"), Some(Machine::Handoff));
    assert_eq!(Machine::parse("Task"), None);
    assert_eq!(Machine::parse("bogus"), None);
}
