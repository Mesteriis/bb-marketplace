//! C-DOM-1 Q7, T474-01.
use imperium_core::{BatchDecision, DependencyEdge, validate_dependency_edges};
use std::time::Instant;

#[test]
fn shortcuts_at_chain_head() {
    let chain: Vec<_> = (0..100_000)
        .map(|i| DependencyEdge::new(i.to_string(), (i + 1).to_string()))
        .collect();
    let batch: Vec<_> = (1..=100_000)
        .map(|i| DependencyEdge::new((1 + i / 500).to_string(), (501 + i % 500).to_string()))
        .collect();
    let start = Instant::now();
    let result = validate_dependency_edges(&chain, &batch);
    let elapsed = start.elapsed();
    eprintln!("100000 + 100000: {elapsed:?}");
    assert!(
        matches!(result, BatchDecision::Allowed {edges} if edges.len()==100_000 && edges.iter().all(|e| !e.already_exists && e.repeats==0))
    );
    if !cfg!(debug_assertions) {
        assert!(elapsed.as_secs_f64() <= 1.0, "{elapsed:?}");
    }
}
