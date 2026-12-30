//! Собственный минимальный корпус кодека (ADR-0013 §3а). Корпус QA (≥150 входов) подключается отдельно.
//! Ожидания — литералы из грамматики ADR, не результат вычисления тем же кодом.
use imperium_bridge::codec::{CodecErrorKind as K, MAX_DEPTH, Value, decode, encode};

const LIMIT: usize = 16 * 1024 * 1024;

/// Принято: вход → канонический вывод.
const ACCEPT: &[(&str, &str)] = &[
    ("{}", "{}"),
    ("[]", "[]"),
    ("null", "null"),
    ("true", "true"),
    ("false", "false"),
    ("0", "0"),
    ("-1", "-1"),
    ("9007199254740991", "9007199254740991"),
    ("-9007199254740991", "-9007199254740991"),
    ("\"\"", "\"\""),
    (" \t\r\n[ 1 , 2 ]\n", "[1,2]"),
    ("{\"b\":1,\"a\":2}", "{\"a\":2,\"b\":1}"),
    (
        "{\"a\":{\"d\":1,\"c\":2},\"B\":3}",
        "{\"B\":3,\"a\":{\"c\":2,\"d\":1}}",
    ),
    ("[[],[[]],{}]", "[[],[[]],{}]"),
    ("\"\\u0041\"", "\"A\""),
    ("\"\\u00e9\"", "\"é\""),
    ("\"\\/\"", "\"/\""),
    ("\"\\\"\\\\\"", "\"\\\"\\\\\""),
    ("\"\\b\\f\\n\\r\\t\"", "\"\\b\\f\\n\\r\\t\""),
    ("\"\\u0000\"", "\"\\u0000\""),
    ("\"\\u001f\"", "\"\\u001f\""),
    ("\"\\u007f\"", "\"\u{7f}\""),
    ("\"\\u2028\"", "\"\u{2028}\""),
    ("\"\\ud83d\\ude00\"", "\"😀\""),
    ("\"\\uD83D\\uDE00\"", "\"😀\""),
    ("\"😀\"", "\"😀\""),
    ("\"Привет, мир\"", "\"Привет, мир\""),
    ("{\"\":1}", "{\"\":1}"),
    // Порядок ключей по кодовым единицам UTF-16: U+FF5E (BMP) после U+1F600 (пара D83D DE00).
    ("{\"\u{ff5e}\":1,\"😀\":2}", "{\"😀\":2,\"\u{ff5e}\":1}"),
    ("{\"é\":1,\"e\":2,\"z\":3}", "{\"e\":2,\"z\":3,\"é\":1}"),
    ("{\"10\":1,\"9\":2,\"1\":3}", "{\"1\":3,\"10\":1,\"9\":2}"),
];

