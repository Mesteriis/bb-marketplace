//! PR-08. Плоские каталоги и подмножество ICU из T451 §13.
use super::{GateReasonCode as Code, finding_id};
use std::collections::{BTreeMap, BTreeSet};

pub const I18N_RULES_VERSION: &str = "3";
pub type Messages = BTreeMap<String, String>;
pub struct Catalog {
    pub locale: String,
    pub messages: Messages,
}
pub struct I18nInput {
    pub source: Catalog,
    pub locales: BTreeMap<String, Messages>,
    pub required_locales: Vec<String>,
    pub fallbacks: BTreeMap<String, Vec<String>>,
    pub source_locale: String,
}
#[derive(Debug, PartialEq, Eq)]
pub struct I18nFinding {
    pub id: String,
    pub rule: Code,
    pub path: String,
    pub locale: String,
    pub evidence: String,
}
impl I18nFinding {
    pub fn kind(&self) -> &'static str {
        if self.rule == Code::I18nFallbackUsed {
            "info"
        } else {
            "violation"
        }
    }
}
struct Key<'a> {
    locale: &'a str,
    path: &'a str,
}
impl Key<'_> {
    fn issue(&self, rule: Code, placeholder: Option<&str>, detail: &str) -> I18nFinding {
        let mut discriminator = format!("key={};locale={}", self.path, self.locale);
        let mut evidence = format!("locale={}; key={}", self.locale, self.path);
        if let Some(name) = placeholder {
            discriminator.push_str(&format!(";placeholder={name}"));
            // ADR-0013 §3: имя из текста участвует только в идентификаторе.
        }
        evidence.push_str(detail);
        I18nFinding {
            id: finding_id("i18n", rule.as_str(), self.path, "", &discriminator),
            rule,
            path: self.path.into(),
            locale: self.locale.into(),
            evidence,
        }
    }
    fn missing(
        &self,
        input: &I18nInput,
        source: Option<&Pattern<'_>>,
        out: &mut Output,
    ) -> Option<()> {
        let fallback = input
            .fallbacks
            .get(self.locale)
            .into_iter()
            .flatten()
            .find_map(|locale| Some((locale, input.locales.get(locale)?.get(self.path)?)));
        let Some((locale, text)) = fallback else {
            return out.push(self.issue(Code::I18nMissingKey, None, ""));
        };
        out.push(self.issue(
            Code::I18nFallbackUsed,
            None,
            &format!("; fallback={locale}"),
        ))?;
        Key {
            locale,
            path: self.path,
        }
        .compare(source, text, out)
    }

    fn compare(&self, source: Option<&Pattern<'_>>, text: &str, out: &mut Output) -> Option<()> {
        let Some(actual) = parse(text) else {
            return out.push(self.issue(Code::I18nSyntax, None, ""));
        };
        if let Some(rule) = source.and_then(|expected| placeholder_error(expected, &actual)) {
            return out.push(self.issue(rule, None, ""));
        }
        self.plural_forms(&actual, out)
    }

    fn plural_forms(&self, actual: &Pattern<'_>, out: &mut Output) -> Option<()> {
        let mut missing = BTreeMap::<_, BTreeSet<_>>::new();
        for &(name, ordinal, ref labels) in &actual.plurals {
            for category in categories(self.locale, ordinal) {
                if !labels.contains(category) {
                    missing.entry(name).or_default().insert(*category);
                }
            }
        }
        for (name, set) in missing {
            let list = set.into_iter().collect::<Vec<_>>().join(",");
            out.push(self.issue(
                Code::I18nPluralCategory,
                Some(name),
                &format!("; missing={list}"),
            ))?;
        }
        Some(())
    }
}

fn placeholder_error(expected: &Pattern<'_>, actual: &Pattern<'_>) -> Option<Code> {
    if !expected.types.keys().eq(actual.types.keys()) {
        return Some(Code::I18nPlaceholderName);
    }
    (expected.types != actual.types).then_some(Code::I18nPlaceholderType)
}

fn source_patterns<'a>(
    source: &'a Catalog,
    out: &mut Output,
) -> Option<BTreeMap<&'a str, Option<Pattern<'a>>>> {
    let mut patterns = BTreeMap::new();
    for (path, text) in &source.messages {
        let key = Key {
            locale: &source.locale,
            path,
        };
        let pattern = parse(text);
        if let Some(actual) = &pattern {
            key.plural_forms(actual, out)?;
        } else {
            out.push(key.issue(Code::I18nSyntax, None, ""))?;
        }
        patterns.insert(path.as_str(), pattern);
    }
    Some(patterns)
}

// Нижняя граница размера результата. Точный размер проверяет кодек.
// Прерываем произведение локалей и ключей до выделения всего ответа.
struct Output {
    items: Vec<I18nFinding>,
    seen: BTreeSet<String>,
    remaining: Option<usize>,
}
impl Output {
    fn push(&mut self, f: I18nFinding) -> Option<()> {
        if self.seen.contains(&f.id) {
            return Some(());
        }
        if let Some(left) = &mut self.remaining {
            *left =
                left.checked_sub(f.id.len() + f.path.len() + f.locale.len() + f.evidence.len())?;
        }
        self.seen.insert(f.id.clone());
        self.items.push(f);
        Some(())
    }
}

