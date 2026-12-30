//! Литералы C-DOM-1 (6992853e), которые не помещаются в JSON-фикстуры: Q3 `find_cycle`, Q5–Q8, пределы.
mod support;

use imperium_core::{
    CycleScan, DependencyDecision, DependencyEdge, DependencyKind, MAX_EDGES, MAX_ID_BYTES,
    MAX_NODES, RejectionCode, find_cycle, validate_dependency_edge,
};
use support::edges;

fn rejected(code: RejectionCode) -> DependencyDecision {
    DependencyDecision::Rejected { code, path: vec![] }
}

fn check(existing: &[DependencyEdge], t: &str, d: &str) -> DependencyDecision {
    validate_dependency_edge(existing, &DependencyEdge::new(t, d))
}

// Q3

#[test]
fn q3_find_cycle_находит_цикл_x_y_x_а_проверка_ребра_его_не_замечает() {
    let g = edges(&[("X", "Y"), ("Y", "X")]);
    assert_eq!(
        check(&g, "C", "A"),
        DependencyDecision::Allowed {
            already_exists: false
        }
    );
    assert_eq!(
        find_cycle(&g),
        CycleScan::Cycle {
            path: ["X", "Y", "X"].map(String::from).to_vec()
        }
    );
}

#[test]
fn q3_find_cycle_acyclic_самоссылка_и_порядок_входа() {
    assert_eq!(
        find_cycle(&edges(&[("A", "B"), ("B", "C"), ("A", "C")])),
        CycleScan::Acyclic
    );
    assert_eq!(find_cycle(&[]), CycleScan::Acyclic);
    assert_eq!(
        find_cycle(&edges(&[("Z", "Z")])),
        CycleScan::Cycle {
            path: vec!["Z".into(), "Z".into()]
        }
    );
    // Цикл B→C→B найден независимо от порядка рёбер на входе; корень обхода — наименьший узел.
    let a = edges(&[("B", "C"), ("C", "B"), ("A", "B")]);
    let b = edges(&[("A", "B"), ("C", "B"), ("B", "C")]);
    assert_eq!(find_cycle(&a), find_cycle(&b));
    assert_eq!(
        find_cycle(&a),
        CycleScan::Cycle {
            path: ["B", "C", "B"].map(String::from).to_vec()
        }
    );
}

#[test]
fn q3_find_cycle_игнорирует_discovered_from_и_отвергает_плохой_вход() {
    let g = vec![
        DependencyEdge::with_kind("A", "B", DependencyKind::Blocks),
        DependencyEdge::with_kind("B", "A", DependencyKind::DiscoveredFrom),
    ];
    assert_eq!(find_cycle(&g), CycleScan::Acyclic);
    assert_eq!(
        find_cycle(&edges(&[("", "B")])),
        CycleScan::Rejected {
            code: RejectionCode::InvalidId
        }
    );
}

#[test]
fn q3_find_cycle_на_длинной_цепочке_с_замыканием_не_переполняет_стек() {
    let mut g: Vec<DependencyEdge> = (0..50_000)
        .map(|i| DependencyEdge::new(format!("t{i:06}"), format!("t{:06}", i + 1)))
        .collect();
    g.push(DependencyEdge::new("t050000", "t000000"));
    match find_cycle(&g) {
        CycleScan::Cycle { path } => {
            assert_eq!(path.len(), 50_002);
            assert_eq!(path.first(), path.last());
        }
        other => panic!("{other:?}"),
    }
}

// Q5

#[test]
fn q5_повтор_пары_ok_already_exists_а_новая_пара_нет() {
    let g = edges(&[("A", "B")]);
    assert_eq!(
        check(&g, "A", "B"),
        DependencyDecision::Allowed {
            already_exists: true
        }
    );
    assert_eq!(
        check(&g, "A", "C"),
        DependencyDecision::Allowed {
            already_exists: false
        }
    );
}

// Q6

