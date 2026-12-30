// PR-08 R30-11, T451 §13
use imperium_core::quality::*;
use std::collections::BTreeMap;

fn input(src: &str, dst: &str) -> I18nInput {
    I18nInput {
        source: Catalog {
            locale: "en".into(),
            messages: BTreeMap::from([("a.b".into(), src.into())]),
        },
        locales: BTreeMap::from([("ru".into(), BTreeMap::from([("a.b".into(), dst.into())]))]),
        required_locales: vec!["ru".into()],
        source_locale: "en".into(),
        fallbacks: BTreeMap::new(),
    }
}
fn rules(i: &I18nInput) -> Vec<&'static str> {
    check_i18n(i).iter().map(|f| f.rule.as_str()).collect()
}
#[test]
fn t451_acceptance() {
    let mut i = input("Save", "Сохранить");
    i.source.messages = BTreeMap::from([
        ("total".into(), "Total {amount, number}".into()),
        (
            "items".into(),
            "{count, plural, one {# item} other {# items}}".into(),
        ),
        ("save".into(), "Save".into()),
    ]);
    let good = BTreeMap::from([
        ("total".into(), "Итого {amount, number}".into()),
        (
            "items".into(),
            "{count, plural, one {# штука} few {# штуки} many {# штук} other {# штуки}}".into(),
        ),
        ("save".into(), "Сохранить".into()),
    ]);
    i.locales.insert("ru".into(), good.clone());
    assert!(check_i18n(&i).is_empty());
    i.locales.get_mut("ru").unwrap().remove("save");
    assert_eq!(rules(&i), ["i18n_missing_key"]);
    let f = &check_i18n(&i)[0];
    assert_eq!(f.evidence, "locale=ru; key=save");
    assert_eq!(f.kind(), "violation");
    i.fallbacks.insert("ru".into(), vec!["en".into()]);
    i.locales.insert("en".into(), i.source.messages.clone());
    assert_eq!(rules(&i), ["i18n_fallback_used"]);
    let f = &check_i18n(&i)[0];
    assert_eq!(f.kind(), "info");
    assert_eq!(f.evidence, "locale=ru; key=save; fallback=en");
    i.fallbacks.clear();
    i.locales
        .get_mut("ru")
        .unwrap()
        .insert("total".into(), "Итого {sum, number}".into());
    assert_eq!(rules(&i), ["i18n_missing_key", "i18n_placeholder_name"]);
    for (k, v, r) in [
        ("total", "Итого {sum, number}", "i18n_placeholder_name"),
        ("total", "Итого {amount}", "i18n_placeholder_type"),
        (
            "items",
            "{count, plural, one {#} many {#} other {#}}",
            "i18n_plural_category",
        ),
    ] {
        let mut m = good.clone();
        m.insert(k.into(), v.into());
        i.locales.insert("ru".into(), m);
        assert_eq!(rules(&i), [r]);
        let f = &check_i18n(&i)[0];
        assert_eq!(f.path, k);
        if k == "items" {
            assert!(f.evidence.contains("missing=few"));
        }
    }
    let m = i.locales.entry("ru".into()).or_default();
    *m = good;
    m.insert("save".into(), "Сохранить {".into());
    m.insert("extra".into(), "".into());
    assert_eq!(rules(&i), ["i18n_syntax", "i18n_extra_key"]);
}
#[test]
fn flat_keys_and_fallback_order() {
    let mut i = input("Hello", "Hallo");
    i.locales.clear();
    let f = check_i18n(&i);
    assert_eq!(rules(&i), ["i18n_missing_key"]);
    assert_eq!(f[0].path, "a.b");
    assert_eq!(f[0].locale, "ru");
    assert_eq!(f[0].id, "e7f137723ded31baedb457d2c3ec0308");
    i.required_locales = vec!["en".into(), "de-AT".into()];
    i.fallbacks
        .insert("de-AT".into(), vec!["de".into(), "en".into()]);
    i.locales.insert("de".into(), BTreeMap::new());
    assert_eq!(rules(&i), ["i18n_missing_key"]);
    i.locales.insert("en".into(), i.source.messages.clone());
    i.locales
        .get_mut("de")
        .unwrap()
        .insert("a.b".into(), "{".into());
    assert_eq!(rules(&i), ["i18n_fallback_used", "i18n_syntax"]);
    assert_eq!(
        check_i18n(&i)[0].evidence,
        "locale=de-AT; key=a.b; fallback=de"
    );
    i = input("a", "b");
    i.locales
        .insert("ru".into(), BTreeMap::from([("A.b".into(), "".into())]));
    assert_eq!(rules(&i), ["i18n_missing_key", "i18n_extra_key"]);
    i.locales.clear();
    i.source.messages.clear();
    assert!(rules(&i).is_empty());
    i.source_locale = "ru".into();
    assert_eq!(rules(&i), ["i18n_source_locale_mismatch"]);
}
#[test]
fn syntax_names_and_types() {
    for (a, b) in [
        ("Hello, {name}", "Привет, {name}"),
        ("{{имя}}", "{имя}"),
        (
            "{x, select, other {{n, plural, one {#} other {#}}}}",
            "{x, select, other {{n, plural, one {#} few {#} many {#} other {#}}}}",
        ),
    ] {
        assert!(rules(&input(a, b)).is_empty());
    }
    for b in [
        "}",
        "{{имя}",
        "{count, plural, one {x} other}",
        "{a, select, other {{}}",
        "{n, plural, }",
    ] {
        assert_eq!(rules(&input("a", b)), ["i18n_syntax"]);
    }
    assert_eq!(
        rules(&input("Hello, {name}", "Привет, {nam}")),
        ["i18n_placeholder_name"]
    );
    assert_eq!(
        rules(&input("{count}", "{count, number}")),
        ["i18n_placeholder_type"]
    );
}
#[test]
fn plural_id_and_ordinal() {
    let p = "{n, plural, one {x} other {y}}";
    let mut i = input(p, p);
    let f = check_i18n(&i);
    assert_eq!(f[0].id, "9fa8d5a31793a78a26c3a7c0ff808238");
    assert!(f[0].evidence.contains("missing=few,many"));
    let pair = format!("{p}{p}{{m, plural, other {{#}}}}");
    i = input(&pair, &pair);
    i.source.locale = "fr".into();
    i.source_locale = "fr".into();
    for l in ["ru-RU", "en", "zz"] {
        i.locales.insert(l.into(), i.locales["ru"].clone());
        i.required_locales.push(l.into());
    }
    let f = check_i18n(&i);
    assert_eq!(f, check_i18n(&i));
    assert_eq!(f.len(), 5);
    assert_eq!(
        f.iter()
            .map(|x| &x.id)
            .collect::<std::collections::BTreeSet<_>>()
            .len(),
        5
    );
    let o = "{n, selectordinal, other {#}}";
    i = input("{n, selectordinal, one {#} two {#} few {#} other {#}}", o);
    assert!(rules(&i).is_empty());
    i.source.locale = "ru".into();
    i.source_locale = "ru".into();
    i.required_locales = vec!["en".into()];
    for (v, want) in [
        (
            "{n, selectordinal, one {#} two {#} other {#}}",
            vec!["i18n_plural_category"],
        ),
        (
            "{n, selectordinal, one {#} two {#} few {#} other {#}}",
            vec![],
        ),
        (p, vec!["i18n_placeholder_type"]),
    ] {
        i.locales
            .insert("en".into(), BTreeMap::from([("a.b".into(), v.into())]));
        assert_eq!(rules(&i), want);
    }
    i.source.messages.insert(
        "a.b".into(),
        "{n, plural, one {x} few {x} many {x} other {y}}".into(),
    );
    assert!(rules(&i).is_empty());
}
#[test]
fn bounded_parser() {
    let deep = format!(
        "{}x{}",
        "{n, select, other {".repeat(10000),
        "}}".repeat(10000)
    );
    assert_eq!(rules(&input("", &deep)), ["i18n_syntax"]);
    let mut seed = 1u32;
    for _ in 0..10000 {
        let s: String = (0..32)
            .map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                ['{', '}', ',', ' ', 'я', 'a', '🍀', '#'][(seed >> 29) as usize]
            })
            .collect();
        check_i18n(&input(&s, &s));
    }
}

