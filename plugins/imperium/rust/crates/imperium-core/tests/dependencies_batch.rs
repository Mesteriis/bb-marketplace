//! Пакет рёбер (PR-02a): канонизация, последовательная атомарная проверка, already_exists, скорость.
mod support;

use imperium_core::{
    BatchAt, BatchDecision, BatchEdgeOutcome, DependencyDecision, DependencyEdge, DependencyKind,
    MAX_EDGES, RejectionCode, validate_dependency_edge, validate_dependency_edges,
};
use support::{Rng, edges};

fn strs(p: &[&str]) -> Vec<String> {
    p.iter().map(|s| s.to_string()).collect()
}

fn out(task: &str, dep: &str, already_exists: bool, repeats: usize) -> BatchEdgeOutcome {
    BatchEdgeOutcome {
        edge: DependencyEdge::new(task, dep),
        already_exists,
        repeats,
    }
}

fn rejected_at(
    index: usize,
    task: &str,
    dep: &str,
    code: RejectionCode,
    path: &[&str],
) -> BatchDecision {
    BatchDecision::Rejected {
        code,
        path: strs(path),
        at: Some(BatchAt {
            index,
            edge: DependencyEdge::new(task, dep),
        }),
    }
}

// Литералы карточки PR-02a п. 4

#[test]
fn цепочка_в_пакете_допустима_и_канонизирована() {
    let got = validate_dependency_edges(&[], &edges(&[("B", "C"), ("A", "B")]));
    assert_eq!(
        got,
        BatchDecision::Allowed {
            edges: vec![out("A", "B", false, 0), out("B", "C", false, 0)]
        }
    );
}

#[test]
fn пакет_a_b_и_b_a_в_любом_порядке_отказ_на_b_a_весь_пакет_отвергнут() {
    for batch in [[("A", "B"), ("B", "A")], [("B", "A"), ("A", "B")]] {
        assert_eq!(
            validate_dependency_edges(&[], &edges(&batch)),
            rejected_at(
                1,
                "B",
                "A",
                RejectionCode::DependencyCycle,
                &["A", "B", "A"]
            )
        );
    }
}

#[test]
fn дубль_в_пакете_один_элемент_без_ошибки() {
    let got = validate_dependency_edges(&[], &edges(&[("A", "B"), ("A", "B")]));
    assert_eq!(
        got,
        BatchDecision::Allowed {
            edges: vec![out("A", "B", false, 1)]
        }
    );
}

#[test]
fn пакет_замыкает_цикл_с_рёбрами_графа() {
    let got = validate_dependency_edges(&edges(&[("X", "Y")]), &edges(&[("Z", "X"), ("Y", "Z")]));
    assert_eq!(
        got,
        rejected_at(
            1,
            "Z",
            "X",
            RejectionCode::DependencyCycle,
            &["X", "Y", "Z", "X"]
        )
    );
}

// R2: already_exists (K7)

#[test]
fn k7_повтор_существующего_ребра_ok_already_exists_для_этого_ребра() {
    let got = validate_dependency_edges(&edges(&[("A", "B")]), &edges(&[("A", "B"), ("B", "C")]));
    assert_eq!(
        got,
        BatchDecision::Allowed {
            edges: vec![out("A", "B", true, 0), out("B", "C", false, 0)]
        }
    );
}

#[test]
fn повтор_и_внутри_пакета_и_с_графом_сообщает_оба_признака() {
    let got = validate_dependency_edges(&edges(&[("A", "B")]), &edges(&[("A", "B"), ("A", "B")]));
    assert_eq!(
        got,
        BatchDecision::Allowed {
            edges: vec![out("A", "B", true, 1)]
        }
    );
}

#[test]
fn kind_в_пакете_discovered_from_не_блокирует_и_разные_kind_не_схлопываются() {
    let batch = vec![
        DependencyEdge::with_kind("B", "A", DependencyKind::DiscoveredFrom),
        DependencyEdge::new("A", "B"),
        DependencyEdge::with_kind("A", "B", DependencyKind::DiscoveredFrom),
    ];
    match validate_dependency_edges(&[], &batch) {
        BatchDecision::Allowed { edges } => {
            assert_eq!(edges.len(), 3);
            assert_eq!(edges[0].edge, DependencyEdge::new("A", "B"));
        }
        other => panic!("{other:?}"),
    }
}

