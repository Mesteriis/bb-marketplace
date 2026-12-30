//! ABI v1. Политику блокировки применяет quality_decide после проекции в GateFacts.
use crate::codec::Value as V;
use imperium_core::quality::{
    Catalog, I18N_RULES_VERSION, I18nFinding, I18nInput, Messages, check_i18n_bounded,
};
use std::collections::BTreeMap;

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "invalid_request";
const FORMAT: &str = "i18n_catalog_format";

fn fields(v: &V, count: usize) -> Result<&[(String, V)]> {
    match v {
        V::Object(o) if o.len() == count => Ok(o),
        _ => Err(INVALID),
    }
}
fn get<'a>(o: &'a [(String, V)], key: &str) -> Result<&'a V> {
    o.iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v)
        .ok_or(INVALID)
}
fn locale(s: &str) -> Result<String> {
    if s.is_empty() || s.contains([';', '\0']) {
        return Err(INVALID);
    }
    Ok(s.into())
}
fn tag(v: &V) -> Result<String> {
    match v {
        V::Str(s) => locale(s),
        _ => Err(INVALID),
    }
}
fn tags(v: &V) -> Result<Vec<String>> {
    let V::Array(list) = v else {
        return Err(INVALID);
    };
    list.iter().map(tag).collect()
}
fn by_locale<T>(v: &V, read: fn(&V) -> Result<T>) -> Result<BTreeMap<String, T>> {
    let V::Object(o) = v else { return Err(INVALID) };
    o.iter().map(|(k, v)| Ok((locale(k)?, read(v)?))).collect()
}
// ADR-0013 §3: произвольные ключи сообщений передаются значениями
// в парах [ключ, текст]. Старые плоские объекты также принимаются.
fn messages(v: &V) -> Result<Messages> {
    let mut out = Messages::new();
    match v {
        V::Object(o) => {
            for (k, v) in o {
                insert(&mut out, k, v)?;
            }
        }
        V::Array(pairs) => {
            for pair in pairs {
                let V::Array(items) = pair else {
                    return Err(FORMAT);
                };
                let [V::Str(k), v] = items.as_slice() else {
                    return Err(FORMAT);
                };
                insert(&mut out, k, v)?;
            }
        }
        _ => return Err(FORMAT),
    }
    Ok(out)
}
fn insert(out: &mut Messages, k: &str, v: &V) -> Result<()> {
    let V::Str(text) = v else { return Err(FORMAT) };
    if k.contains('\0') || out.insert(k.into(), text.clone()).is_some() {
        return Err(FORMAT);
    }
    Ok(())
}
fn finding(f: I18nFinding) -> V {
    V::Object(vec![
        ("kind".into(), V::Str(f.kind().into())),
        ("rule".into(), V::Str(f.rule.as_str().into())),
        ("id".into(), V::Str(f.id)),
        ("path".into(), V::Str(f.path)),
        ("locale".into(), V::Str(f.locale)),
        ("evidence".into(), V::Str(f.evidence)),
    ])
}
pub fn run(v: &V, limit: usize) -> Result<V> {
    let o = fields(v, 5)?;
    let source = fields(get(o, "source")?, 2)?;
    let input = I18nInput {
        source: Catalog {
            locale: tag(get(source, "locale")?)?,
            messages: messages(get(source, "messages")?)?,
        },
        locales: by_locale(get(o, "locales")?, messages)?,
        required_locales: tags(get(o, "required_locales")?)?,
        fallbacks: by_locale(get(o, "fallbacks")?, tags)?,
        source_locale: tag(get(o, "source_locale")?)?,
    };
    let findings = check_i18n_bounded(&input, limit)
        .ok_or("limit_exceeded")?
        .into_iter()
        .map(finding)
        .collect();
    Ok(V::Object(vec![
        (
            "i18n_rules_version".into(),
            V::Str(I18N_RULES_VERSION.into()),
        ),
        ("findings".into(), V::Array(findings)),
    ]))
}

#[cfg(test)]
mod tests {
    use crate::dispatch::{DEFAULT_LIMIT, handle};

    const LABELS: &str =
        r#"[["password","Password"],["token","Token"],["secret","Secret"],["apiKey","API key"]]"#;
    const RU: &str =
        r#"[["password","Пароль"],["token","Токен"],["secret","Секрет"],["apiKey","Ключ API"]]"#;

