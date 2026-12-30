use super::{
    BatchDecision, DependencyEdge, DependencyKind, RejectionCode, UnsupportedKind, invalid_id,
    validate_dependency_edges,
};

type RawEdge<'a> = (&'a str, &'a str, &'a str);

fn parse(edges: &[RawEdge<'_>]) -> Result<Vec<DependencyEdge>, UnsupportedKind> {
    edges
        .iter()
        .map(|&(task, depends_on, kind)| {
            Ok(DependencyEdge::with_kind(
                task,
                depends_on,
                DependencyKind::parse(kind)?,
            ))
        })
        .collect()
}

/// Строковые тройки (task, dependsOn, kind). При неизвестном виде типизированное
/// ребро для позиции не представимо. При известных видах позицию определяет ядро.
pub fn validate_dependency_edges_raw(
    nodes: &[String],
    existing: &[RawEdge<'_>],
    batch: &[RawEdge<'_>],
) -> BatchDecision {
    if nodes.iter().any(|id| invalid_id(id)) {
        return BatchDecision::Rejected {
            code: RejectionCode::InvalidId,
            path: vec![],
            at: None,
        };
    }
    let bad_id = existing
        .iter()
        .chain(batch)
        .any(|&(task, depends_on, _)| invalid_id(task) || invalid_id(depends_on));
    let parsed = parse(existing).and_then(|old| parse(batch).map(|new| (old, new)));
    match parsed {
        Ok((old, new)) => validate_dependency_edges(&old, &new),
        Err(_) => BatchDecision::Rejected {
            code: if bad_id {
                RejectionCode::InvalidId
            } else {
                RejectionCode::UnsupportedValue
            },
            path: Vec::new(),
            at: None,
        },
    }
}
