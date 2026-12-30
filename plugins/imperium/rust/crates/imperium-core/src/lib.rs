//! Чистое ядро Империума (D55): без SDK, БД, сети, файлов, часов и случайности.
#![forbid(unsafe_code)]

pub mod domain;
pub mod exec;

pub use domain::dependencies::{
    BatchAt, BatchDecision, BatchEdgeOutcome, CycleScan, DependencyDecision, DependencyEdge,
    DependencyKind, IndexError, IndexedEdge, MAX_EDGES, MAX_ID_BYTES, MAX_NODES, RejectionCode,
    UnsupportedKind, find_cycle, validate_dependency_edge, validate_dependency_edge_indexed,
    validate_dependency_edges,
};
pub mod forecast;
pub mod quality;