// Отказы, не связанные с циклом

#[test]
fn invalid_id_в_пакете_указывает_позицию_а_в_графе_без_позиции() {
    let got = validate_dependency_edges(&[], &edges(&[("A", "B"), ("", "C")]));
    assert_eq!(
        got,
        BatchDecision::Rejected {
            code: RejectionCode::InvalidId,
            path: vec![],
            at: Some(BatchAt {
                index: 0,
                edge: DependencyEdge::new("", "C")
            })
        }
    );
    let got = validate_dependency_edges(&edges(&[("", "C")]), &edges(&[("A", "B")]));
    assert_eq!(
        got,
        BatchDecision::Rejected {
            code: RejectionCode::InvalidId,
            path: vec![],
            at: None
        }
    );
}

// Эквивалентность последовательной семантике и независимость от порядка

fn oracle(existing: &[DependencyEdge], batch: &[DependencyEdge]) -> (bool, Vec<DependencyEdge>) {
    // Независимый эталон: канонизация и последовательная проверка одиночной функцией.
    let mut canon = batch.to_vec();
    canon.sort_by(|a, b| {
        (a.task.as_bytes(), a.depends_on.as_bytes())
            .cmp(&(b.task.as_bytes(), b.depends_on.as_bytes()))
    });
    canon.dedup();
    let mut graph = existing.to_vec();
    for e in &canon {
        if matches!(
            validate_dependency_edge(&graph, e),
            DependencyDecision::Rejected { .. }
        ) {
            return (false, canon);
        }
        graph.push(e.clone());
    }
    (true, canon)
}

fn random_edges(rng: &mut Rng, max: usize) -> Vec<DependencyEdge> {
    (0..rng.below(max))
        .map(|_| DependencyEdge::new(format!("n{}", rng.below(6)), format!("n{}", rng.below(6))))
        .collect()
}

#[test]
fn пакет_совпадает_с_последовательной_проверкой_и_не_зависит_от_порядка() {
    let mut rng = Rng(0xB47C_4000_0001);
    for _ in 0..5_000 {
        let existing = random_edges(&mut rng, 8);
        let batch = random_edges(&mut rng, 6);
        let got = validate_dependency_edges(&existing, &batch);
        let (ok, canon) = oracle(&existing, &batch);
        match &got {
            BatchDecision::Allowed { edges } => {
                assert!(ok, "{existing:?} + {batch:?}");
                assert_eq!(
                    edges.iter().map(|o| o.edge.clone()).collect::<Vec<_>>(),
                    canon
                );
            }
            BatchDecision::Rejected { at, .. } => {
                assert!(!ok, "{existing:?} + {batch:?}");
                if let Some(at) = at {
                    assert_eq!(canon[at.index], at.edge);
                }
            }
        }
        let mut shuffled = batch.clone();
        for i in (1..shuffled.len()).rev() {
            shuffled.swap(i, rng.below(i + 1));
        }
        assert_eq!(validate_dependency_edges(&existing, &shuffled), got);
    }
}

// R1: скорость. Потолки заведомо щедрые (квадратичная версия: 2 000 поверх 50 000 — 13 с, 4 000 в пустой — 1,2 с,
// 50 000 в пустой — часы), устойчивы к нагруженной машине.

fn chain(prefix: &str, n: usize) -> Vec<DependencyEdge> {
    (0..n)
        .map(|i| DependencyEdge::new(format!("{prefix}{i:06}"), format!("{prefix}{:06}", i + 1)))
        .collect()
}

fn timed(label: &str, ceiling_secs: u64, run: impl FnOnce() -> BatchDecision) -> BatchDecision {
    let started = std::time::Instant::now();
    let result = run();
    let spent = started.elapsed();
    eprintln!("замер: {label} — {spent:?}");
    assert!(
        spent.as_secs() < ceiling_secs,
        "{label}: {spent:?} дольше потолка {ceiling_secs} с"
    );
    result
}

