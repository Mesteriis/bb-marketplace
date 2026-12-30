//! C-DOM-1 Q1–Q8, T668. Последовательный эталон использует только одиночную проверку.
mod support;
use imperium_core::*;
use support::{Rng, edges};

#[test]
fn existing_cycle_and_repeated_edge() {
    let graph = edges(&[("X", "Y"), ("Y", "X")]);
    let repeated = DependencyEdge::new("X", "Y");
    assert_eq!(
        validate_dependency_edge(&graph, &repeated),
        DependencyDecision::Rejected {
            code: RejectionCode::DependencyCycle,
            path: ["Y", "X", "Y"].map(String::from).to_vec()
        }
    );
    assert_eq!(
        validate_dependency_edges(&graph, std::slice::from_ref(&repeated)),
        BatchDecision::Rejected {
            code: RejectionCode::DependencyCycle,
            path: ["Y", "X", "Y"].map(String::from).to_vec(),
            at: Some(BatchAt {
                index: 0,
                edge: repeated.clone()
            })
        }
    );
    for (base, edge, already_exists) in [
        (&graph[..], DependencyEdge::new("Z", "X"), false),
        (&graph[..1], repeated, true),
    ] {
        assert_eq!(
            validate_dependency_edge(base, &edge),
            DependencyDecision::Allowed { already_exists }
        );
        assert_eq!(
            validate_dependency_edges(base, std::slice::from_ref(&edge)),
            BatchDecision::Allowed {
                edges: vec![BatchEdgeOutcome {
                    edge,
                    already_exists,
                    repeats: 0
                }]
            }
        );
    }
}

#[test]
fn last_edge_closes_diamond() {
    let batch = edges(&[("D", "A"), ("A", "C"), ("C", "D"), ("A", "B"), ("B", "D")]);
    assert_eq!(
        validate_dependency_edges(&[], &batch),
        BatchDecision::Rejected {
            code: RejectionCode::DependencyCycle,
            path: ["A", "B", "D", "A"].map(String::from).to_vec(),
            at: Some(BatchAt {
                index: 4,
                edge: DependencyEdge::new("D", "A")
            })
        }
    );
}

fn sample(rng: &mut Rng) -> Vec<DependencyEdge> {
    let names = ["A", "B", "C", "～", "😀"];
    (0..rng.below(10))
        .map(|_| {
            let kind = if rng.below(3) == 0 {
                DependencyKind::DiscoveredFrom
            } else {
                DependencyKind::Blocks
            };
            DependencyEdge::with_kind(names[rng.below(5)], names[rng.below(5)], kind)
        })
        .collect()
}

fn sequential(mut graph: Vec<DependencyEdge>, mut batch: Vec<DependencyEdge>) -> BatchDecision {
    let key = |e: &DependencyEdge| {
        (
            e.task.clone(),
            e.depends_on.clone(),
            e.kind == DependencyKind::DiscoveredFrom,
        )
    };
    batch.sort_by_key(key);
    let mut outcomes = Vec::new();
    let groups = batch.chunk_by(|a, b| a == b).enumerate();
    if graph.iter().any(|e| e.task.is_empty()) {
        return BatchDecision::Rejected {
            code: RejectionCode::InvalidId,
            path: vec![],
            at: None,
        };
    }
    if let Some((index, g)) = groups.clone().find(|(_, g)| g[0].task.is_empty()) {
        return BatchDecision::Rejected {
            code: RejectionCode::InvalidId,
            path: vec![],
            at: Some(BatchAt {
                index,
                edge: g[0].clone(),
            }),
        };
    }
    for (index, group) in groups {
        let edge = group[0].clone();
        match validate_dependency_edge(&graph, &edge) {
            DependencyDecision::Allowed { already_exists } => {
                graph.push(edge.clone());
                outcomes.push(BatchEdgeOutcome {
                    edge,
                    already_exists,
                    repeats: group.len() - 1,
                });
            }
            DependencyDecision::Rejected { code, path } => {
                return BatchDecision::Rejected {
                    code,
                    path,
                    at: Some(BatchAt { index, edge }),
                };
            }
        }
    }
    BatchDecision::Allowed { edges: outcomes }
}

#[test]
fn compare_40000_mixed_pairs() {
    let mut rng = Rng(0x665_0474);
    for i in 0..40_000 {
        let mut graph = sample(&mut rng);
        let mut batch = sample(&mut rng);
        if i % 50 == 0 {
            if i % 100 == 0 { &mut graph } else { &mut batch }.push(DependencyEdge::new("", "A"));
        }
        let expected = sequential(graph.clone(), batch.clone());
        assert_eq!(validate_dependency_edges(&graph, &batch), expected);
        graph.reverse();
        batch.reverse();
        assert_eq!(validate_dependency_edges(&graph, &batch), expected);
    }
}