#[test]
fn output_limit_never_returns_partial_findings() {
    let mut i = input("A", "B");
    i.locales.clear();
    i.required_locales = vec!["ru".into(), "de".into()];
    assert!(check_i18n_bounded(&i, 1).is_none());
    assert_eq!(check_i18n_bounded(&i, 4096), Some(check_i18n(&i)));
}

#[test]
fn rules_version_for_shadow_comparison() {
    assert_eq!(I18N_RULES_VERSION, "3");
}

#[test]
fn repeated_roles_and_number_styles() {
    let plural = "{n, plural, one {{n} item} other {{n} items}}";
    for text in [
        plural,
        "{n, number, integer}",
        "{name} / {name}",
        "{n, number} ({n})",
    ] {
        let mut i = input(text, text);
        i.required_locales = vec!["de".into()];
        i.locales.insert("de".into(), i.locales["ru"].clone());
        assert!(rules(&i).is_empty(), "{text}");
    }
    assert!(rules(&input("{n, number, integer}", "{n, number}")).is_empty());
    assert_eq!(rules(&input(plural, plural)), ["i18n_plural_category"]);
    assert_eq!(
        rules(&input(
            plural,
            "{n, plural, one {{m} item} other {{n} items}}"
        )),
        ["i18n_placeholder_name"]
    );
    assert_eq!(
        rules(&input(
            plural,
            "{n, plural, one {{n, number} item} other {{n} items}}"
        )),
        ["i18n_placeholder_type"]
    );
    for bad in ["{n, number, }", "{n, number, integer", "{n, number, {x}}"] {
        assert_eq!(rules(&input("{n, number}", bad)), ["i18n_syntax"]);
    }
}

