//! Диспетчер операций ABI v1: байты запроса → байты канонического ответа. Не паникует на любом вводе
//! (паника допустима только в тестовой операции `test_panic`, которой нет в поставляемом артефакте).

use crate::codec::{self, CodecError, Value};

#[path = "ops.rs"]
mod ops;

#[cfg(any(test, feature = "test-ops"))]
const MAX_UNSAFE: i64 = 9_007_199_254_740_992;

pub const ABI_VERSION: u32 = 1;
pub const SCHEMA_VERSION: i64 = 1;
/// Лимит ABI на вход и выход (ADR-0013 §3).
pub const DEFAULT_LIMIT: usize = 16 * 1024 * 1024;
const SERVICE_INPUT_LIMIT: usize = 1024 * 1024;
/// Версия ядра, которую хост сверяет с `BUILD-INFO.json` (`core_version`).
pub const CORE_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Ключи, которых в конверте быть не должно: секреты, ссылки на объекты SDK, исполняемые команды.
/// Сравнение — по имени ключа в нижнем регистре, `-` приравнен к `_`. Список общий с TypeScript-адаптером
/// (`FORBIDDEN_KEYS` в `src/adapters/bb/rust-core.ts`); меняется только решением по ADR-0013 §3.
pub const FORBIDDEN_KEYS: &[&str] = &[
    "secret",
    "secrets",
    "token",
    "password",
    "passphrase",
    "api_key",
    "apikey",
    "authorization",
    "credential",
    "credentials",
    "private_key",
    "sdk",
    "exec",
    "argv",
    "shell",
    "script",
    "command",
];

/// Вызов не дал ответа: вход больше лимита либо ответ невозможно закодировать (ADR-0013 §3а, Q9).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HandleError {
    /// Вход выше лимита: вызов не выполнялся.
    InputTooLarge,
    /// Результат вне грамматики вывода (целое вне ±(2^53−1) или глубина больше 64): буфера ответа нет.
    EncodeFailed,
}

struct Failure {
    code: &'static str,
    /// Ключ сообщения; по умолчанию `core.error.<код>`.
    message_key: Option<String>,
    params: Vec<(String, Value)>,
}

fn fail(code: &'static str) -> Failure {
    Failure {
        code,
        message_key: None,
        params: Vec::new(),
    }
}

fn fail_with(code: &'static str, key: &str, value: Value) -> Failure {
    Failure {
        code,
        message_key: None,
        params: vec![(key.to_string(), value)],
    }
}

/// Ошибка кодека запроса: `invalid_request`, `message_key = core.codec.<код>`, `params.offset` — число строкой (Q5).
fn codec_failure(e: CodecError) -> Failure {
    let mut params = vec![("offset".to_string(), Value::Str(e.offset.to_string()))];
    // Байтовый предел уже проверен до decode.
    if e.kind == codec::CodecErrorKind::SizeLimit {
        params.push(("what".to_string(), Value::Str("elements".to_string())));
    }
    Failure {
        code: "invalid_request",
        message_key: Some(format!("core.codec.{}", e.kind.code())),
        params,
    }
}

fn envelope(mut fields: Vec<(String, Value)>) -> Value {
    let mut pairs = vec![
        ("abi".to_string(), Value::Int(i64::from(ABI_VERSION))),
        ("schema".to_string(), Value::Int(SCHEMA_VERSION)),
    ];
    pairs.append(&mut fields);
    Value::Object(pairs)
}

fn error_envelope(f: Failure) -> Value {
    let error = Value::Object(vec![
        ("code".to_string(), Value::Str(f.code.to_string())),
        (
            "message_key".to_string(),
            Value::Str(
                f.message_key
                    .unwrap_or_else(|| format!("core.error.{}", f.code)),
            ),
        ),
        ("params".to_string(), Value::Object(f.params)),
    ]);
    envelope(vec![
        ("ok".to_string(), Value::Bool(false)),
        ("error".to_string(), error),
    ])
}

fn ok_envelope(result: Value) -> Value {
    envelope(vec![
        ("ok".to_string(), Value::Bool(true)),
        ("result".to_string(), result),
    ])
}