#[test]
fn q6_пустой_и_слишком_длинный_идентификатор_invalid_id() {
    let max = "a".repeat(MAX_ID_BYTES);
    let over = "a".repeat(MAX_ID_BYTES + 1);
    assert_eq!(MAX_ID_BYTES, 256);
    assert_eq!(check(&[], "", "B"), rejected(RejectionCode::InvalidId));
    assert_eq!(check(&[], "A", &over), rejected(RejectionCode::InvalidId));
    assert_eq!(check(&[], &over, "B"), rejected(RejectionCode::InvalidId));
    assert_eq!(
        check(&[], &max, "B"),
        DependencyDecision::Allowed {
            already_exists: false
        }
    );
    // Длина считается в байтах UTF-8: 128 × «é» = 256 байт — допустимо, 129 — нет.
    assert_eq!(
        check(&[], &"é".repeat(128), "B"),
        DependencyDecision::Allowed {
            already_exists: false
        }
    );
    assert_eq!(
        check(&[], &"é".repeat(129), "B"),
        rejected(RejectionCode::InvalidId)
    );
    // Недопустимый id у существующего ребра отвергается так же.
    assert_eq!(
        check(&edges(&[("A", &over)]), "C", "D"),
        rejected(RejectionCode::InvalidId)
    );
}

#[test]
fn q6_nfc_и_nfd_разные_узлы_побайтовое_равенство() {
    let (nfc, nfd) = ("\u{e9}", "e\u{301}");
    assert_ne!(nfc.as_bytes(), nfd.as_bytes());
    assert_eq!(
        check(&edges(&[(nfc, "x")]), "x", nfd),
        DependencyDecision::Allowed {
            already_exists: false
        }
    );
}

// Q7 (T436 QA-003, контракт aa76a1f0): пределы относятся к итоговому графу вызова — существующие различные
// рёбра (тройка task, dependsOn, kind) плюс добавляемое; дубликаты счёт не увеличивают; узлы — все различные id.

fn chain(n: usize) -> Vec<DependencyEdge> {
    (0..n)
        .map(|i| DependencyEdge::new(format!("t{i:06}"), format!("t{:06}", i + 1)))
        .collect()
}

fn ok(already_exists: bool) -> DependencyDecision {
    DependencyDecision::Allowed { already_exists }
}

#[test]
fn q7_пределы_констант() {
    assert_eq!((MAX_EDGES, MAX_NODES), (200_000, 200_001));
}

#[test]
fn q7_199999_рёбер_и_новое_между_существующими_узлами_ok() {
    assert_eq!(check(&chain(199_999), "t000000", "t199999"), ok(false));
}

#[test]
fn q7_200000_рёбер_и_новое_различное_ребро_limit_exceeded() {
    let g = dense(MAX_EDGES);
    assert_eq!(
        check(&g, "d699", "x"),
        rejected(RejectionCode::LimitExceeded)
    ); // на новый узел
    // Между существующими узлами: пары d(i)→d(j) за пределами первых 200 000 пар плотного графа нет в графе.
    assert_eq!(
        check(&g, "d699", "d698"),
        rejected(RejectionCode::LimitExceeded)
    );
}

#[test]
fn q7_200000_рёбер_и_уже_имеющееся_ребро_already_exists() {
    assert_eq!(check(&dense(MAX_EDGES), "d000", "d001"), ok(true));
    assert_eq!(check(&chain(MAX_EDGES), "t000000", "t000001"), ok(true));
}

#[test]
fn q7_цепочка_200000_рёбер_и_ребро_между_её_узлами_limit_exceeded() {
    // 200 001 узел, 200 000 рёбер: новое ребро между узлами цепочки — 200 001 различное ребро.
    assert_eq!(
        check(&chain(MAX_EDGES), "t000000", "t200000"),
        rejected(RejectionCode::LimitExceeded)
    );
}

#[test]
fn q7_узлы_цепочка_200000_и_ребро_на_новый_узел_limit_exceeded() {
    assert_eq!(
        check(&chain(MAX_EDGES), "new", "t000000"),
        rejected(RejectionCode::LimitExceeded)
    );
}

#[test]
fn q7_узлы_цепочка_199999_и_ребро_на_новый_узел_ok_а_на_два_новых_limit_exceeded() {
    assert_eq!(check(&chain(199_999), "new", "t000000"), ok(false)); // 200 001 узел, 200 000 рёбер
    assert_eq!(
        check(&chain(199_999), "n1", "n2"),
        rejected(RejectionCode::LimitExceeded)
    ); // 200 002 узла
}

