//! Точные отказы и канонические байты по ADR-0013 §3а (v2). Сохраняем проверки T449.
//! Независимый корпус QA (T449) для кодека: 478 входов, ожидания составлены по ADR-0013 §3а, а не по коду кодека.
//! Разбор самих фикстур — нашим же кодеком (круговая зависимость, M-07): независимую сверку даёт TS-тест
//! `tests/rust/codec-corpus.test.ts`, читающий те же файлы стандартным `JSON.parse`.
//! Файлы лежат без изменений в `fixtures/codec-qa/` (происхождение — README каталога). Разбор самих фикстур — нашим же кодеком.
use imperium_bridge::codec::{Value, decode, encode};
use std::path::PathBuf;

const LIMIT: usize = 16 * 1024 * 1024;

fn fixture(name: &str) -> Value {
    read_fixture("fixtures/codec-qa", name)
}

fn read_fixture(dir: &str, name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join(dir)
        .join(name);
    let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    decode(&bytes, 64 * 1024 * 1024)
        .unwrap_or_else(|e| panic!("{name}: фикстура не разбирается кодеком: {e}"))
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    match v {
        Value::Object(p) => p
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
            .unwrap_or_else(|| panic!("нет ключа {key}")),
        _ => panic!("не объект"),
    }
}

fn opt<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(p) => p.iter().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

fn text(v: &Value) -> &str {
    match v {
        Value::Str(s) => s,
        other => panic!("не строка: {other:?}"),
    }
}

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Array(a) => a,
        other => panic!("не массив: {other:?}"),
    }
}

fn unhex(s: &str) -> Vec<u8> {
    assert!(s.len().is_multiple_of(2), "нечётная длина hex");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex"))
        .collect()
}

/// Вход или вывод корпуса: `{text}` | `{hex}` | `{gen:[части]}`.
fn bytes_of(v: &Value) -> Vec<u8> {
    if let Some(t) = opt(v, "text") {
        return text(t).as_bytes().to_vec();
    }
    if let Some(h) = opt(v, "hex") {
        return unhex(text(h));
    }
    let mut out = Vec::new();
    for part in list(get(v, "gen")) {
        if let Some(r) = opt(part, "repeat") {
            let unit = bytes_of(r);
            let Value::Int(count) = get(r, "count") else {
                panic!("count")
            };
            for _ in 0..*count {
                out.extend_from_slice(&unit);
            }
        } else {
            out.extend_from_slice(&bytes_of(part));
        }
    }
    out
}

#[test]
fn corpus_shape_is_the_expected_one() {
    let corpus = fixture("codec-corpus.json");
    assert_eq!(text(get(&corpus, "format")), "imperium-codec-corpus/1");
    let cases = list(get(&corpus, "cases"));
    let count = |r: &str| {
        cases
            .iter()
            .filter(|c| text(get(get(c, "expect"), "result")) == r)
            .count()
    };
    assert_eq!(
        (
            cases.len(),
            count("accept"),
            count("reject"),
            count("undefined")
        ),
        (478, 155, 307, 16)
    );
}