#[test]
fn t916_only_public_identifiers_in_evidence() {
    for (a, b, rule, want) in [
        (
            "{TESTMARK}",
            "{m}",
            "i18n_placeholder_name",
            "locale=ru; key=a.b",
        ),
        (
            "{n}",
            "{TESTMARK}",
            "i18n_placeholder_name",
            "locale=ru; key=a.b",
        ),
        (
            "{TESTMARK}",
            "{TESTMARK, number}",
            "i18n_placeholder_type",
            "locale=ru; key=a.b",
        ),
        (
            "{n, TESTMARK}",
            "{n}",
            "i18n_placeholder_type",
            "locale=ru; key=a.b",
        ),
        (
            "{TESTMARK, plural, one {x} other {x}}",
            "{TESTMARK, plural, one {x} many {x} other {x}}",
            "i18n_plural_category",
            "locale=ru; key=a.b; missing=few",
        ),
    ] {
        let findings = check_i18n(&input(a, b));
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].rule.as_str(), rule);
        assert_eq!(findings[0].evidence, want);
    }
    let mut mismatch = input("ok", "ok");
    mismatch.source_locale = "ru".into();
    assert_eq!(
        check_i18n(&mismatch)[0].evidence,
        "locale=en; key=source.locale"
    );
}

#[test]
fn fallback_is_checked_in_its_own_locale() {
    for (source, fallback, rule) in [
        ("Hi {name}", "Hallo {other}", "i18n_placeholder_name"),
        ("Hi {name}", "Hallo {", "i18n_syntax"),
        (
            "{n, plural, one {x} other {y}}",
            "{n, plural, other {y}}",
            "i18n_plural_category",
        ),
    ] {
        let mut i = input(source, "");
        i.locales.clear();
        i.locales.insert(
            "de".into(),
            BTreeMap::from([("a.b".into(), fallback.into())]),
        );
        i.fallbacks.insert("ru".into(), vec!["de".into()]);
        let findings = check_i18n(&i);
        let facts: Vec<_> = findings
            .iter()
            .map(|f| (f.locale.as_str(), f.rule.as_str()))
            .collect();
        assert_eq!(facts, [("ru", "i18n_fallback_used"), ("de", rule)]);
    }
}

#[test]
fn source_is_checked_with_or_without_a_translation() {
    for translation in [Some("Привет"), None] {
        let mut i = input("Hi {", translation.unwrap_or(""));
        if translation.is_none() {
            i.locales.clear();
        }
        let findings = check_i18n(&i);
        let facts: Vec<_> = findings
            .iter()
            .map(|f| (f.locale.as_str(), f.rule.as_str()))
            .collect();
        if translation.is_none() {
            assert_eq!(facts, [("en", "i18n_syntax"), ("ru", "i18n_missing_key")]);
        } else {
            assert_eq!(facts, [("en", "i18n_syntax")]);
        }
    }
    let mut i = input("{n, plural, other {y}}", "");
    i.locales.clear();
    let findings = check_i18n(&i);
    assert_eq!(findings[0].locale, "en");
    assert_eq!(findings[0].evidence, "locale=en; key=a.b; missing=one");
}