/// Отказ: вход → вид ошибки.
const REJECT: &[(&str, K)] = &[
    ("", K::Empty),
    ("   ", K::Empty),
    ("{\"a\":1,\"a\":2}", K::DuplicateKey),
    ("{\"a\":1,\"b\":2,\"a\":3}", K::DuplicateKey),
    ("{\"a\":{\"x\":1,\"x\":2}}", K::DuplicateKey),
    ("{\"a\":1,\"\\u0061\":2}", K::DuplicateKey),
    ("[1,]", K::TrailingComma),
    ("[,1]", K::TrailingComma),
    ("[1 2]", K::Syntax),
    ("{\"a\":1,}", K::TrailingComma),
    ("{,}", K::TrailingComma),
    ("{\"a\"}", K::Syntax),
    ("{\"a\":}", K::Syntax),
    ("{a:1}", K::Syntax),
    ("{'a':1}", K::Syntax),
    ("'a'", K::Syntax),
    ("[", K::Syntax),
    ("{", K::Syntax),
    ("{\"a\"", K::Syntax),
    ("{\"a\":1", K::Syntax),
    ("\"abc", K::Syntax),
    ("[1,", K::Syntax),
    ("01", K::NumberFormat),
    ("-01", K::NumberFormat),
    ("00", K::NumberFormat),
    ("1.0", K::NumberFormat),
    ("1.5", K::NumberFormat),
    ("1.", K::NumberFormat),
    (".5", K::NumberFormat),
    ("1e3", K::NumberFormat),
    ("1E3", K::NumberFormat),
    ("1e-3", K::NumberFormat),
    ("-0", K::NumberFormat),
    ("-", K::NumberFormat),
    ("-a", K::Literal),
    ("+1", K::NumberFormat),
    ("0x10", K::TrailingData),
    ("9007199254740992", K::NumberRange),
    ("-9007199254740992", K::NumberRange),
    ("99999999999999999999999", K::NumberRange),
    ("NaN", K::Literal),
    ("Infinity", K::Literal),
    ("-Infinity", K::Literal),
    ("tru", K::Literal),
    ("True", K::Literal),
    ("nul", K::Literal),
    ("nulll", K::Literal),
    ("undefined", K::Literal),
    ("\"\\ud800\"", K::LoneSurrogate),
    ("\"\\udc00\"", K::LoneSurrogate),
    ("\"\\ud800\\u0041\"", K::LoneSurrogate),
    ("\"\\ud800x\"", K::LoneSurrogate),
    ("\"\\udc00\\ud800\"", K::LoneSurrogate),
    ("\"\\u00\"", K::BadEscape),
    ("\"\\u00zz\"", K::BadEscape),
    ("\"\\x41\"", K::BadEscape),
    ("\"\\a\"", K::BadEscape),
    ("\"\\'\"", K::BadEscape),
    ("\"\\\"", K::Syntax),
    ("\"a\nb\"", K::ControlChar),
    ("\"a\tb\"", K::ControlChar),
    ("\"a\u{0}b\"", K::ControlChar),
    ("\"a\u{1f}b\"", K::ControlChar),
    ("{\"a\":1}x", K::TrailingData),
    ("{}{}", K::TrailingData),
    ("[] []", K::TrailingData),
    ("1 2", K::TrailingData),
    ("{\"a\":1}\u{0}", K::TrailingData),
    ("\u{feff}{}", K::Bom),
    ("\u{feff}", K::Bom),
    ("{}\u{feff}", K::TrailingData),
    ("// c\n{}", K::Comment),
    ("{} // c", K::Comment),
    ("/* c */{}", K::Comment),
    ("\u{a0}{}", K::Syntax),
    ("\u{b}{}", K::Syntax),
    ("\u{c}{}", K::Syntax),
];

fn nested(depth: usize) -> String {
    format!("{}{}", "[".repeat(depth), "]".repeat(depth))
}

#[test]
fn accepts_with_canonical_output() {
    for (input, expected) in ACCEPT {
        let value = decode(input.as_bytes(), LIMIT).unwrap_or_else(|e| panic!("{input:?}: {e}"));
        assert_eq!(
            String::from_utf8(encode(&value, LIMIT).unwrap()).unwrap(),
            *expected,
            "{input:?}"
        );
    }
}

