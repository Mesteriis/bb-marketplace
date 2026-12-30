use super::{Mode, Status, hex_digest};

#[derive(Clone, Debug)]
pub struct Input {
    pub base_commit: String,
    pub candidate_commit: String,
    pub snapshot_sha256: String,
    pub policy_revision: String,
    pub policy_sha256: String,
    pub env_fingerprint: String,
    pub budget_sha256: String,
    pub core_version: String,
    pub rules_version: String,
}

pub fn finding_id(
    profile: &str,
    rule: &str,
    path: &str,
    symbol: &str,
    discriminator: &str,
) -> String {
    hex_digest(
        [profile, rule, path, symbol, discriminator]
            .join("\0")
            .as_bytes(),
    )[..32]
        .into()
}

fn sorted(ids: &[String]) -> Vec<&str> {
    let mut ids: Vec<_> = ids.iter().map(String::as_str).collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}

pub fn error_fingerprint(ids: &[String]) -> String {
    hex_digest(sorted(ids).join("\n").as_bytes())
}

// JCS для фиксированных ASCII-ключей в порядке §3.3, строки без нормализации.
fn quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\0'..='\x1f' => out.push_str(&format!("\\u{:04x}", c as u32)),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}
fn digest(fields: &[(&str, String)]) -> String {
    let body = fields
        .iter()
        .map(|(key, value)| format!("\"{key}\":{value}"))
        .collect::<Vec<_>>()
        .join(",");
    hex_digest(format!("{{{body}}}").as_bytes())
}
pub fn input_id(i: &Input) -> String {
    digest(&[
        ("base_commit", quote(&i.base_commit)),
        ("budget_sha256", quote(&i.budget_sha256)),
        ("candidate_commit", quote(&i.candidate_commit)),
        ("core_version", quote(&i.core_version)),
        ("env_fingerprint", quote(&i.env_fingerprint)),
        ("policy_revision", quote(&i.policy_revision)),
        ("policy_sha256", quote(&i.policy_sha256)),
        ("rules_version", quote(&i.rules_version)),
        ("snapshot_sha256", quote(&i.snapshot_sha256)),
    ])
}
pub fn decision_id(
    input: &str,
    status: Status,
    blocking: bool,
    mode: Mode,
    ids: &[String],
) -> String {
    let list = sorted(ids)
        .into_iter()
        .map(quote)
        .collect::<Vec<_>>()
        .join(",");
    digest(&[
        ("blocking", blocking.to_string()),
        ("finding_ids", format!("[{list}]")),
        ("input_id", quote(input)),
        ("mode", quote(mode.as_str())),
        ("status", quote(status.as_str())),
    ])
}