#[test]
fn r1_2000_новых_задач_поверх_цепочки_50000() {
    let existing = chain("t", 50_000);
    let batch: Vec<DependencyEdge> = (0..2_000)
        .map(|i| DependencyEdge::new(format!("n{i:05}"), format!("t{:06}", i * 20)))
        .collect();
    let got = timed(
        "пакет 2000 новых задач поверх 50000",
        5,
        || validate_dependency_edges(&existing, &batch),
    );
    assert!(matches!(got, BatchDecision::Allowed { ref edges } if edges.len() == 2_000));
}

#[test]
fn r1_2000_допустимых_рёбер_между_узлами_цепочки_50000() {
    // «Ярлыки» t_i → t_j (i < j): оба конца в графе, обход от dependsOn идёт по хвосту цепочки.
    let existing = chain("t", 50_000);
    let batch: Vec<DependencyEdge> = (0..2_000)
        .map(|i| DependencyEdge::new(format!("t{:06}", i * 10), format!("t{:06}", i * 10 + 5)))
        .collect();
    let got = timed(
        "пакет 2000 ярлыков поверх 50000",
        10,
        || validate_dependency_edges(&existing, &batch),
    );
    assert!(matches!(got, BatchDecision::Allowed { ref edges } if edges.len() == 2_000));
}

#[test]
fn r1_пакет_50000_в_пустой_граф() {
    let batch = chain("t", 50_000);
    let got = timed("пакет 50000 в пустой граф", 5, || {
        validate_dependency_edges(&[], &batch)
    });
    assert!(matches!(got, BatchDecision::Allowed { ref edges } if edges.len() == 50_000));
}

#[test]
fn r1_пакет_с_замыканием_цепочки_50000_находит_цикл_быстро() {
    let mut batch = chain("t", 50_000);
    batch.push(DependencyEdge::new("t050000", "t000000"));
    let got = timed("пакет 50001 с замыканием", 5, || {
        validate_dependency_edges(&[], &batch)
    });
    match got {
        BatchDecision::Rejected { code, path, at } => {
            assert_eq!(code, RejectionCode::DependencyCycle);
            assert_eq!(path.len(), 50_002);
            assert_eq!(
                at.map(|a| a.edge),
                Some(DependencyEdge::new("t050000", "t000000"))
            );
        }
        other => panic!("{other:?}"),
    }
}

// Q7 (контракт aa76a1f0): предел один раз по итоговому графу всего пакета, до обхода; атомарно, без позиции.

fn chain_n(n: usize) -> Vec<DependencyEdge> {
    (0..n)
        .map(|i| DependencyEdge::new(format!("t{i:06}"), format!("t{:06}", i + 1)))
        .collect()
}

fn limit() -> BatchDecision {
    BatchDecision::Rejected {
        code: RejectionCode::LimitExceeded,
        path: vec![],
        at: None,
    }
}

fn distinct(count: usize) -> Vec<DependencyEdge> {
    (0..count)
        .map(|i| DependencyEdge::new(format!("t{i:06}"), format!("t{:06}", i + 2)))
        .collect()
}

#[test]
fn q7_пакет_199998_рёбер_и_2_различных_ok_а_3_различных_limit_exceeded() {
    // Пакет между существующими узлами цепочки (t_i → t_{i+2}): рёбра различны, узлы не растут.
    let g = chain_n(199_998);
    assert!(
        matches!(validate_dependency_edges(&g, &distinct(2)), BatchDecision::Allowed { ref edges } if edges.len() == 2)
    );
    assert_eq!(validate_dependency_edges(&g, &distinct(3)), limit());
}

#[test]
fn q7_пакет_199999_рёбер_и_два_одинаковых_новых_ok_второе_повтор() {
    let g = chain_n(199_999);
    let dup = vec![DependencyEdge::new("t000000", "t199999"); 2];
    assert_eq!(
        validate_dependency_edges(&g, &dup),
        BatchDecision::Allowed {
            edges: vec![out("t000000", "t199999", false, 1)]
        }
    );
}

#[test]
fn q7_пакет_200001_одинаковых_рёбер_в_пустом_графе_ok_один_элемент_200000_повторов() {
    let dup = vec![DependencyEdge::new("A", "B"); MAX_EDGES + 1];
    assert_eq!(
        validate_dependency_edges(&[], &dup),
        BatchDecision::Allowed {
            edges: vec![out("A", "B", false, MAX_EDGES)]
        }
    );
}