#[test]
fn rejects_with_the_expected_kind() {
    let mut wrong = Vec::new();
    for (input, kind) in REJECT {
        match decode(input.as_bytes(), LIMIT) {
            Ok(v) => wrong.push(format!("{input:?} принят как {v:?}")),
            Err(e) if e.kind != *kind => wrong.push(format!(
                "{input:?}: ожидался {kind:?}, получен {:?}",
                e.kind
            )),
            Err(_) => {}
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn rejects_non_utf8_bytes() {
    let cases: &[&[u8]] = &[
        b"\"\xff\"",
        b"\"\xc0\xaf\"",         // «короткая» форма
        b"\"\xed\xa0\x80\"",     // суррогат в UTF-8
        b"\"\xf4\x90\x80\x80\"", // выше U+10FFFF
        b"\"\xe2\x82\"",         // обрыв последовательности
        b"\x80",
    ];
    for bytes in cases {
        assert_eq!(
            decode(bytes, LIMIT).unwrap_err().kind,
            K::InvalidUtf8,
            "{bytes:?}"
        );
    }
}

#[test]
fn depth_boundary_is_64_containers() {
    assert!(decode(nested(MAX_DEPTH).as_bytes(), LIMIT).is_ok());
    assert_eq!(
        decode(nested(MAX_DEPTH + 1).as_bytes(), LIMIT)
            .unwrap_err()
            .kind,
        K::Depth
    );
    let obj = |n: usize| format!("{}1{}", "{\"a\":".repeat(n), "}".repeat(n));
    assert!(decode(obj(MAX_DEPTH).as_bytes(), LIMIT).is_ok());
    assert_eq!(
        decode(obj(MAX_DEPTH + 1).as_bytes(), LIMIT)
            .unwrap_err()
            .kind,
        K::Depth
    );
    // Очень глубокий ввод отвергается без переполнения стека.
    assert_eq!(
        decode(nested(1_000_000).as_bytes(), LIMIT)
            .unwrap_err()
            .kind,
        K::Depth
    );
}

#[test]
fn size_limit_is_enforced_at_the_boundary() {
    let at = format!("\"{}\"", "a".repeat(98));
    assert!(decode(at.as_bytes(), 100).is_ok());
    assert_eq!(decode(b"[]", 1).unwrap_err().offset, 0);
    assert_eq!(encode(&Value::Null, 3).unwrap_err().offset, 0);
    let over = format!("\"{}\"", "a".repeat(99));
    assert_eq!(decode(over.as_bytes(), 100).unwrap_err().kind, K::SizeLimit);
}

#[test]
fn error_offsets_point_at_the_problem() {
    assert_eq!(decode(b"[1,]", LIMIT).unwrap_err().offset, 2);
    assert_eq!(decode(b"{\"a\":1}x", LIMIT).unwrap_err().offset, 7);
    assert_eq!(decode(b"{\"a\":1,\"a\":2}", LIMIT).unwrap_err().offset, 7);
}

#[test]
fn round_trip_of_canonical_input_is_identity() {
    for (_, canonical) in ACCEPT {
        let first = encode(&decode(canonical.as_bytes(), LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(first, canonical.as_bytes());
        assert_eq!(
            encode(&decode(&first, LIMIT).unwrap(), LIMIT).unwrap(),
            first
        );
    }
}

#[test]
fn a_wide_object_parses_in_linear_time() {
    // Миллион ключей: квадратичная проверка дублей не уложилась бы в тест.
    let body: Vec<String> = (0..300_000).map(|i| format!("\"k{i}\":{i}")).collect();
    let text = format!("{{{}}}", body.join(","));
    let started = std::time::Instant::now();
    let value = decode(text.as_bytes(), LIMIT).unwrap();
    assert!(
        started.elapsed().as_secs() < 5,
        "разбор объекта с 300 000 ключей занял {:?}",
        started.elapsed()
    );
    let dup = format!("{{{},\"k7\":0}}", body.join(","));
    assert_eq!(
        decode(dup.as_bytes(), LIMIT).unwrap_err().kind,
        K::DuplicateKey
    );
    drop(value);
}

#[test]
fn token_budget_and_ties() {
    let full = "0,".repeat(999_999);
    let at_limit = format!("[{}0]", "0,".repeat(999_998));
    assert!(
        matches!(decode(at_limit.as_bytes(), LIMIT), Ok(Value::Array(v)) if v.len() == 999_999)
    );
    for (input, kind, offset) in [
        (format!("[{full}0,0]"), K::SizeLimit, 1_999_999),
        (format!("[{full}01]"), K::SizeLimit, 1_999_999),
        (
            format!("[{}{{}}]", "{},".repeat(999_999)),
            K::SizeLimit,
            2_999_998,
        ),
        (
            format!("{}{}[", "[".repeat(64), "0,".repeat(999_936)),
            K::Depth,
            1_999_936,
        ),
        ("  ,".to_string(), K::TrailingComma, 2),
        ("9".repeat(2000), K::NumberRange, 0),
    ] {
        let Err(error) = decode(input.as_bytes(), LIMIT) else {
            panic!("ожидался отказ {kind:?}")
        };
        assert_eq!((error.kind, error.offset), (kind, offset));
    }
}

#[test]
fn token_limit_reports_elements() {
    let input = format!("[{}01]", "0,".repeat(999_999));
    let out = imperium_bridge::dispatch::handle(input.as_bytes(), LIMIT).unwrap();
    assert!(
        String::from_utf8(out)
            .unwrap()
            .contains(r#""params":{"offset":"1999999","what":"elements"}"#)
    );
}

#[test]
fn encode_errors_follow_q9() {
    assert_eq!(
        encode(&Value::Int(9_007_199_254_740_992), LIMIT)
            .unwrap_err()
            .kind,
        K::NumberRange
    );
    assert_eq!(
        encode(&Value::Int(-9_007_199_254_740_991), LIMIT).unwrap(),
        b"-9007199254740991"
    );
    let nested = (0..65).fold(Value::Null, |v, _| Value::Array(vec![v]));
    assert_eq!(encode(&nested, LIMIT).unwrap_err().kind, K::Depth);
    assert_eq!(encode(&Value::Null, 3).unwrap_err().kind, K::SizeLimit);
}

fn token_overflow(input: &str, offset: usize) {
    let Err(error) = decode(input.as_bytes(), LIMIT) else {
        panic!("ожидался size_limit на байте {offset}");
    };
    assert_eq!((error.kind, error.offset), (K::SizeLimit, offset));
}

#[test]
fn object_keys_count_toward_token_limit() {
    let at = format!(r#"[{}{{"a":0}}]"#, "0,".repeat(999_996));
    assert!(decode(at.as_bytes(), LIMIT).is_ok());
    // Первый лишний токен — сам ключ, а не его значение.
    token_overflow(
        &format!(r#"[{}{{"a":0}}]"#, "0,".repeat(999_998)),
        1_999_998,
    );
}

#[test]
fn strings_and_words_count_toward_token_limit() {
    for scalar in [r#""s""#, "true", "false", "null"] {
        let at = format!("[{}{scalar}]", "0,".repeat(999_998));
        assert!(decode(at.as_bytes(), LIMIT).is_ok(), "{scalar}");
        token_overflow(&format!("[{}{scalar}]", "0,".repeat(999_999)), 1_999_999);
    }
}

#[test]
fn echo_schema_over_token_limit_returns_q5() {
    let echo = |zeros: usize| {
        format!(
            r#"{{"abi":1,"op":"echo","payload":[{}0],"schema":1}}"#,
            "0,".repeat(zeros - 1)
        )
    };
    assert!(decode(echo(999_991).as_bytes(), LIMIT).is_ok());
    let input = echo(999_992);
    token_overflow(&input, 2_000_026);
    let response = imperium_bridge::dispatch::handle(input.as_bytes(), LIMIT).unwrap();
    assert_eq!(response.len(), 152);
    assert_eq!(response, br#"{"abi":1,"error":{"code":"invalid_request","message_key":"core.codec.size_limit","params":{"offset":"2000026","what":"elements"}},"ok":false,"schema":1}"#);
}

// В интеграционных тестах библиотека собирается без cfg(test).
#[cfg(feature = "test-ops")]
#[test]
fn oversized_response_returns_q9() {
    let input = br#"{"abi":1,"op":"test_big","payload":{"bytes":16777216},"schema":1}"#;
    let response = imperium_bridge::dispatch::handle(input, LIMIT).unwrap();
    assert_eq!(response.len(), 139);
    assert_eq!(response, br#"{"abi":1,"error":{"code":"limit_exceeded","message_key":"core.error.limit_exceeded","params":{"direction":"output"}},"ok":false,"schema":1}"#);
}
