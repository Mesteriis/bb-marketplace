//! Замер одного файла, ADR-0014b §4.
use crate::codec::Value as V;
use imperium_core::quality::{MeasuredSymbol, RULES_VERSION, measure_complexity};

pub const INPUT_LIMIT: usize = 4 * 1024 * 1024;
const INVALID: &str = "invalid_request";

fn text_field<'a>(fields: &'a [(String, V)], name: &str) -> Result<&'a str, &'static str> {
    match fields.iter().find(|(key, _)| key == name) {
        Some((_, V::Str(value))) => Ok(value),
        _ => Err(INVALID),
    }
}

fn object<const N: usize>(fields: [(&str, V); N]) -> V {
    V::Object(
        fields
            .into_iter()
            .map(|(key, value)| (key.into(), value))
            .collect(),
    )
}

fn symbol(value: MeasuredSymbol) -> V {
    object([
        ("id", V::Str(value.id)),
        ("name", V::Str(value.name)),
        ("line", V::Int(value.line as i64)),
        ("end_line", V::Int(value.end_line as i64)),
        ("complexity", V::Int(value.complexity as i64)),
    ])
}

pub fn run(payload: &V) -> Result<V, &'static str> {
    let V::Object(fields) = payload else {
        return Err(INVALID);
    };
    if fields.len() != 3 {
        return Err(INVALID);
    }
    let path = text_field(fields, "path")?;
    let text = text_field(fields, "text")?;
    let rules = text_field(fields, "rules_version")?;
    if path.is_empty() {
        return Err(INVALID);
    }
    if rules != RULES_VERSION {
        return Err("unsupported_value");
    }
    Ok(match measure_complexity(path, text) {
        Ok(symbols) => object([
            ("status", V::Str("measured".into())),
            (
                "symbols",
                V::Array(symbols.into_iter().map(symbol).collect()),
            ),
            ("gaps", V::Array(vec![])),
        ]),
        Err(reason) => object([
            ("status", V::Str("failed".into())),
            ("reason", V::Str(reason.into())),
            ("symbols", V::Array(vec![])),
            ("gaps", V::Array(vec![V::Str(path.into())])),
        ]),
    })
}