pub fn check_i18n(input: &I18nInput) -> Vec<I18nFinding> {
    let mut out = Output {
        items: Vec::new(),
        seen: BTreeSet::new(),
        remaining: None,
    };
    let _ = collect(input, &mut out);
    out.items
}
pub fn check_i18n_bounded(input: &I18nInput, limit: usize) -> Option<Vec<I18nFinding>> {
    let mut out = Output {
        items: Vec::new(),
        seen: BTreeSet::new(),
        remaining: Some(limit),
    };
    collect(input, &mut out)?;
    Some(out.items)
}
fn collect(input: &I18nInput, out: &mut Output) -> Option<()> {
    let source = &input.source;
    if source.locale != input.source_locale {
        out.push(
            Key {
                locale: &source.locale,
                path: "source.locale",
            }
            .issue(Code::I18nSourceLocaleMismatch, None, ""),
        )?;
    }
    let patterns = source_patterns(source, out)?;
    let empty = Messages::new();
    let mut seen = BTreeSet::new();
    for locale in &input.required_locales {
        if locale == &source.locale || !seen.insert(locale) {
            continue;
        }
        let translations = input.locales.get(locale).unwrap_or(&empty);
        for (&path, source) in &patterns {
            let key = Key { locale, path };
            match translations.get(path) {
                None => key.missing(input, source.as_ref(), out),
                Some(value) => key.compare(source.as_ref(), value, out),
            }?;
        }
        for path in translations
            .keys()
            .filter(|k| !source.messages.contains_key(*k))
        {
            out.push(Key { locale, path }.issue(Code::I18nExtraKey, None, ""))?;
        }
    }
    Some(())
}

// CLDR для локалей PR-08, регион не меняет набор категорий.
fn categories(locale: &str, ordinal: bool) -> &'static [&'static str] {
    let lang = locale.split('-').next().unwrap_or_default();
    match (lang.to_ascii_lowercase().as_str(), ordinal) {
        ("ru", false) => &["one", "few", "many", "other"],
        ("en", true) => &["one", "two", "few", "other"],
        ("en" | "de", false) => &["one", "other"],
        _ => &["other"],
    }
}

#[derive(Default)]
struct Pattern<'a> {
    types: BTreeMap<&'a str, BTreeSet<&'a str>>,
    plurals: Vec<(&'a str, bool, BTreeSet<&'a str>)>,
}
impl<'a> Pattern<'a> {
    fn record(&mut self, name: &'a str, ty: &'a str) -> Option<()> {
        if name.is_empty() || ty.is_empty() {
            return None;
        }
        self.types.entry(name).or_default().insert(ty);
        Some(())
    }
}
fn parse(mut text: &str) -> Option<Pattern<'_>> {
    let mut pattern = Pattern::default();
    message(&mut text, &mut pattern, 0)?;
    Some(pattern)
}
fn message<'a>(rest: &mut &'a str, p: &mut Pattern<'a>, depth: u8) -> Option<()> {
    if depth > 64 {
        return None;
    }
    while let Some(pos) = rest.find(['{', '}']) {
        let brace = rest.as_bytes()[pos];
        *rest = &rest[pos + 1..];
        if brace == b'}' {
            return (depth > 0).then_some(());
        }
        argument(rest, p, depth)?;
    }
    (depth == 0).then_some(())
}
fn token<'a>(rest: &mut &'a str) -> Option<(&'a str, u8)> {
    let pos = rest.find(['{', '}', ','])?;
    let part = rest[..pos].trim();
    let sep = rest.as_bytes()[pos];
    *rest = &rest[pos + 1..];
    Some((part, sep))
}
// D334: когнитивная сложность 12 на Rust 1.98.0 — известный долг.
#[allow(clippy::cognitive_complexity)]
fn argument<'a>(rest: &mut &'a str, p: &mut Pattern<'a>, depth: u8) -> Option<()> {
    if let Some(inner) = rest.strip_prefix('{') {
        let (name, tail) = inner.split_once("}}")?;
        if name.contains(['{', '}', ',']) {
            return None;
        }
        *rest = tail;
        return p.record(name.trim(), "plain");
    }
    let (name, sep) = token(rest)?;
    match sep {
        b'}' => return p.record(name, "plain"),
        b',' => (),
        _ => return None,
    }
    let (ty, sep) = token(rest)?;
    p.record(name, ty)?;
    if !matches!(ty, "plural" | "selectordinal" | "select") {
        if sep == b',' {
            // Стиль простого формата не меняет тип аргумента.
            let (style, tail) = rest.split_once('}')?;
            if style.trim().is_empty() || style.contains('{') {
                return None;
            }
            *rest = tail;
            return Some(());
        }
        return (sep == b'}').then_some(());
    }
    if sep != b',' {
        return None;
    }
    let mut labels = BTreeSet::new();
    loop {
        let (label, sep) = token(rest)?;
        match sep {
            b'}' if label.is_empty() && !labels.is_empty() => break,
            b'{' if !label.is_empty() && labels.insert(label) => message(rest, p, depth + 1)?,
            _ => return None,
        }
    }
    if ty != "select" {
        p.plurals.push((name, ty == "selectordinal", labels))
    }
    Some(())
}
