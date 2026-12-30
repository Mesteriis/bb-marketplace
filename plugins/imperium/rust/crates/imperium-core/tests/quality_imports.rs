use imperium_core::quality::{imports, measure_complexity};
#[test]
fn direct_import_nodes_only() {
    let found = imports(
        "src/core/a.ts",
        r#"// import "ignored";
import fs = require("node:fs");
import type { A } from "alpha";
export type { B } from "beta";
export * from "other";
const s = 'require("fake")';
const a = import(`lit`);
const b = require(specifier);
type T = import("types").T;
"#,
    )
    .unwrap();
    let edges: Vec<_> = found
        .edges
        .iter()
        .map(|e| (e.specifier.as_str(), e.line, e.type_only))
        .collect();
    assert_eq!(
        edges,
        vec![
            ("node:fs", 2, false),
            ("alpha", 3, true),
            ("beta", 4, true),
            ("other", 5, false),
            ("lit", 7, false),
            ("types", 9, true)
        ]
    );
    assert_eq!(found.nonliteral, vec![8]);
}

#[test]
fn разбирает_литералы_и_вызовы_в_скобках() {
    let found = imports(
        "src/core/a.ts",
        "import((\"node:fs\"));\nrequire((\"node:os\"));\n((require))(\"node:path\");\n",
    )
    .unwrap();
    let edges: Vec<_> = found
        .edges
        .iter()
        .map(|edge| (edge.specifier.as_str(), edge.line))
        .collect();
    assert_eq!(
        edges,
        vec![("node:fs", 1), ("node:os", 2), ("node:path", 3)]
    );
    assert_eq!(found.nonliteral, Vec::<usize>::new());
}

#[test]
fn измеряет_корректный_файл_объявлений() {
    let text = "import type { X } from 'node:fs';\nexport const x: X;\n";
    let found = imports("src/core/a.d.ts", text).unwrap();
    let edges: Vec<_> = found
        .edges
        .iter()
        .map(|edge| (edge.specifier.as_str(), edge.line, edge.type_only))
        .collect();
    assert_eq!(edges, [("node:fs", 1, true)]);
    assert!(
        measure_complexity("src/core/a.d.ts", text)
            .unwrap()
            .is_empty()
    );
}