    fn request(src: &str, ru: &str, policy: &str, extra: &str) -> String {
        format!(
            r#"{{"abi":1,"schema":1,"op":"quality_i18n","payload":{{"source":{{"locale":"en","messages":{src}}},"locales":{{"ru":{ru}}},"required_locales":["ru"],"fallbacks":{{}},"source_locale":"{policy}"{extra}}}}}"#
        )
    }
    fn native(q: &str) -> String {
        String::from_utf8(handle(q.as_bytes(), DEFAULT_LIMIT).unwrap()).unwrap()
    }
    #[test]
    fn strict_envelope_and_source_policy() {
        let ok = native(&request("{}", "{}", "en", ""));
        assert_eq!(
            ok,
            r#"{"abi":1,"ok":true,"result":{"findings":[],"i18n_rules_version":"3"},"schema":1}"#
        );
        let mismatch = native(&request("{}", "{}", "ru", ""));
        assert!(
            mismatch.contains(r#""rule":"i18n_source_locale_mismatch""#),
            "{mismatch}"
        );
        let unknown = native(&request("{}", "{}", "en", r#","extra":false"#));
        assert!(unknown.contains(r#""code":"invalid_request""#), "{unknown}");
    }
    #[test]
    fn message_keys_as_data() {
        assert_eq!(
            native(&request(LABELS, RU, "en", "")),
            r#"{"abi":1,"ok":true,"result":{"findings":[],"i18n_rules_version":"3"},"schema":1}"#
        );
        let missing = native(&request(r#"[["password","Password"]]"#, "[]", "en", ""));
        for part in [
            r#""path":"password""#,
            r#""rule":"i18n_missing_key""#,
            r#""id":"811db85b5591fc4936c3fe31faa60d89""#,
        ] {
            assert!(missing.contains(part), "{missing}");
        }
        for bad in [
            r#"[["a","x"],["a","y"]]"#,
            r#"[["a"]]"#,
            r#"[["a",{}]]"#,
            r#"[[1,"v"]]"#,
        ] {
            assert!(
                native(&request("{}", bad, "en", "")).contains(r#""code":"i18n_catalog_format""#)
            );
        }
        assert!(
            native(&request("{}", "{}", "en", r#","password":"label""#))
                .contains(r#""code":"forbidden_key""#)
        );
    }
    #[test]
    fn native_wasm_bytes() {
        let en = r#"{"total":"Total {amount, number}","items":"{count, plural, one {# item} other {# items}}","save":"Save"}"#;
        let ru = r#"{"total":"Итого {amount, number}","items":"{count, plural, one {# шт} few {# шт} many {# шт} other {# шт}}","save":"Сохранить"}"#;
        let broken = r#"{"total":"Итого {sum, number}","items":"{count, plural, one {# шт} few {# шт} many {# шт} other {# шт}}"}"#;
        let mut corpus = vec![
            request(en, ru, "en", ""),
            request(en, broken, "en", ""),
            request(LABELS, RU, "en", ""),
            request(LABELS, "[]", "en", ""),
            request("{}", "{}", "ru", ""),
            request("{}", "{}", "en", r#","extra":false"#),
            request("{}", "[[1,2]]", "en", ""),
            request("{}", "{}", "en", r#","token":"x""#),
        ];
        let mut probe = |q: String, want: &str| {
            let response = native(&q);
            assert!(!response.contains("TESTMARK"));
            assert!(response.contains(want), "{response}");
            corpus.push(q);
        };
        for key in [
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
            "API-Key",
        ] {
            let obj = format!(r#"{{"{key}":"TESTMARK"}}"#);
            probe(request(&obj, "[]", "en", ""), r#""code":"forbidden_key""#);
        }
        probe(
            request("[]", r#"[["a.b",{"password":"TESTMARK"}]]"#, "en", ""),
            r#""code":"forbidden_key""#,
        );
        for text in ["Bearer TESTMARK", "", r"\t\n\u0000"] {
            let labels = format!(
                r#"[["password","{text}"],["token","{text}"],["secret","{text}"],["apiKey","{text}"],["auth.form.token","{text}"]]"#
            );
            probe(
                request(&labels, &labels, "en", ""),
                r#""findings":[],"i18n_rules_version":"3""#,
            );
        }
        for bad in [
            r#"[["a","TESTMARK"],["a","b"]]"#,
            r#"[["a","TESTMARK","b"]]"#,
            r#"[["a\u0000","TESTMARK"]]"#,
            r#"[["a",{"b":"TESTMARK"}]]"#,
        ] {
            probe(
                request(bad, "[]", "en", ""),
                r#""code":"i18n_catalog_format""#,
            );
        }
        probe(
            request("[]", "[]", "en", "").replace(
                r#""source_locale":"en""#,
                r#""source_locale":[["a","TESTMARK"]]"#,
            ),
            r#""code":"invalid_request""#,
        );
        let message = |v: &str| format!(r#"[["a.b","{v}"]]"#);
        probe(
            request(
                &message("ok"),
                &message("TESTMARK"),
                "en",
                r#","extra":true"#,
            ),
            r#""code":"invalid_request""#,
        );
        for (src, ru, want) in [
            ("ok", "TESTMARK", r#""findings":[]"#),
            ("ok", "TESTMARK {", r#""rule":"i18n_syntax""#),
            ("{TESTMARK}", "{m}", r#""rule":"i18n_placeholder_name""#),
            ("{n}", "{TESTMARK}", r#""rule":"i18n_placeholder_name""#),
            (
                "{TESTMARK}",
                "{TESTMARK, number}",
                r#""rule":"i18n_placeholder_type""#,
            ),
            (
                "{TESTMARK, plural, one {x} other {x}}",
                "{TESTMARK, plural, one {x} many {x} other {x}}",
                r#""rule":"i18n_plural_category""#,
            ),
        ] {
            probe(request(&message(src), &message(ru), "en", ""), want);
        }
        // Реальный Wasm из того же дерева, без повторного кодирования ответов.
        let wasm = std::process::Command::new("node")
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../../.."))
            .args([
                "--input-type=module",
                "-e",
                r#"
            import {buildCoreWasm,loadRawHost} from "./tests/support/rust-artifact.ts";
            const host=await loadRawHost(buildCoreWasm().bytes);
            for (const q of process.argv.slice(1)) {
              const {status,output}=host.call(Buffer.from(q));
              if(status!==0) throw Error(String(status));
              process.stdout.write(output);
              process.stdout.write("\n");
            }
          "#,
            ])
            .args(&corpus)
            .output()
            .unwrap();
        assert!(
            wasm.status.success(),
            "{}",
            String::from_utf8_lossy(&wasm.stderr)
        );
        let expected = corpus.iter().map(|q| native(q) + "\n").collect::<String>();
        assert_eq!(wasm.stdout, expected.as_bytes());
    }
}
