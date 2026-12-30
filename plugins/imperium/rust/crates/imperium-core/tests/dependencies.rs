//! Случаи из `rules.test.ts` («зависимости» и «длинные цепочки и свойства»), перенесённые литералами.
mod support;

use imperium_core::{DependencyDecision, DependencyEdge, RejectionCode, validate_dependency_edge};
use support::edges;

fn ok() -> DependencyDecision {
    DependencyDecision::Allowed {
        already_exists: false,
    }
}

fn rejected(path: &[&str]) -> DependencyDecision {
    DependencyDecision::Rejected {
        code: RejectionCode::DependencyCycle,
        path: path.iter().map(|s| s.to_string()).collect(),
    }
}

fn check(existing: &[(&str, &str)], task: &str, depends_on: &str) -> DependencyDecision {
    validate_dependency_edge(&edges(existing), &DependencyEdge::new(task, depends_on))
}

const AB_BC: [(&str, &str); 2] = [("A", "B"), ("B", "C")];

#[test]
fn цикл_a_b_c_a_отклонён_с_путём() {
    assert_eq!(check(&AB_BC, "C", "A"), rejected(&["A", "B", "C", "A"]));
}

#[test]
fn ребро_a_a_цикл() {
    assert_eq!(check(&[], "A", "A"), rejected(&["A", "A"]));
}

#[test]
fn ацикличное_ребро_принято() {
    assert_eq!(check(&AB_BC, "A", "C"), ok());
    assert_eq!(check(&AB_BC, "D", "A"), ok());
}

#[test]
fn граф_с_уже_существующим_циклом_завершается() {
    assert_eq!(check(&[("A", "B"), ("B", "A")], "C", "A"), ok());
}

const DIAMOND: [(&str, &str); 4] = [("A", "B"), ("A", "C"), ("B", "D"), ("C", "D")];

#[test]
fn ромб_не_ложный_цикл() {
    assert_eq!(check(&DIAMOND, "E", "A"), ok());
}

#[test]
fn замыкание_ромба_даёт_точный_путь_a_b_d_a() {
    assert_eq!(check(&DIAMOND, "D", "A"), rejected(&["A", "B", "D", "A"]));
}

#[test]
fn порядок_входа_не_влияет_на_путь_ромба() {
    // Q4: рёбра сортируются по (task, dependsOn); литерал из карточки: A→C, C→D, B→D, A→B.
    let swapped = [("A", "C"), ("C", "D"), ("B", "D"), ("A", "B")];
    assert_eq!(check(&swapped, "D", "A"), rejected(&["A", "B", "D", "A"]));
}

#[test]
fn достижимый_посторонний_цикл_не_мешает_и_не_зависает() {
    // X↔Y — цикл вне пути; от A до цикла X↔Y ребро A→X, замыкания на A нет.
    let g = [("A", "X"), ("X", "Y"), ("Y", "X"), ("B", "A")];
    assert_eq!(check(&g, "C", "A"), ok());
    // Но замыкание через посторонний цикл находится: A→X→Y, новое Y→A.
    assert_eq!(check(&g, "Y", "A"), rejected(&["A", "X", "Y", "A"]));
}

#[test]
fn направление_task_depends_on_а_не_обратное() {
    // A→B существует (A зависит от B); новое B→A — цикл, новое A→B повтором — не цикл.
    assert_eq!(check(&[("A", "B")], "B", "A"), rejected(&["A", "B", "A"]));
    assert_eq!(
        check(&[("A", "B")], "A", "B"),
        DependencyDecision::Allowed {
            already_exists: true
        }
    );
}

#[test]
fn идентификаторы_строки_без_потери_точности() {
    let big = "9007199254740993"; // 2^53 + 1
    let near = "9007199254740992";
    let g = [(big, "x")];
    assert_eq!(check(&g, "x", big), rejected(&[big, "x", big]));
    assert_eq!(check(&g, "x", near), ok());
    // регистр и пробелы значимы; идентификаторы не нормализуются
    assert_eq!(check(&[("a", "b")], "b", "A"), ok());
    assert_eq!(check(&[("a", "b")], "b ", "a"), ok());
    assert_eq!(check(&[("é", "b")], "b", "é"), rejected(&["é", "b", "é"]));
}

fn chain(n: usize) -> Vec<DependencyEdge> {
    (0..n)
        .map(|i| DependencyEdge::new(format!("t{i}"), format!("t{}", i + 1)))
        .collect()
}

#[test]
fn цепочка_50000_рёбер_с_замыканием_не_переполняет_стек() {
    let n = 50_000;
    let started = std::time::Instant::now();
    let decision = validate_dependency_edge(&chain(n), &DependencyEdge::new(format!("t{n}"), "t0"));
    eprintln!(
        "замер: цепочка {n} рёбер с замыканием — {:?}",
        started.elapsed()
    );
    match decision {
        DependencyDecision::Rejected { code, path } => {
            assert_eq!(code, RejectionCode::DependencyCycle);
            assert_eq!(path.len(), n + 2);
            assert_eq!(path[0], "t0");
            assert_eq!(path[n + 1], "t0");
            assert_eq!(path[n], format!("t{n}"));
        }
        other => panic!("ожидался цикл, получено {other:?}"),
    }
}

#[test]
fn цепочка_50000_рёбер_без_замыкания_принимается() {
    let started = std::time::Instant::now();
    let decision = validate_dependency_edge(&chain(50_000), &DependencyEdge::new("x", "t0"));
    eprintln!(
        "замер: цепочка 50000 рёбер без замыкания — {:?}",
        started.elapsed()
    );
    assert_eq!(decision, ok());
}

#[test]
fn повторный_вызов_даёт_тот_же_результат_и_путь() {
    let g = edges(&DIAMOND);
    let e = DependencyEdge::new("D", "A");
    let first = validate_dependency_edge(&g, &e);
    for _ in 0..20 {
        assert_eq!(validate_dependency_edge(&g, &e), first);
    }
}

#[test]
fn допустимое_ребро_в_ромбе_e_d() {
    assert_eq!(check(&DIAMOND, "E", "D"), ok());
}

#[test]
fn пятьдесят_тысяч_рёбер_включая_замыкающее_путь_из_50001_узла() {
    // 49 999 существующих рёбер t0→t1→…→t49999 и замыкающее t49999→t0: всего 50 000 рёбер.
    let existing = chain(49_999);
    let decision = validate_dependency_edge(&existing, &DependencyEdge::new("t49999", "t0"));
    match decision {
        DependencyDecision::Rejected { path, .. } => {
            assert_eq!(path.len(), 50_001);
            assert_eq!((path[0].as_str(), path[50_000].as_str()), ("t0", "t0"));
        }
        other => panic!("ожидался цикл, получено {other:?}"),
    }
}
