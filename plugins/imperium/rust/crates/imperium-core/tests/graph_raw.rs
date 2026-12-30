//! C-DOM-1 Q6–Q8, T474-02 и T474-05.
use imperium_core::domain::dependencies::*;

#[test]
fn raw_cycle_at_zero() {
    assert_eq!(
        validate_dependency_edges_raw(
            &[],
            &[("X", "Y", "blocks"), ("Y", "X", "blocks")],
            &[("X", "Y", "blocks")]
        ),
        BatchDecision::Rejected {
            code: RejectionCode::DependencyCycle,
            path: vec!["Y".into(), "X".into(), "Y".into()],
            at: Some(BatchAt {
                index: 0,
                edge: DependencyEdge::with_kind("X", "Y", DependencyKind::Blocks)
            })
        }
    );
}

#[test]
fn raw_cycle_at_one() {
    assert_eq!(
        validate_dependency_edges_raw(&[], &[], &[("B", "A", "blocks"), ("A", "B", "blocks")]),
        BatchDecision::Rejected {
            code: RejectionCode::DependencyCycle,
            path: vec!["A".into(), "B".into(), "A".into()],
            at: Some(BatchAt {
                index: 1,
                edge: DependencyEdge::with_kind("B", "A", DependencyKind::Blocks)
            })
        }
    );
}

#[test]
fn ids_before_kinds_across_both_inputs() {
    let bad_kind = [("A", "B", "x")];
    let bad_id = [("C", "", "blocks")];
    for result in [
        validate_dependency_edges_raw(&[], &bad_kind, &bad_id),
        validate_dependency_edges_raw(&[], &bad_id, &bad_kind),
        validate_dependency_edges_raw(&[], &[], &[("A", "B", "x"), ("", "C", "blocks")]),
        validate_dependency_edges_raw(
            &[],
            &[],
            &[("A", "B", "x"), ("C", &"я".repeat(129), "blocks")],
        ),
    ] {
        assert!(matches!(
            result,
            BatchDecision::Rejected {
                code: RejectionCode::InvalidId,
                ..
            }
        ));
    }
    for result in [
        validate_dependency_edges_raw(&[], &[], &bad_kind),
        validate_dependency_edges_raw(&[], &bad_kind, &[]),
    ] {
        assert_eq!(
            result,
            BatchDecision::Rejected {
                code: RejectionCode::UnsupportedValue,
                path: vec![],
                at: None
            }
        );
    }
}

#[test]
fn typed_and_raw_share_outcomes() {
    let blocks = DependencyEdge::new("A", "B");
    let source = DependencyEdge::with_kind("A", "B", DependencyKind::DiscoveredFrom);
    let expected = BatchDecision::Allowed {
        edges: vec![
            BatchEdgeOutcome {
                edge: blocks.clone(),
                already_exists: false,
                repeats: 1,
            },
            BatchEdgeOutcome {
                edge: source.clone(),
                already_exists: true,
                repeats: 0,
            },
        ],
    };
    let raw = ("A", "B", "blocks");
    let origin = ("A", "B", "discovered_from");
    assert_eq!(
        validate_dependency_edges_raw(&[], &[origin], &[raw, origin, raw]),
        expected
    );
    assert_eq!(
        validate_dependency_edges(
            std::slice::from_ref(&source),
            &[blocks.clone(), source.clone(), blocks]
        ),
        expected
    );
}

#[test]
fn repeats_are_excess_occurrences() {
    for (count, repeats) in [(2, 1), (200_001, 200_000)] {
        assert_eq!(
            validate_dependency_edges_raw(&[], &[], &vec![("A", "B", "blocks"); count]),
            BatchDecision::Allowed {
                edges: vec![BatchEdgeOutcome {
                    edge: DependencyEdge::new("A", "B"),
                    already_exists: false,
                    repeats
                }]
            }
        );
    }
}

#[test]
fn unused_node_before_kind() {
    assert_eq!(
        validate_dependency_edges_raw(&[String::new()], &[], &[("A", "B", "x")]),
        BatchDecision::Rejected {
            code: RejectionCode::InvalidId,
            path: vec![],
            at: None
        }
    );
}

#[test]
fn kind_before_limit_before_cycle() {
    let ids: Vec<_> = (0..=200_001).map(|i| i.to_string()).collect();
    let graph: Vec<_> = ids
        .windows(2)
        .map(|p| (p[0].as_str(), p[1].as_str(), "blocks"))
        .collect();
    for (kind, code) in [
        ("x", RejectionCode::UnsupportedValue),
        ("blocks", RejectionCode::LimitExceeded),
    ] {
        assert_eq!(
            validate_dependency_edges_raw(&[], &graph, &[("0", "0", kind)]),
            BatchDecision::Rejected {
                code,
                path: vec![],
                at: None
            }
        );
    }
}
