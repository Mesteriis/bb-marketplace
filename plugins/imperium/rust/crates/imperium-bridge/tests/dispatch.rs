//! Диспетчер ABI v1: операции, версии, лимиты, запрещённые ключи — на байтах запроса и ответа.
use imperium_bridge::dispatch::{CORE_VERSION, DEFAULT_LIMIT, FORBIDDEN_KEYS, HandleError, handle};

fn call(request: &str) -> String {
    String::from_utf8(handle(request.as_bytes(), DEFAULT_LIMIT).expect("в пределах лимита"))
        .unwrap()
}

fn err(code: &str, params: &str) -> String {
    format!(
        r#"{{"abi":1,"error":{{"code":"{code}","message_key":"core.error.{code}","params":{params}}},"ok":false,"schema":1}}"#
    )
}

#[test]
fn core_info_returns_versions() {
    assert_eq!(CORE_VERSION, "0.1.0");
    assert_eq!(
        call(r#"{"payload":{},"op":"core_info","schema":1,"abi":1}"#),
        r#"{"abi":1,"ok":true,"result":{"core_version":"0.1.0","schema_version":1},"schema":1}"#
    );
}

#[test]
fn echo_returns_payload_canonically() {
    assert_eq!(
        call(
            r#"{"abi":1,"schema":1,"op":"echo","payload":{"b":[1,"x"],"a":"9007199254740993","ts":"-5"}}"#
        ),
        r#"{"abi":1,"ok":true,"result":{"a":"9007199254740993","b":[1,"x"],"ts":"-5"},"schema":1}"#
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"echo","payload":null}"#),
        r#"{"abi":1,"ok":true,"result":null,"schema":1}"#
    );
}

