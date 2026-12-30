//! Независимый набор приёмки QA (T401) на реализации Rust: 45 сценариев и 65 536 малых графов.
mod support;

use imperium_core::{DependencyDecision, DependencyEdge, RejectionCode, validate_dependency_edge};
use support::json::{Json, parse};
use support::{Rng, edges};

fn load(name: &str) -> Json {
    let path = format!("{}/../../fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    parse(&std::fs::read_to_string(path).expect("фикстура"))
}

fn strings(j: &Json) -> Vec<String> {
    j.arr().iter().map(|s| s.str().to_string()).collect()
}

fn pairs(j: &Json) -> Vec<DependencyEdge> {
    j.arr()
        .iter()
        .map(|p| DependencyEdge::new(p.arr()[0].str(), p.arr()[1].str()))
        .collect()
}

/// Правило набора «pathValidity»: простой замкнутый путь; соседние пары — существующие рёбра,
/// последняя пара — добавляемое ребро; для самоссылки допустим [A, A].
fn assert_simple_closed(
    existing: &[DependencyEdge],
    edge: &DependencyEdge,
    path: &[String],
    what: &str,
) {
    if edge.task == edge.depends_on {
        assert_eq!(path, [edge.task.clone(), edge.task.clone()], "{what}");
        return;
    }
    assert_eq!(path.first(), path.last(), "{what}: путь не замкнут");
    let inner = &path[..path.len() - 1];
    let mut sorted: Vec<&String> = inner.iter().collect();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted.len(), inner.len(), "{what}: вершины повторяются");
    let steps: Vec<_> = path.windows(2).collect();
    let last = steps.last().expect("шаги");
    assert_eq!(
        (&last[0], &last[1]),
        (&edge.task, &edge.depends_on),
        "{what}: замыкает не добавляемое ребро"
    );
    for w in &steps[..steps.len() - 1] {
        assert!(
            existing
                .iter()
                .any(|e| e.task == w[0] && e.depends_on == w[1]),
            "{what}: шаг {} → {} не из графа",
            w[0],
            w[1]
        );
    }
}

/// Расхождение набора QA (T401, составлен ДО решений контракта C-DOM-1, 6992853e) с контрактом.
/// Файл набора не менялся; для каждого сценария записаны причина и литерал контракта.
struct Override {
    id: &'static str,
    contract: DependencyDecision,
    reason: &'static str,
}

fn contract_overrides() -> Vec<Override> {
    let path = |p: &[&str]| p.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    vec![
        Override {
            id: "diamond-close-orderCB",
            contract: DependencyDecision::Rejected {
                code: RejectionCode::DependencyCycle,
                path: path(&["A", "B", "D", "A"]),
            },
            reason: "Q4: рёбра сортируются по (task, dependsOn), порядок входа не влияет; набор ждал путь через C",
        },
        Override {
            id: "id-empty-string",
            contract: DependencyDecision::Rejected {
                code: RejectionCode::InvalidId,
                path: vec![],
            },
            reason: "Q6: пустой идентификатор — invalid_id; набор ждал самоссылку [\"\",\"\"]",
        },
        Override {
            id: "id-long",
            contract: DependencyDecision::Rejected {
                code: RejectionCode::InvalidId,
                path: vec![],
            },
            reason: "Q6: идентификатор длиннее 256 байт — invalid_id; набор ждал dependency_cycle",
        },
        Override {
            id: "id-long-shared-prefix",
            contract: DependencyDecision::Rejected {
                code: RejectionCode::InvalidId,
                path: vec![],
            },
            reason: "Q6: идентификатор длиннее 256 байт — invalid_id; набор ждал ok",
        },
    ]
}

fn matches_suite(expect: &Json, got: &DependencyDecision) -> Result<(), String> {
    match (expect.get("decision").str(), got) {
        ("ok", DependencyDecision::Allowed { .. }) => Ok(()),
        (
            "dependency_cycle",
            DependencyDecision::Rejected {
                code: RejectionCode::DependencyCycle,
                path,
            },
        ) => {
            let want = expect.get("path");
            if !want.is_null() && *path != strings(want) {
                return Err(format!("набор {:?}, получено {path:?}", strings(want)));
            }
            if let Some(valid) = expect.opt("validPaths")
                && !valid.arr().iter().any(|v| strings(v) == *path)
            {
                return Err(format!("путь {path:?} не из validPaths"));
            }
            Ok(())
        }
        (want, got) => Err(format!("набор {want}, получено {got:?}")),
    }
}

