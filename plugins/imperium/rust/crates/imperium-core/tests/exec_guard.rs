//! PR-05a, R20: в `imperium-core` нет часов и случайности; время приходит только аргументом `now`.
use std::fs;
use std::path::Path;

fn collect(dir: &Path, out: &mut Vec<String>) {
    for entry in fs::read_dir(dir).expect("каталог исходников ядра читается")
    {
        let path = entry.expect("элемент каталога").path();
        if path.is_dir() {
            collect(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(fs::read_to_string(&path).expect("файл исходника читается"));
        }
    }
}

#[test]
fn core_sources_contain_no_clock_or_randomness() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect(&src, &mut files);
    assert!(!files.is_empty(), "исходники ядра найдены");
    let forbidden = [
        "SystemTime",
        "Instant::now",
        "rand::",
        "thread_rng",
        "getrandom",
    ];
    for text in &files {
        for word in forbidden {
            assert!(
                !text.contains(word),
                "в ядре найдено запрещённое «{word}» (ADR-0013 §1, D55)"
            );
        }
    }
}

#[test]
fn core_manifest_has_no_random_or_time_crates() {
    let manifest =
        fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).unwrap();
    for name in ["rand", "getrandom", "chrono", "time"] {
        assert!(
            !manifest.contains(&format!("{name} =")),
            "зависимость «{name}» запрещена в ядре"
        );
    }
}
