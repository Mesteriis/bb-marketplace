//! C-DOM-1 Q9, T474-03.
use imperium_core::{DependencyEdge, validate_dependency_edges};
use std::{fs, path::Path, process::Command};

fn check_sources(dir: &Path) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            check_sources(&path);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            let source = fs::read_to_string(&path).unwrap();
            let code = source
                .lines()
                .map(|line| line.split("//").next().unwrap_or_default())
                .collect::<Vec<_>>()
                .join("\n");
            let compact: String = code.split_whitespace().collect();
            for forbidden in [
                "std::fs",
                "std::net",
                "std::time",
                "staticmut",
                "panic!",
                "unwrap(",
                "expect(",
                "unreachable!",
            ] {
                assert!(!compact.contains(forbidden), "{path:?}: {forbidden}");
            }
            for token in code.split(|c: char| !c.is_alphanumeric() && c != '_') {
                assert!(
                    !matches!(token, "HashMap" | "rand" | "thread_local" | "unsafe"),
                    "{path:?}: {token}"
                );
            }
        }
    }
}

#[test]
fn pure_core() {
    check_sources(Path::new(env!("CARGO_MANIFEST_DIR")).join("src").as_path());
}

#[test]
fn deterministic_processes() {
    if std::env::var_os("IMPERIUM_GRAPH_CHILD").is_some() {
        let batch = [
            DependencyEdge::new("D", "A"),
            DependencyEdge::new("A", "C"),
            DependencyEdge::new("A", "B"),
            DependencyEdge::new("C", "D"),
            DependencyEdge::new("B", "D"),
        ];
        println!("decision={:?}", validate_dependency_edges(&[], &batch));
        return;
    }
    let run = || {
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "deterministic_processes", "--nocapture"])
            .env("IMPERIUM_GRAPH_CHILD", "1")
            .output()
            .unwrap();
        assert!(output.status.success());
        output
            .stdout
            .split(|&b| b == b'\n')
            .find(|line| line.starts_with(b"decision="))
            .unwrap()
            .to_vec()
    };
    assert_eq!(run(), run());
}