#[test]
fn q7_считаются_рёбра_обоих_kind() {
    let mut g = dense(100_000);
    g.extend(
        dense(100_000).into_iter().map(|e| {
            DependencyEdge::with_kind(e.task, e.depends_on, DependencyKind::DiscoveredFrom)
        }),
    );
    assert_eq!(check(&g, "x", "y"), rejected(RejectionCode::LimitExceeded)); // 200 001 различное ребро
    assert_eq!(check(&g, "d000", "d001"), ok(true)); // blocks-пара есть
}

#[test]
fn q7_дубликаты_во_входе_схлопываются_до_счёта() {
    let mut g = dense(MAX_EDGES);
    for _ in 0..1_000 {
        g.push(g[0].clone());
    }
    assert_eq!(g.len(), MAX_EDGES + 1_000);
    assert_eq!(check(&g, "d000", "d001"), ok(true));
    assert_eq!(
        check(&g, "d699", "x"),
        rejected(RejectionCode::LimitExceeded)
    );
}

#[test]
fn q7_порядок_проверок_invalid_id_раньше_limit_exceeded() {
    assert_eq!(
        check(&chain(MAX_EDGES + 5), "", "x"),
        rejected(RejectionCode::InvalidId)
    );
    assert_eq!(
        check(&chain(MAX_EDGES + 5), "x", "y"),
        rejected(RejectionCode::LimitExceeded)
    );
}

#[test]
fn q7_find_cycle_считает_тот_же_итоговый_граф() {
    assert_eq!(find_cycle(&dense(MAX_EDGES)), CycleScan::Acyclic);
    assert_eq!(
        find_cycle(&dense(MAX_EDGES + 1)),
        CycleScan::Rejected {
            code: RejectionCode::LimitExceeded
        }
    );
    let mut dup = dense(MAX_EDGES);
    dup.push(dup[0].clone());
    assert_eq!(find_cycle(&dup), CycleScan::Acyclic);
}

// Q8

#[test]
fn q8_разбор_kind() {
    assert_eq!(DependencyKind::parse("blocks"), Ok(DependencyKind::Blocks));
    assert_eq!(
        DependencyKind::parse("discovered_from"),
        Ok(DependencyKind::DiscoveredFrom)
    );
    let err = DependencyKind::parse("Blocks").unwrap_err();
    assert_eq!(
        DependencyDecision::from(err),
        rejected(RejectionCode::UnsupportedValue)
    );
    assert!(DependencyKind::parse("").is_err());
}

#[test]
fn q8_код_отказа_имеет_строковое_имя_контракта() {
    assert_eq!(RejectionCode::DependencyCycle.as_str(), "dependency_cycle");
    assert_eq!(RejectionCode::InvalidId.as_str(), "invalid_id");
    assert_eq!(RejectionCode::LimitExceeded.as_str(), "limit_exceeded");
    assert_eq!(
        RejectionCode::UnsupportedValue.as_str(),
        "unsupported_value"
    );
}

// Плотный ациклический граф на ~700 узлах: d(i) → d(j) для i < j.
fn dense(count: usize) -> Vec<DependencyEdge> {
    // Ациклический плотный граф на ~700 узлах: d(i) → d(j) для i < j.
    (0..)
        .flat_map(|i| (i + 1..700).map(move |j| (i, j)))
        .take(count)
        .map(|(i, j)| DependencyEdge::new(format!("d{i:03}"), format!("d{j:03}")))
        .collect()
}

// R4: find_cycle не зависит от порядка входа — два цикла в разных компонентах.

#[test]
fn r4_find_cycle_независим_от_порядка_входа_при_двух_циклах() {
    let base = [("B", "C"), ("C", "B"), ("A", "X"), ("X", "A")];
    let want = CycleScan::Cycle {
        path: ["A", "X", "A"].map(String::from).to_vec(),
    };
    for rotation in 0..base.len() {
        let mut rotated = base.to_vec();
        rotated.rotate_left(rotation);
        assert_eq!(find_cycle(&edges(&rotated)), want);
        rotated.reverse();
        assert_eq!(find_cycle(&edges(&rotated)), want);
    }
}
