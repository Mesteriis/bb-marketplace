//! Names on the wire and on the server. A segment is `{"s": text}` or `{"u": [u16, ...]}`: the UTF-16 code units of a
//! name, which may hold a lone surrogate. The crate opens a name through `&str`, so a name with a lone surrogate is
//! shown by a listing exactly (the units are kept) but cannot be opened, renamed or removed: every operation on it
//! is refused before any request (decision of 2026-11-29 on ADR 0003 §2; a later crate patch needs no protocol change).
use crate::errors::HelperError;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Segment {
    Text(String),
    Units(Vec<u16>),
}

impl Segment {
    pub fn from_json(value: &Value) -> Result<Segment, HelperError> {
        let bad = || HelperError::new("invalid_name", None, "Invalid name");
        let object = value.as_object().ok_or_else(bad)?;
        if let Some(text) = object.get("s").and_then(Value::as_str) {
            return Ok(Segment::Text(text.to_string()));
        }
        let units = object.get("u").and_then(Value::as_array).ok_or_else(bad)?;
        let mut out = Vec::with_capacity(units.len());
        for unit in units {
            let n = unit.as_u64().filter(|n| *n <= 0xFFFF).ok_or_else(bad)?;
            out.push(n as u16);
        }
        Ok(Segment::Units(out))
    }

    /// The wire form of a listed name: text when the units are well formed, the units otherwise.
    pub fn from_units(units: &[u16]) -> Segment {
        match String::from_utf16(units) {
            Ok(text) => Segment::Text(text),
            Err(_) => Segment::Units(units.to_vec()),
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Segment::Text(text) => serde_json::json!({ "s": text }),
            Segment::Units(units) => serde_json::json!({ "u": units }),
        }
    }
}

fn check_text(text: &str) -> Result<(), HelperError> {
    let bad = text.is_empty() || text == "." || text == ".." || text.chars().any(|c| matches!(c, '/' | '\\' | '\0'))
        || text.encode_utf16().count() > 255;
    if bad { Err(HelperError::new("invalid_name", None, "Invalid name")) } else { Ok(()) }
}

/// The path below the share root, backslash separated, for the crate. A segment with a lone surrogate is refused
/// here, before any request leaves the helper.
pub fn rel_path(segments: &[Segment]) -> Result<String, HelperError> {
    let mut parts: Vec<String> = Vec::with_capacity(segments.len());
    for segment in segments {
        match segment {
            Segment::Text(text) => {
                check_text(text)?;
                parts.push(text.clone());
            }
            Segment::Units(units) => match String::from_utf16(units) {
                Ok(text) => {
                    check_text(&text)?;
                    parts.push(text);
                }
                Err(_) => {
                    return Err(HelperError::new("unsupported", Some("name_not_representable"), "The name cannot be used for this operation"));
                }
            },
        }
    }
    Ok(parts.join("\\"))
}

pub fn path_from_json(value: &Value) -> Result<Vec<Segment>, HelperError> {
    let array = value.as_array().ok_or_else(|| HelperError::new("invalid_path", None, "Invalid path"))?;
    array.iter().map(Segment::from_json).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn well_formed_units_become_text_and_a_lone_surrogate_stays_units() {
        assert_eq!(Segment::from_units(&[0x61, 0xD83D, 0xDE00]), Segment::Text("a😀".to_string()));
        assert_eq!(Segment::from_units(&[0x61, 0xD800, 0x62]), Segment::Units(vec![0x61, 0xD800, 0x62]));
        assert_eq!(Segment::from_units(&[0xDC00]).to_json(), json!({ "u": [0xDC00] }));
    }

    #[test]
    fn a_lone_surrogate_is_refused_before_any_request_and_neighbours_work() {
        let lone = Segment::Units(vec![0x61, 0xD800]);
        let err = rel_path(&[Segment::Text("dir".into()), lone]).unwrap_err();
        assert_eq!((err.code, err.reason), ("unsupported", Some("name_not_representable")));
        assert_eq!(rel_path(&[Segment::Text("dir".into()), Segment::Text("a😀".into())]).unwrap(), "dir\\a😀");
        assert_eq!(rel_path(&[]).unwrap(), "");
    }

    #[test]
    fn separators_dots_nul_and_long_names_are_invalid() {
        for bad in ["", ".", "..", "a/b", "a\\b", "a\0b"] {
            assert_eq!(rel_path(&[Segment::Text(bad.into())]).unwrap_err().code, "invalid_name", "{bad:?}");
        }
        assert_eq!(rel_path(&[Segment::Text("a".repeat(256))]).unwrap_err().code, "invalid_name");
        assert!(rel_path(&[Segment::Text("a".repeat(255))]).is_ok());
    }

    #[test]
    fn json_forms_parse_and_reject_garbage() {
        assert_eq!(Segment::from_json(&json!({ "s": "x" })).unwrap(), Segment::Text("x".into()));
        assert_eq!(Segment::from_json(&json!({ "u": [1, 65535] })).unwrap(), Segment::Units(vec![1, 65535]));
        assert!(Segment::from_json(&json!({ "u": [65536] })).is_err());
        assert!(Segment::from_json(&json!("x")).is_err());
        assert!(Segment::from_json(&json!({ "u": ["a"] })).is_err());
    }
}
