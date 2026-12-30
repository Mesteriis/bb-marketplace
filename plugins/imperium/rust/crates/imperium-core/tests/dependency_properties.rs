//! Свойства: независимость решения от порядка рёбер, стабильность пути, повторяемость.
mod support;

use imperium_core::{DependencyDecision, DependencyEdge, validate_dependency_edge};
use support::{Rng, assert_valid_cycle_path};

fn random_graph(rng: &mut Rng) -> Vec<DependencyEdge> {
    let count = rng.below(14);
    (0..count)
        .map(|_| DependencyEdge::new(format!("n{}", rng.below(6)), format!("n{}", rng.below(6))))
        .collect()
}

fn shuffle<T>(v: &mut [T], rng: &mut Rng) {
    for i in (1..v.len()).rev() {
        v.swap(i, rng.below(i + 1));
    }
}

fn is_rejected(d: &DependencyDecision) -> bool {
    matches!(d, DependencyDecision::Rejected { .. })
}

#[test]
fn решение_не_зависит_от_порядка_рёбер_а_путь_остаётся_корректным() {
    let mut rng = Rng(0xDEAD_BEEF_CAFE_F00D);
    for _ in 0..5_000 {
        let g = random_graph(&mut rng);
        let edge = DependencyEdge::new(format!("n{}", rng.below(6)), format!("n{}", rng.below(6)));
        let base = validate_dependency_edge(&g, &edge);
        for _ in 0..4 {
            let mut p = g.clone();
            shuffle(&mut p, &mut rng);
            let d = validate_dependency_edge(&p, &edge);
            assert_eq!(
                is_rejected(&d),
                is_rejected(&base),
                "{g:?} vs {p:?} + {edge:?}"
            );
            if let DependencyDecision::Rejected { path, .. } = &d {
                assert_valid_cycle_path(&p, &edge, path);
            }
        }
    }
}

#[test]
fn любая_перестановка_и_дубликаты_дают_тот_же_результат_и_путь() {
    // Q4: рёбра сортируются по (task, dependsOn), дубликаты схлопываются.
    let mut rng = Rng(0x0123_4567_89AB_CDEF);
    for _ in 0..5_000 {
        let g = random_graph(&mut rng);
        let edge = DependencyEdge::new(format!("n{}", rng.below(6)), format!("n{}", rng.below(6)));
        let base = validate_dependency_edge(&g, &edge);
        let mut p = g.clone();
        p.extend(g.iter().take(3).cloned());
        shuffle(&mut p, &mut rng);
        assert_eq!(
            validate_dependency_edge(&p, &edge),
            base,
            "{g:?} → {p:?} + {edge:?}"
        );
    }
}

#[test]
fn повторный_вызов_даёт_тот_же_результат() {
    let mut rng = Rng(42);
    for _ in 0..2_000 {
        let g = random_graph(&mut rng);
        let edge = DependencyEdge::new(format!("n{}", rng.below(6)), format!("n{}", rng.below(6)));
        let first = validate_dependency_edge(&g, &edge);
        assert_eq!(validate_dependency_edge(&g, &edge), first);
    }
}

#[test]
fn вход_не_изменяется_и_дубликаты_рёбер_безвредны() {
    let g = vec![
        DependencyEdge::new("A", "B"),
        DependencyEdge::new("A", "B"),
        DependencyEdge::new("B", "C"),
    ];
    let before = g.clone();
    let edge = DependencyEdge::new("C", "A");
    let d = validate_dependency_edge(&g, &edge);
    assert_eq!(g, before);
    assert!(is_rejected(&d));
    assert_valid_cycle_path(
        &g,
        &edge,
        match &d {
            DependencyDecision::Rejected { path, .. } => path,
            _ => unreachable!(),
        },
    );
}