#[test]
fn newer_versions_are_unsupported_not_panics() {
    assert_eq!(
        call(r#"{"abi":2,"schema":1,"op":"echo","payload":{}}"#),
        err("unsupported_abi", r#"{"supported":1}"#)
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":2,"op":"echo","payload":{}}"#),
        err("unsupported_schema", r#"{"supported":1}"#)
    );
    assert_eq!(
        call(r#"{"abi":9007199254740991,"schema":1,"op":"echo","payload":{}}"#),
        err("unsupported_abi", r#"{"supported":1}"#)
    );
}

#[test]
fn bad_envelopes_are_typed_errors() {
    let reason = |r: &str| format!(r#"{{"reason":"{r}"}}"#);
    assert_eq!(call("[]"), err("invalid_request", &reason("not_object")));
    assert_eq!(
        call(r#"{"schema":1,"op":"echo","payload":{}}"#),
        err("invalid_envelope", &reason("missing_abi"))
    );
    assert_eq!(
        call(r#"{"abi":1,"op":"echo","payload":{}}"#),
        err("invalid_envelope", &reason("missing_schema"))
    );
    assert_eq!(
        call(r#"{"abi":"1","schema":1,"op":"echo","payload":{}}"#),
        err("invalid_envelope", &reason("bad_abi"))
    );
    assert_eq!(
        call(r#"{"abi":0,"schema":1,"op":"echo","payload":{}}"#),
        err("invalid_envelope", &reason("bad_abi"))
    );
    assert_eq!(
        call(r#"{"abi":-1,"schema":1,"op":"echo","payload":{}}"#),
        err("invalid_envelope", &reason("bad_abi"))
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"payload":{}}"#),
        err("invalid_envelope", &reason("bad_op"))
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":5,"payload":{}}"#),
        err("invalid_envelope", &reason("bad_op"))
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"echo"}"#),
        err("invalid_envelope", &reason("missing_payload"))
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"echo","payload":{},"extra":1}"#),
        err("invalid_envelope", &reason("unknown_key"))
    );
}

#[test]
fn unknown_op_and_bad_payload() {
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"no_such_op","payload":{}}"#),
        err("unsupported_op", "{}")
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"core_info","payload":{"x":1}}"#),
        err("invalid_payload", "{}")
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"core_info","payload":[]}"#),
        err("invalid_payload", "{}")
    );
    // Операции только для тестов не входят в поставляемую сборку.
    #[cfg(not(feature = "test-ops"))]
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"test_panic","payload":{}}"#),
        err("unsupported_op", "{}")
    );
}

fn codec_err(code: &str, offset: &str) -> String {
    format!(
        r#"{{"abi":1,"error":{{"code":"invalid_request","message_key":"core.codec.{code}","params":{{"offset":"{offset}"}}}},"ok":false,"schema":1}}"#
    )
}

#[test]
fn codec_errors_carry_code_and_offset_as_string() {
    assert_eq!(
        call(r#"{"abi":1,"abi":1}"#),
        codec_err("duplicate_key", "9")
    );
    assert_eq!(call("{\"abi\":1.5}"), codec_err("number_format", "7"));
    assert_eq!(call(""), codec_err("empty", "0"));
    assert_eq!(call("   "), codec_err("empty", "0"));
    assert_eq!(call("[1,]"), codec_err("trailing_comma", "2"));
}

#[test]
fn version_is_checked_before_unknown_keys() {
    // M-03: конверт будущей версии с новым полем — unsupported_*, а не unknown_key.
    assert_eq!(
        call(r#"{"abi":2,"schema":1,"op":"echo","payload":{},"x":1}"#),
        err("unsupported_abi", r#"{"supported":1}"#)
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":2,"op":"echo","payload":{},"x":1}"#),
        err("unsupported_schema", r#"{"supported":1}"#)
    );
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"echo","payload":{},"x":1}"#),
        err("invalid_envelope", r#"{"reason":"unknown_key"}"#)
    );
}

#[test]
fn forbidden_keys_compare_in_unicode_lowercase() {
    // QA-07: знак Кельвина («K», U+212A) приводится к «k», как в TypeScript.
    let req = "{\"abi\":1,\"schema\":1,\"op\":\"echo\",\"payload\":{\"to\u{212a}en\":\"v\"}}";
    assert_eq!(call(req), err("forbidden_key", "{}"));
}

#[test]
fn forbidden_keys_are_rejected_at_any_depth() {
    for key in FORBIDDEN_KEYS {
        let nested =
            format!(r#"{{"abi":1,"schema":1,"op":"echo","payload":{{"a":[{{"{key}":"v"}}]}}}}"#);
        assert_eq!(call(&nested), err("forbidden_key", "{}"), "{key}");
    }
    for spelled in ["Token", "API-KEY", "Api_Key", "SECRET"] {
        let req = format!(r#"{{"abi":1,"schema":1,"op":"echo","payload":{{"{spelled}":"v"}}}}"#);
        assert_eq!(call(&req), err("forbidden_key", "{}"), "{spelled}");
    }
    // Значение с таким словом — не ключ.
    assert_eq!(
        call(r#"{"abi":1,"schema":1,"op":"echo","payload":{"note":"token"}}"#),
        r#"{"abi":1,"ok":true,"result":{"note":"token"},"schema":1}"#
    );
}

#[test]
fn input_limit_is_checked_before_any_work() {
    assert_eq!(handle(&[b' '; 1025], 1024), Err(HandleError::InputTooLarge));
    assert!(handle(&[b' '; 1024], 1024).is_ok());
}

#[test]
fn deepest_payload_round_trips() {
    // Конверт — уровень 1, payload — с уровня 2: допустимо 63 вложенных массива (уровни 2…64), 64-й — отказ.
    let inner = format!("{}{}", "[".repeat(63), "]".repeat(63));
    let req = format!(r#"{{"abi":1,"schema":1,"op":"echo","payload":{inner}}}"#);
    assert!(call(&req).contains(r#""ok":true"#));
    let deeper = format!("{}{}", "[".repeat(64), "]".repeat(64));
    let req = format!(r#"{{"abi":1,"schema":1,"op":"echo","payload":{deeper}}}"#);
    assert!(call(&req).contains("core.codec.depth"));
}

#[test]
fn identical_input_gives_identical_bytes() {
    let req = r#"{"abi":1,"schema":1,"op":"echo","payload":{"z":1,"a":[true,null,"é"]}}"#;
    assert_eq!(call(req), call(req));
}