#[test]
fn every_accept_matches_byte_for_byte() {
    let corpus = fixture("codec-corpus.json");
    let mut failures = Vec::new();
    let mut checked = 0;
    for case in list(get(&corpus, "cases")) {
        let expect = get(case, "expect");
        if text(get(expect, "result")) != "accept" {
            continue;
        }
        checked += 1;
        let id = text(get(case, "id"));
        let input = bytes_of(get(case, "input"));
        let want = bytes_of(get(expect, "output"));
        match decode(&input, LIMIT) {
            Err(e) => failures.push(format!("{id}: отказ {e}, ожидался вывод")),
            Ok(v) => {
                let got = encode(&v, LIMIT).unwrap();
                if got != want {
                    failures.push(format!(
                        "{id}: вывод отличается ({} байт против {})",
                        got.len(),
                        want.len()
                    ));
                }
                // Канонический вывод стабилен: повторный разбор и вывод дают те же байты.
                if decode(&got, LIMIT)
                    .map(|again| encode(&again, LIMIT).unwrap())
                    .ok()
                    .as_deref()
                    != Some(&want[..])
                {
                    failures.push(format!("{id}: круговой тест не держится"));
                }
            }
        }
    }
    assert_eq!(checked, 155);
    assert!(
        failures.is_empty(),
        "{} расхождений:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn every_original_reject_is_still_refused() {
    let corpus = fixture("codec-corpus.json");
    for case in list(get(&corpus, "cases")) {
        if text(get(get(case, "expect"), "result")) == "reject" {
            let id = text(get(case, "id"));
            let Err(error) = decode(&bytes_of(get(case, "input")), LIMIT) else {
                panic!("{id}: принят отвергаемый вход");
            };
            if id == "ws-16" {
                assert_eq!((error.kind.code(), error.offset), ("bad_escape", 6));
            }
        }
    }
}

#[test]
fn exact_adr_corpus() {
    for (name, count) in [("codec-corpus.json", 477), ("codec-extra.json", 152)] {
        let corpus = read_fixture("../../../tests/rust/fixtures", name);
        assert_eq!(text(get(&corpus, "format")), "imperium-codec-corpus/2");
        let cases = list(get(&corpus, "cases"));
        assert_eq!(cases.len(), count);
        for case in cases {
            let id = text(get(case, "id"));
            let expected = get(case, "expect");
            assert!(opt(case, "ambiguity").is_none(), "{id}");
            assert!(opt(expected, "alt_categories").is_none(), "{id}");
            let input = bytes_of(get(case, "input"));
            match text(get(expected, "result")) {
                "accept" => {
                    let want = bytes_of(get(expected, "output"));
                    for bytes in [&input, &want] {
                        let value = decode(bytes, LIMIT).unwrap_or_else(|e| panic!("{id}: {e}"));
                        assert!(encode(&value, LIMIT).unwrap() == want, "{id}");
                    }
                }
                "reject" => {
                    let Err(error) = decode(&input, LIMIT) else {
                        panic!("{id}: ожидался отказ")
                    };
                    assert_eq!(error.kind.code(), text(get(expected, "category")), "{id}");
                    assert_eq!(
                        &Value::Int(error.offset as i64),
                        get(expected, "offset"),
                        "{id}"
                    );
                }
                other => panic!("{id}: неполное ожидание {other}"),
            }
        }
    }
}

/// Шестнадцать входов, бывших `undefined`, определены решением архитектора (ADR-0013 §3а «Решения по корпусу», Q1–Q3):
/// Q1 — верхний уровень любой (форму конверта проверяет диспетчер); Q2 — пробелы RFC 8259 до и после значения допустимы;
/// Q3 — глубина по контейнерам, корень = 1, скаляр-лист не считается (64 контейнера и лист — `Ok`).
/// Ожидания записаны литералами из §3а, а не снимком поведения.
const UNDEFINED_DECIDED: &[(&str, &str)] = &[
    ("ws-17", r#"{"a":1}"#),
    ("ws-18", r#"{"a":1}"#),
    ("ws-19", r#"{"a":1}"#),
    ("ws-20", r#"{"a":1}"#),
    ("ws-21", r#"{"a":1}"#),
    ("top-01", "[]"),
    ("top-02", "[1,2]"),
    ("top-03", "1"),
    ("top-04", "0"),
    ("top-05", r#""a""#),
    ("top-06", r#""""#),
    ("top-07", "true"),
    ("top-08", "false"),
    ("top-09", "null"),
    ("top-10", r#"[{"a":2,"b":1}]"#),
    ("depth-19", "<64 контейнера и лист>"),
];

#[test]
fn undefined_inputs_follow_the_adr_decisions() {
    let corpus = fixture("codec-corpus.json");
    let mut seen: Vec<(String, String)> = Vec::new();
    for case in list(get(&corpus, "cases")) {
        let expect = get(case, "expect");
        if text(get(expect, "result")) != "undefined" {
            continue;
        }
        let id = text(get(case, "id")).to_string();
        let value = decode(&bytes_of(get(case, "input")), LIMIT)
            .unwrap_or_else(|e| panic!("{id}: по §3а вход принимается, получен отказ {e}"));
        let out = encode(&value, LIMIT).unwrap();
        let shown = if id == "depth-19" {
            // 64 контейнера и число на дне: сверка с provisional.output корпуса (он совпал с решением §3а).
            assert_eq!(out, bytes_of(get(get(expect, "provisional"), "output")));
            "<64 контейнера и лист>".to_string()
        } else {
            String::from_utf8(out).unwrap()
        };
        seen.push((id, shown));
    }
    let decided: Vec<(String, String)> = UNDEFINED_DECIDED
        .iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect();
    assert_eq!(seen, decided);
}

#[test]
fn parity_corpus_matches_canonical_bytes() {
    let parity = fixture("codec-parity.json");
    assert_eq!(
        (
            text(get(&parity, "format")),
            list(get(&parity, "cases")).len()
        ),
        ("imperium-codec-parity/1", 500)
    );
    for case in list(get(&parity, "cases")) {
        let id = text(get(case, "id"));
        let input = text(get(case, "input")).as_bytes();
        let want = unhex(text(get(case, "canonical_hex")));
        assert_eq!(
            want,
            text(get(case, "canonical")).as_bytes(),
            "{id}: эталон: hex и текст"
        );
        let value = decode(input, LIMIT).unwrap_or_else(|e| panic!("{id}: {e}"));
        assert_eq!(encode(&value, LIMIT).unwrap(), want, "{id}");
    }
}