fn is_forbidden(key: &str) -> bool {
    // Unicode-нижний регистр, как `toLowerCase` на стороне TypeScript (знак Кельвина → `k`, QA-07).
    let normal = key.to_lowercase().replace('-', "_");
    FORBIDDEN_KEYS.contains(&normal.as_str())
}

/// Итеративный обход (без рекурсии): ключ из запрещённого списка в любом месте запроса.
fn has_forbidden_key(root: &Value) -> bool {
    let mut stack = vec![root];
    while let Some(value) = stack.pop() {
        match value {
            Value::Array(items) => stack.extend(items.iter()),
            Value::Object(pairs) => {
                for (key, item) in pairs {
                    if is_forbidden(key) {
                        return true;
                    }
                    stack.push(item);
                }
            }
            _ => {}
        }
    }
    false
}

fn take<'a>(pairs: &'a [(String, Value)], key: &str) -> Option<&'a Value> {
    pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn version(
    pairs: &[(String, Value)],
    key: &'static str,
    supported: i64,
    unsupported: &'static str,
) -> Result<(), Failure> {
    match take(pairs, key) {
        None => Err(fail_with(
            "invalid_envelope",
            "reason",
            Value::Str(format!("missing_{key}")),
        )),
        Some(Value::Int(n)) if *n > supported => {
            Err(fail_with(unsupported, "supported", Value::Int(supported)))
        }
        Some(Value::Int(n)) if *n == supported => Ok(()),
        Some(_) => Err(fail_with(
            "invalid_envelope",
            "reason",
            Value::Str(format!("bad_{key}")),
        )),
    }
}

