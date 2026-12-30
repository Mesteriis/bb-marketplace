//! Независимая сверка с наивной проверкой замыкания: полный перебор до 4 вершин, выборка для 5.
mod support;

use imperium_core::{DependencyDecision, DependencyEdge, validate_dependency_edge};
use support::{Rng, assert_valid_cycle_path, naive_makes_cycle};

fn verify(existing: &[DependencyEdge], edge: &DependencyEdge) {
    let expected = naive_makes_cycle(existing, edge);
    match validate_dependency_edge(existing, edge) {
        DependencyDecision::Allowed { .. } => {
            assert!(!expected, "пропущен цикл: {existing:?} + {edge:?}");
        }
        DependencyDecision::Rejected { path, .. } => {
            assert!(expected, "ложный цикл: {existing:?} + {edge:?}");
            assert_valid_cycle_path(existing, edge, &path);
        }
    }
}

fn name(i: usize) -> String {
    ["v0", "v1", "v2", "v3", "v4"][i].to_string()
}

#[test]
fn все_графы_до_четырёх_вершин_включая_петли() {
    let n = 4;
    let all: Vec<(usize, usize)> = (0..n).flat_map(|a| (0..n).map(move |b| (a, b))).collect();
    assert_eq!(all.len(), 16);
    let mut checked = 0u64;
    for mask in 0u32..(1 << all.len()) {
        let existing: Vec<DependencyEdge> = all
            .iter()
            .enumerate()
            .filter(|(i, _)| mask >> i & 1 == 1)
            .map(|(_, (a, b))| DependencyEdge::new(name(*a), name(*b)))
            .collect();
        for (a, b) in &all {
            verify(&existing, &DependencyEdge::new(name(*a), name(*b)));
            checked += 1;
        }
    }
    assert_eq!(checked, 65_536 * 16);
}

#[test]
fn выборка_графов_на_пяти_вершинах_в_случайном_порядке_рёбер() {
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    let mut checked = 0;
    for _ in 0..20_000 {
        let count = rng.below(12);
        let existing: Vec<DependencyEdge> = (0..count)
            .map(|_| DependencyEdge::new(name(rng.below(5)), name(rng.below(5))))
            .collect();
        for a in 0..5 {
            for b in 0..5 {
                verify(&existing, &DependencyEdge::new(name(a), name(b)));
                checked += 1;
            }
        }
    }
    assert_eq!(checked, 20_000 * 25);
}
