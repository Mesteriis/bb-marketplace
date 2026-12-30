//! PR-05b (7): тик — чистая функция. Структурная проверка: в модулях тика нет ввода-вывода, сети, процессов и
//! окружения, а перечень зависимостей crate не расширен (вызовов модели, сети и хоста — 0).
use std::fs;
use std::path::Path;

const MODULES: [&str; 4] = ["limits.rs", "queue.rs", "ready.rs", "select_executor.rs"];

fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn tick_modules_reach_nothing_outside() {
    for name in MODULES {
        let text =
            fs::read_to_string(root().join("src/exec").join(name)).expect("модуль тика читается");
        for word in [
            "std::fs",
            "std::net",
            "std::process",
            "std::env",
            "std::io",
            "std::thread",
            "std::time",
            "oxc_",
            "extern ",
        ] {
            assert!(!text.contains(word), "{name}: запрещённое «{word}»");
        }
    }
}

#[test]
fn crate_dependencies_are_the_closed_list() {
    let manifest = fs::read_to_string(root().join("Cargo.toml")).expect("манифест читается");
    let section = manifest
        .split("\n[dependencies]\n")
        .nth(1)
        .expect("раздел зависимостей");
    let names: Vec<&str> = section
        .lines()
        .take_while(|line| !line.starts_with('['))
        .filter_map(|line| line.split_once(" = ").map(|(name, _)| name))
        .collect();
    // Обход дерева и признаки областей используются замером кода, не тактом.
    assert_eq!(
        names,
        [
            "oxc_parser",
            "oxc_ast",
            "oxc_allocator",
            "oxc_span",
            "oxc_ast_visit",
            "oxc_syntax",
        ]
    );
}
