//! Индексная форма входа (op `validate_dependency_edge`: таблица узлов + рёбра индексами) и пакет рёбер.
mod support;

use imperium_core::{
    DependencyDecision, DependencyEdge, DependencyKind, IndexError, IndexedEdge, RejectionCode,
    validate_dependency_edge, validate_dependency_edge_indexed,
};
use support::Rng;

fn nodes(names: &[&str]) -> Vec<String> {
    names.iter().map(|s| s.to_string()).collect()
}

fn ix(pairs: &[(usize, usize)]) -> Vec<IndexedEdge> {
    pairs.iter().map(|&(t, d)| IndexedEdge::new(t, d)).collect()
}

fn cycle(path: &[&str]) -> DependencyDecision {
    DependencyDecision::Rejected {
        code: RejectionCode::DependencyCycle,
        path: path.iter().map(|s| s.to_string()).collect(),
    }
}

#[test]
fn индексная_форма_даёт_путь_a_b_d_a_для_ромба() {
    let n = nodes(&["A", "B", "C", "D"]);
    let e = ix(&[(0, 1), (0, 2), (1, 3), (2, 3)]);
    assert_eq!(
        validate_dependency_edge_indexed(&n, &e, IndexedEdge::new(3, 0)),
        Ok(cycle(&["A", "B", "D", "A"]))
    );
    assert_eq!(
        validate_dependency_edge_indexed(&n, &e, IndexedEdge::new(3, 3)),
        Ok(cycle(&["D", "D"]))
    );
}

#[test]
fn порядок_таблицы_узлов_и_рёбер_не_влияет_на_путь() {
    // Та же таблица в обратном порядке: путь определяется байтовой сортировкой имён, не индексами.
    let n = nodes(&["D", "C", "B", "A"]);
    let e = ix(&[(3, 1), (3, 2), (2, 0), (1, 0)]);
    assert_eq!(
        validate_dependency_edge_indexed(&n, &e, IndexedEdge::new(0, 3)),
        Ok(cycle(&["A", "B", "D", "A"]))
    );
}

#[test]
fn два_индекса_с_одной_строкой_это_один_узел() {
    let n = nodes(&["A", "B", "A"]);
    // A(0)→B и новое B→A(2): узел A один, цикл есть.
    assert_eq!(
        validate_dependency_edge_indexed(&n, &ix(&[(0, 1)]), IndexedEdge::new(1, 2)),
        Ok(cycle(&["A", "B", "A"]))
    );
}

#[test]
fn индекс_вне_таблицы_узлов_отказ_а_не_паника() {
    let n = nodes(&["A", "B"]);
    assert_eq!(
        validate_dependency_edge_indexed(&n, &ix(&[(0, 2)]), IndexedEdge::new(0, 1)),
        Err(IndexError::OutOfRange { index: 2 })
    );
    assert_eq!(
        validate_dependency_edge_indexed(&n, &[], IndexedEdge::new(5, 0)),
        Err(IndexError::OutOfRange { index: 5 })
    );
    assert_eq!(
        validate_dependency_edge_indexed(&n, &[], IndexedEdge::new(0, usize::MAX)),
        Err(IndexError::OutOfRange { index: usize::MAX })
    );
}

#[test]
fn kind_в_индексной_форме_discovered_from_не_блокирует() {
    let n = nodes(&["A", "B"]);
    let e = vec![IndexedEdge::with_kind(0, 1, DependencyKind::DiscoveredFrom)];
    assert_eq!(
        validate_dependency_edge_indexed(&n, &e, IndexedEdge::new(1, 0)),
        Ok(DependencyDecision::Allowed {
            already_exists: false
        })
    );
}

#[test]
fn индексная_и_строковая_формы_совпадают_на_случайных_графах() {
    let names = ["n0", "n1", "n2", "n3", "n4", "n5"];
    let table = nodes(&names);
    let mut rng = Rng(7);
    for _ in 0..5_000 {
        let idx: Vec<(usize, usize)> = (0..rng.below(14))
            .map(|_| (rng.below(6), rng.below(6)))
            .collect();
        let strs: Vec<DependencyEdge> = idx
            .iter()
            .map(|&(a, b)| DependencyEdge::new(names[a], names[b]))
            .collect();
        let new = (rng.below(6), rng.below(6));
        assert_eq!(
            validate_dependency_edge_indexed(&table, &ix(&idx), IndexedEdge::new(new.0, new.1))
                .unwrap(),
            validate_dependency_edge(&strs, &DependencyEdge::new(names[new.0], names[new.1]))
        );
    }
}

#[test]
fn q7_каждый_id_таблицы_проверяется_даже_если_ни_одно_ребро_его_не_использует() {
    let n = nodes(&["A", "", "B"]);
    let rejected = Ok(DependencyDecision::Rejected {
        code: RejectionCode::InvalidId,
        path: vec![],
    });
    assert_eq!(
        validate_dependency_edge_indexed(&n, &ix(&[(0, 2)]), IndexedEdge::new(2, 0)),
        rejected
    );
    let long = vec!["a".to_string(), "b".repeat(257)];
    assert_eq!(
        validate_dependency_edge_indexed(&long, &[], IndexedEdge::new(0, 0)),
        rejected
    );
}

#[test]
fn q7_неиспользуемые_записи_таблицы_в_счёт_узлов_не_входят() {
    let mut n: Vec<String> = (0..250_000).map(|i| format!("u{i}")).collect();
    n.push("A".into());
    n.push("B".into());
    let (a, b) = (250_000, 250_001);
    assert_eq!(
        validate_dependency_edge_indexed(&n, &[], IndexedEdge::new(a, b)),
        Ok(DependencyDecision::Allowed {
            already_exists: false
        })
    );
}
