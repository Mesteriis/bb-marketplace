//! Контрактные литералы C-DOM-1 (6992853e) в общем файле `rust/fixtures/dependency-cases.json`.
//! Те же входы читает TypeScript-паритет; отличия прежнего кода там перечислены явно (`legacy`).
mod support;

use imperium_core::{
    DependencyDecision, DependencyEdge, DependencyKind, RejectionCode, validate_dependency_edge,
};
use support::json::{Json, parse};

fn edge(j: &Json) -> Result<DependencyEdge, DependencyDecision> {
    let a = j.arr();
    assert!(a.len() == 2 || a.len() == 3, "пара ребра: 2 или 3 элемента");
    let kind = match a.get(2) {
        Some(k) => DependencyKind::parse(k.str())?,
        None => DependencyKind::Blocks,
    };
    Ok(DependencyEdge::with_kind(a[0].str(), a[1].str(), kind))
}

fn expectation(expect: &Json, name: &str) -> DependencyDecision {
    match expect.get("decision").str() {
        "allowed" => DependencyDecision::Allowed {
            already_exists: matches!(expect.opt("already_exists"), Some(Json::Bool(true))),
        },
        "rejected" => {
            let code = match expect.get("code").str() {
                "dependency_cycle" => RejectionCode::DependencyCycle,
                "invalid_id" => RejectionCode::InvalidId,
                "limit_exceeded" => RejectionCode::LimitExceeded,
                "unsupported_value" => RejectionCode::UnsupportedValue,
                other => panic!("{name}: код {other}"),
            };
            let path = expect
                .opt("path")
                .map(|p| p.arr().iter().map(|s| s.str().to_string()).collect())
                .unwrap_or_default();
            DependencyDecision::Rejected { code, path }
        }
        other => panic!("{name}: неизвестное решение {other}"),
    }
}

fn run(case: &Json) -> DependencyDecision {
    let existing: Result<Vec<DependencyEdge>, DependencyDecision> =
        case.get("existing").arr().iter().map(edge).collect();
    let new = edge(case.get("edge"));
    match (existing, new) {
        (Ok(existing), Ok(new)) => validate_dependency_edge(&existing, &new),
        (Err(rejected), _) | (_, Err(rejected)) => rejected,
    }
}

#[test]
fn rust_совпадает_с_контрактом_в_общем_файле() {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/dependency-cases.json"
    ))
    .expect("фикстуры");
    let doc = parse(&text);
    assert_eq!(doc.get("version").str(), "2");
    let cases = doc.get("cases").arr();
    assert!(
        cases.len() >= 39,
        "в файле слишком мало случаев: {}",
        cases.len()
    );
    for case in cases {
        let name = case.get("name").str();
        assert_eq!(run(case), expectation(case.get("expect"), name), "{name}");
    }
}