#[test]
fn сценарии_приёмки_38_ручных() {
    let doc = load("graph-acceptance.json");
    let cases = doc.get("cases").arr();
    assert_eq!(cases.len(), 38);
    let overrides = contract_overrides();
    let mut diverged = Vec::new();
    let mut undeclared: Vec<String> = Vec::new();
    for c in cases {
        let id = c.get("id").str();
        let existing = pairs(c.get("existing"));
        let e = pairs(&Json::Arr(vec![c.get("edge").clone()])).remove(0);
        let got = validate_dependency_edge(&existing, &e);
        match matches_suite(c.get("expect"), &got) {
            Ok(()) => {
                assert!(
                    overrides.iter().all(|o| o.id != id),
                    "{id}: числится расхождением, но совпал с набором"
                );
                if let DependencyDecision::Rejected { path, .. } = &got {
                    assert_simple_closed(&existing, &e, path, id);
                }
            }
            Err(why) => {
                let Some(o) = overrides.iter().find(|o| o.id == id) else {
                    undeclared.push(format!("{id}: {why}"));
                    continue;
                };
                assert_eq!(
                    got, o.contract,
                    "{id}: ядро должно следовать контракту ({})",
                    o.reason
                );
                diverged.push(id);
            }
        }
    }
    assert!(
        undeclared.is_empty(),
        "расхождения не объявлены: {undeclared:#?}"
    );
    assert_eq!(
        diverged.len(),
        overrides.len(),
        "каждое объявленное расхождение должно наблюдаться: {diverged:?}"
    );
}

fn chain(prefix: &str, n: usize, order: &str, seed: u64) -> Vec<DependencyEdge> {
    let mut idx: Vec<usize> = (0..n).collect();
    match order {
        "forward" => {}
        "reverse" => idx.reverse(),
        // Перестановка Python не воспроизводится: ожидание от порядка не зависит.
        "shuffled" => {
            let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
            for i in (1..idx.len()).rev() {
                idx.swap(i, rng.below(i + 1));
            }
        }
        other => panic!("порядок {other}"),
    }
    idx.into_iter()
        .map(|i| DependencyEdge::new(format!("{prefix}{i}"), format!("{prefix}{}", i + 1)))
        .collect()
}

#[test]
fn сценарии_приёмки_цепочки_50000() {
    let doc = load("graph-acceptance.json");
    let generated = doc.get("generated").arr();
    assert_eq!(generated.len(), 7);
    for g in generated {
        let id = g.get("id").str();
        let spec = g.get("generator");
        let (prefix, n) = (spec.get("prefix").str(), spec.get("n").num() as usize);
        let seed = spec.opt("seed").map_or(0, |s| s.num() as u64);
        let existing = chain(prefix, n, spec.get("order").str(), seed);
        let (t, d) = (
            g.get("edge").get("task").num(),
            g.get("edge").get("dependsOn").num(),
        );
        let e = DependencyEdge::new(format!("{prefix}{t}"), format!("{prefix}{d}"));
        let started = std::time::Instant::now();
        let got = validate_dependency_edge(&existing, &e);
        eprintln!("замер {id}: {:?}", started.elapsed());
        let expect = g.get("expect");
        match (expect.get("decision").str(), got) {
            ("ok", DependencyDecision::Allowed { .. }) => {}
            ("dependency_cycle", DependencyDecision::Rejected { path, .. }) => {
                assert_eq!(
                    path.len() as i64,
                    expect.get("pathLength").num(),
                    "{id}: длина пути"
                );
                assert_simple_closed(&existing, &e, &path, id);
            }
            (want, got) => panic!(
                "{id}: ожидалось {want}, получено {:?}",
                matches!(got, DependencyDecision::Allowed { .. })
            ),
        }
    }
}

#[test]
fn малые_графы_65536_строк_совпадают_с_эталоном() {
    let doc = load("small-graphs.json");
    let vertices = strings(doc.get("vertices"));
    assert_eq!(vertices, ["A", "B", "C", "D"]);
    let index = pairs(doc.get("edgeIndex"));
    assert_eq!(index.len(), 16);
    let mut total = 0;
    for part in ["acyclicExisting", "cyclicExisting"] {
        let section = doc.get(part);
        let rows = section.get("rows").arr();
        assert_eq!(
            rows.len() as i64,
            section.get("count").num(),
            "{part}: count"
        );
        for r in rows {
            let r = r.arr();
            let (mask, new, verdict) = (r[0].num(), r[1].num() as usize, r[2].num());
            let existing: Vec<DependencyEdge> = (0..12)
                .filter(|b| mask >> b & 1 == 1)
                .map(|b| index[b].clone())
                .collect();
            let got = validate_dependency_edge(&existing, &index[new]);
            match (verdict, &got) {
                (0, DependencyDecision::Allowed { .. }) => {}
                (1, DependencyDecision::Rejected { path, .. }) => {
                    assert_simple_closed(
                        &existing,
                        &index[new],
                        path,
                        &format!("{part} маска {mask} ребро {new}"),
                    );
                }
                _ => {
                    panic!("{part}: маска {mask}, ребро {new}: эталон {verdict}, получено {got:?}")
                }
            }
            total += 1;
        }
    }
    assert_eq!(total, 65_536);
    let _ = edges(&[]);
}
