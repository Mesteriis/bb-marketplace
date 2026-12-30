use super::{Failure, Value, fail, fail_with, take};
use imperium_core::domain::dependencies::{
    BatchDecision, CycleScan, DependencyEdge, DependencyKind, RejectionCode, find_cycle,
    validate_dependency_edges_raw,
};
use std::collections::BTreeMap;

type Triple<'a> = (&'a str, &'a str, &'a str);

fn invalid() -> Failure {
    fail("invalid_payload")
}

fn node<'a>(nodes: &'a [String], index: &Value) -> Result<&'a str, Failure> {
    let Value::Int(index) = index else {
        return Err(invalid());
    };
    nodes
        .get(usize::try_from(*index).map_err(|_| invalid())?)
        .map(String::as_str)
        .ok_or_else(invalid)
}

fn triples<'a>(nodes: &'a [String], input: Option<&'a Value>) -> Result<Vec<Triple<'a>>, Failure> {
    let Some(Value::Array(values)) = input else {
        return Err(invalid());
    };
    values
        .chunks(3)
        .map(|row| {
            let [task, dependency, kind] = row else {
                return Err(invalid());
            };
            let name = match kind {
                Value::Int(0) => "blocks",
                Value::Int(1) => "discovered_from",
                Value::Str(name) => name,
                Value::Int(_) => "",
                _ => return Err(invalid()),
            };
            Ok((node(nodes, task)?, node(nodes, dependency)?, name))
        })
        .collect()
}

fn strings(path: Vec<String>) -> Value {
    Value::Array(path.into_iter().map(Value::Str).collect())
}

fn rejection(code: RejectionCode) -> Failure {
    if code == RejectionCode::LimitExceeded {
        fail_with(code.as_str(), "direction", Value::Str("input".into()))
    } else {
        fail(code.as_str())
    }
}

fn scan(existing: &[Triple<'_>]) -> Result<Value, Failure> {
    let edges = existing
        .iter()
        .map(|&(task, dependency, kind)| {
            let kind = DependencyKind::parse(kind).map_err(|_| fail("unsupported_value"))?;
            Ok(DependencyEdge::with_kind(task, dependency, kind))
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let path = match find_cycle(&edges) {
        CycleScan::Acyclic => vec![],
        CycleScan::Cycle { path } => path,
        CycleScan::Rejected { code } => return Err(rejection(code)),
    };
    Ok(Value::Object(vec![("path".into(), strings(path))]))
}

pub(super) fn graph(op: &str, payload: &Value, bytes: usize) -> Result<Value, Failure> {
    if op == "validate_dependency_edges" && bytes > 8 * 1024 * 1024 {
        return Err(rejection(RejectionCode::LimitExceeded));
    }
    let Value::Object(fields) = payload else {
        return Err(invalid());
    };
    let scanning = op == "find_cycle";
    if fields.len() != if scanning { 2 } else { 3 } {
        return Err(invalid());
    }
    let Some(Value::Array(names)) = take(fields, "nodes") else {
        return Err(invalid());
    };
    let nodes = names
        .iter()
        .map(|name| match name {
            Value::Str(id) => Ok(id.clone()),
            _ => Err(invalid()),
        })
        .collect::<Result<Vec<_>, _>>()?;
    let existing = triples(&nodes, take(fields, "existing"))?;
    let batch = if scanning {
        vec![]
    } else {
        triples(&nodes, take(fields, "batch"))?
    };
    if op == "validate_dependency_edge" && batch.len() != 1 {
        return Err(invalid());
    }
    let edges = match validate_dependency_edges_raw(&nodes, &existing, &batch) {
        BatchDecision::Rejected { code, path, at } => {
            let mut error = rejection(code);
            if !path.is_empty() {
                error.params.push(("path".into(), strings(path)));
            }
            if let Some(at) = at {
                error
                    .params
                    .push(("index".into(), Value::Int(at.index as i64)));
            }
            return Err(error);
        }
        BatchDecision::Allowed { edges } => edges,
    };
    if scanning {
        return scan(&existing);
    }
    if op == "validate_dependency_edge" {
        return Ok(Value::Object(vec![(
            "already_exists".into(),
            Value::Bool(edges.first().ok_or_else(invalid)?.already_exists),
        )]));
    }
    let positions: BTreeMap<_, _> = batch
        .iter()
        .enumerate()
        .map(|(index, &edge)| (edge, index))
        .collect();
    let mut result = Vec::new();
    for outcome in edges {
        let edge = outcome.edge;
        let kind = match edge.kind {
            DependencyKind::Blocks => "blocks",
            DependencyKind::DiscoveredFrom => "discovered_from",
        };
        let index = positions
            .get(&(edge.task.as_str(), edge.depends_on.as_str(), kind))
            .ok_or_else(invalid)?;
        result.extend([
            Value::Int(*index as i64),
            Value::Bool(outcome.already_exists),
            Value::Int(outcome.repeats as i64),
        ]);
    }
    Ok(Value::Object(vec![("edges".into(), Value::Array(result))]))
}