fn run(input: &[u8], limit: usize) -> Result<Value, Failure> {
    let request = codec::decode(input, limit).map_err(codec_failure)?;
    let Value::Object(pairs) = &request else {
        // Верхний уровень кодек принимает любой (Q1); форму конверта проверяет диспетчер.
        return Err(fail_with(
            "invalid_request",
            "reason",
            Value::Str("not_object".to_string()),
        ));
    };
    // Версии сверяются раньше состава ключей: конверт будущей версии с новым полем — `unsupported_*` (ADR §3).
    version(pairs, "abi", i64::from(ABI_VERSION), "unsupported_abi")?;
    version(pairs, "schema", SCHEMA_VERSION, "unsupported_schema")?;
    if pairs
        .iter()
        .any(|(k, _)| !matches!(k.as_str(), "abi" | "schema" | "op" | "payload"))
    {
        return Err(fail_with(
            "invalid_envelope",
            "reason",
            Value::Str("unknown_key".to_string()),
        ));
    }
    if has_forbidden_key(&request) {
        return Err(fail("forbidden_key"));
    }
    let Some(Value::Str(op)) = take(pairs, "op") else {
        return Err(fail_with(
            "invalid_envelope",
            "reason",
            Value::Str("bad_op".to_string()),
        ));
    };
    let Some(payload) = take(pairs, "payload") else {
        return Err(fail_with(
            "invalid_envelope",
            "reason",
            Value::Str("missing_payload".to_string()),
        ));
    };
    // ADR-0013 §3: считаем байты всего конверта до проверки формы служебной нагрузки.
    if op == "core_info" && input.len() > SERVICE_INPUT_LIMIT {
        let mut failure = fail_with("limit_exceeded", "direction", Value::Str("input".into()));
        failure
            .params
            .push(("what".into(), Value::Str("service_input".into())));
        return Err(failure);
    }
    match op.as_str() {
        "validate_dependency_edge" | "validate_dependency_edges" | "find_cycle" => {
            ops::graph(op, payload, input.len())
        }
        "quality_performance" => crate::ops_quality_performance::run(payload).map_err(fail),
        "quality_propose_rule" => crate::ops_quality_proposal::run(payload).map_err(fail),
        "decide" | "transition" => {
            if op == "decide" && crate::ops_scheduler::is_tick(payload) {
                crate::ops_scheduler::run(payload).map_err(|r| match r.field {
                    Some(field) => fail_with(r.code, "field", Value::Str(field.into())),
                    None => fail(r.code),
                })
            } else {
                crate::ops_exec::run(op.as_str(), payload).map_err(fail)
            }
        }
        "quality_measure_file" | "quality_imports_file"
            if input.len() > crate::ops_quality_measure::INPUT_LIMIT =>
        {
            Err(fail_with(
                "limit_exceeded",
                "direction",
                Value::Str("input".into()),
            ))
        }
        "quality_measure_file" => crate::ops_quality_measure::run(payload).map_err(fail),
        "quality_imports_file" => crate::ops_quality_imports::run(payload).map_err(fail),
        "quality_i18n" => crate::ops_quality_i18n::run(payload, limit).map_err(|code| {
            if code == "limit_exceeded" {
                fail_with(code, "direction", Value::Str("output".into()))
            } else {
                fail(code)
            }
        }),
        "quality_decide" | "quality_decision_id" | "sha256" => crate::ops_quality::run(op, payload)
            .map_err(|code| {
                if code == "limit_exceeded" {
                    fail_with(code, "direction", Value::Str("input".into()))
                } else {
                    fail(code)
                }
            }),
        "core_info" => match payload {
            Value::Object(p) if p.is_empty() => Ok(Value::Object(vec![
                (
                    "core_version".to_string(),
                    Value::Str(CORE_VERSION.to_string()),
                ),
                ("schema_version".to_string(), Value::Int(SCHEMA_VERSION)),
            ])),
            _ => Err(fail("invalid_payload")),
        },
        "echo" => Ok(payload.clone()),
        "forecast_pipeline" => {
            crate::ops_forecast_pipeline::run(payload, limit).map_err(|code| Failure {
                code,
                message_key: Some(format!("core.forecast.{code}")),
                params: Vec::new(),
            })
        }
        "forecast_task" | "forecast_facts" => {
            crate::ops_forecast::run(op, payload).map_err(|code| Failure {
                code,
                message_key: Some(format!("core.forecast.{code}")),
                params: Vec::new(),
            })
        }
        #[cfg(any(test, feature = "test-ops"))]
        "test_panic" => panic!("test_panic: проверка границы"),
        #[cfg(any(test, feature = "test-ops"))]
        "test_bad_int" => Ok(Value::Int(MAX_UNSAFE)),
        #[cfg(any(test, feature = "test-ops"))]
        "test_big" => match payload {
            // Ответ заданного размера: проверка лимита выхода.
            Value::Object(p) => match take(p, "bytes") {
                Some(Value::Int(n)) if (0..=64 * 1024 * 1024).contains(n) => {
                    Ok(Value::Str("a".repeat(*n as usize)))
                }
                _ => Err(fail("invalid_payload")),
            },
            _ => Err(fail("invalid_payload")),
        },
        _ => Err(fail("unsupported_op")),
    }
}

/// Один вызов: запрос → канонический ответ.
pub fn handle(input: &[u8], limit: usize) -> Result<Vec<u8>, HandleError> {
    if input.len() > limit {
        return Err(HandleError::InputTooLarge);
    }
    let response = match run(input, limit) {
        Ok(result) => ok_envelope(result),
        Err(failure) => error_envelope(failure),
    };
    match codec::encode(&response, limit) {
        Ok(bytes) => Ok(bytes),
        // Выход выше лимита: вместо него — короткий отказ (хост проверяет ту же границу).
        Err(e) if e.kind == codec::CodecErrorKind::SizeLimit => {
            let refusal = error_envelope(fail_with(
                "limit_exceeded",
                "direction",
                Value::Str("output".to_string()),
            ));
            codec::encode(&refusal, limit).map_err(|_| HandleError::EncodeFailed)
        }
        Err(_) => Err(HandleError::EncodeFailed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unencodable_result_is_encode_failed() {
        // Q9: результат с целым вне ±(2^53−1) — ответа нет, а не неверный ответ.
        assert_eq!(
            handle(
                br#"{"abi":1,"schema":1,"op":"test_bad_int","payload":{}}"#,
                DEFAULT_LIMIT
            ),
            Err(HandleError::EncodeFailed)
        );
    }
}