#[test]
fn q7_пакет_граф_на_пределе_плюс_имеющееся_ребро_already_exists_плюс_новое_limit_exceeded() {
    let g = chain_n(MAX_EDGES);
    assert_eq!(
        validate_dependency_edges(&g, &chain_n(1)),
        BatchDecision::Allowed {
            edges: vec![out("t000000", "t000001", true, 0)]
        }
    );
    assert_eq!(validate_dependency_edges(&g, &distinct(1)), limit());
}

#[test]
fn q7_пакет_узлы_два_новых_узла_сверх_предела_limit_exceeded() {
    assert_eq!(
        validate_dependency_edges(&chain_n(199_999), &edges(&[("n1", "n2")])),
        limit()
    );
    assert!(matches!(
        validate_dependency_edges(&chain_n(199_999), &edges(&[("n1", "t000000")])),
        BatchDecision::Allowed { .. }
    ));
}

#[test]
fn q7_пакет_invalid_id_раньше_limit_exceeded_и_с_позицией() {
    let mut batch = distinct(5);
    batch.push(DependencyEdge::new("", "x"));
    match validate_dependency_edges(&chain_n(MAX_EDGES), &batch) {
        BatchDecision::Rejected {
            code: RejectionCode::InvalidId,
            at: Some(at),
            ..
        } => assert_eq!(at.edge.task, ""),
        other => panic!("{other:?}"),
    }
}

#[test]
fn q7_пакет_из_одного_ребра_даёт_тот_же_ответ_что_одиночная_проверка() {
    let cases: Vec<(Vec<DependencyEdge>, DependencyEdge)> = vec![
        (chain_n(199_999), DependencyEdge::new("t000000", "t199999")),
        (
            chain_n(MAX_EDGES),
            DependencyEdge::new("t000000", "t200000"),
        ),
        (
            chain_n(MAX_EDGES),
            DependencyEdge::new("t000000", "t000001"),
        ),
        (chain_n(MAX_EDGES), DependencyEdge::new("new", "t000000")),
        (chain_n(199_999), DependencyEdge::new("new", "t000000")),
        (chain_n(199_999), DependencyEdge::new("n1", "n2")),
        (chain_n(3), DependencyEdge::new("t000003", "t000000")),
        (chain_n(3), DependencyEdge::new("", "t000000")),
    ];
    for (existing, edge) in cases {
        let single = validate_dependency_edge(&existing, &edge);
        let batch = match validate_dependency_edges(&existing, std::slice::from_ref(&edge)) {
            BatchDecision::Allowed { edges } => DependencyDecision::Allowed {
                already_exists: edges[0].already_exists,
            },
            BatchDecision::Rejected { code, path, .. } => {
                DependencyDecision::Rejected { code, path }
            }
        };
        assert_eq!(batch, single, "{edge:?}");
    }
}

// QA-001 (T436): размеры отчёта QA — 1 000 и 5 000 рёбер поверх графа из 100 000 рёбер.
// Квадратичная версия: 16 с и 77 с; потолки щедрые, устойчивы к нагруженной машине.

fn new_tasks(count: usize) -> Vec<DependencyEdge> {
    (0..count)
        .map(|i| DependencyEdge::new(format!("n{i:05}"), format!("t{:06}", i * 20)))
        .collect()
}

fn shortcuts(count: usize) -> Vec<DependencyEdge> {
    (0..count)
        .map(|i| DependencyEdge::new(format!("t{:06}", i * 10), format!("t{:06}", i * 10 + 5)))
        .collect()
}

#[test]
fn qa001_1000_и_5000_рёбер_поверх_графа_из_100000_рёбер() {
    let existing = chain("t", 100_000);
    for (label, batch) in [
        ("1000 новых задач", new_tasks(1_000)),
        ("5000 новых задач", new_tasks(5_000)),
        ("1000 ярлыков", shortcuts(1_000)),
        ("5000 ярлыков", shortcuts(5_000)),
    ] {
        let size = batch.len();
        let got = timed(
            &format!("пакет {label} поверх 100000"),
            20,
            || validate_dependency_edges(&existing, &batch),
        );
        assert!(
            matches!(got, BatchDecision::Allowed { ref edges } if edges.len() == size),
            "{label}"
        );
    }
}
