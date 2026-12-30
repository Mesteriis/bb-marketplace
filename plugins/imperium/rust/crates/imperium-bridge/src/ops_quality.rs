//! ABI v1, ADR-0014 §3.1а. Проверка формы до вызова чистого ядра.
use crate::codec::Value as V;
use imperium_core::quality::*;
use std::collections::BTreeMap;
type Result<T> = std::result::Result<T, &'static str>;
const UNSUPPORTED: &str = "unsupported_value";
const INVALID: &str = "invalid_request";
type Object = [(String, V)];

fn object<'a>(v: &'a V, keys: &str) -> Result<&'a Object> {
    let V::Object(o) = v else { return Err(INVALID) };
    if o.iter()
        .any(|(k, _)| !keys.split_ascii_whitespace().any(|s| s == k))
    {
        return Err(INVALID);
    }
    Ok(o)
}
fn get<'a>(o: &'a Object, k: &str) -> Result<&'a V> {
    o.iter().find(|p| p.0 == k).map(|p| &p.1).ok_or(INVALID)
}
fn string(v: &V) -> Result<&str> {
    match v {
        V::Str(s) if !s.is_empty() => Ok(s),
        _ => Err(INVALID),
    }
}
fn field<'a>(o: &'a Object, k: &str) -> Result<&'a str> {
    string(get(o, k)?)
}
fn flag(o: &Object, k: &str) -> Result<bool> {
    match get(o, k)? {
        V::Bool(b) => Ok(*b),
        _ => Err(INVALID),
    }
}
fn number(o: &Object, k: &str) -> Result<u64> {
    match get(o, k)? {
        V::Int(n) if *n >= 0 => Ok(*n as u64),
        _ => Err(INVALID),
    }
}
fn list<'a>(o: &'a Object, k: &str) -> Result<&'a [V]> {
    match get(o, k)? {
        V::Array(a) => Ok(a),
        _ => Err(INVALID),
    }
}
fn hex(s: &str, n: usize) -> Result<String> {
    if s.len() == n && s.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f')) {
        Ok(s.into())
    } else {
        Err(INVALID)
    }
}
fn commit(s: &str) -> Result<String> {
    hex(s, if s.len() == 40 { 40 } else { 64 })
}

fn sextet(b: u8) -> Result<u8> {
    Ok(match b {
        b'A'..=b'Z' => b - b'A',
        b'a'..=b'z' => b - b'a' + 26,
        b'0'..=b'9' => b - b'0' + 52,
        b'+' => 62,
        b'/' => 63,
        _ => return Err("invalid_argument"),
    })
}
fn binary(v: &V) -> Result<V> {
    let o = object(v, "bytes_base64")?;
    let V::Str(s) = get(o, "bytes_base64")? else {
        return Err("invalid_argument");
    };
    let body = s.trim_end_matches('=');
    let pad = s.len() - body.len();
    if !s.len().is_multiple_of(4) || pad > 2 {
        return Err("invalid_argument");
    }
    let len = s.len() / 4 * 3 - pad;
    if len > 8388608 {
        return Err("limit_exceeded");
    }
    let mut bytes = Vec::with_capacity(len);
    let (mut acc, mut bits) = (0u16, 0);
    for b in body.bytes() {
        acc = (acc << 6) | u16::from(sextet(b)?);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((acc >> bits) as u8);
        }
    }
    if acc & ((1 << bits) - 1) != 0 {
        return Err("invalid_argument");
    }
    Ok(V::Str(hex_digest(&bytes)))
}

fn profile_name(o: &Object) -> Result<&str> {
    match field(o, "profile")? {
        name @ ("static" | "architecture" | "i18n" | "performance" | "project-checks") => Ok(name),
        _ => Err(UNSUPPORTED),
    }
}
fn profile(o: &Object) -> Result<ProfileKey> {
    let name = profile_name(o)?;
    let id = match get(o, "id")? {
        V::Null => None,
        v => Some(string(v)?.to_owned()),
    };
    match name {
        "static" | "architecture" | "i18n" if id.is_none() => (),
        "performance" => (),
        "project-checks" if id.is_some() => (),
        _ => return Err(INVALID),
    }
    Ok((name.into(), id))
}
fn symbol(o: &Object) -> Result<SymbolKey> {
    Ok((
        field(o, "path")?.into(),
        field(o, "symbol")?.into(),
        field(o, "rule")?.into(),
    ))
}
fn base(v: &V) -> Result<Option<BaseMeasure>> {
    if matches!(v, V::Null) {
        return Ok(None);
    }
    let o = object(v, "base_commit rules_version profile symbols")?;
    if profile_name(o)? != "static" {
        return Err(INVALID);
    }
    let mut symbols = BTreeMap::new();
    for item in list(o, "symbols")? {
        let row = object(item, "path symbol rule value")?;
        if symbols
            .insert(symbol(row)?, number(row, "value")?)
            .is_some()
        {
            return Err(INVALID);
        }
    }
    Ok(Some(BaseMeasure {
        base_commit: commit(field(o, "base_commit")?)?,
        rules_version: field(o, "rules_version")?.into(),
        symbols,
    }))
}
fn finding(v: &V, name: &str) -> Result<Finding> {
    let o = object(
        v,
        "id rule kind path line symbol observed threshold in_base",
    )?;
    let id = hex(field(o, "id")?, 32)?;
    flag(o, "in_base")?;
    for k in ["path", "symbol"] {
        if get(o, k).is_ok() {
            field(o, k)?;
        }
    }
    for k in ["line", "observed", "threshold"] {
        if get(o, k).is_ok() {
            number(o, k)?;
        }
    }
    let rule = field(o, "rule")?;
    let kind = field(o, "kind")?;
    if !matches!(kind, "debt" | "info" | "violation") {
        return Err(UNSUPPORTED);
    }
    let evidence = if GateReasonCode::parse(rule).is_some_and(GateReasonCode::is_policy_change) {
        if kind != "violation" {
            return Err(INVALID);
        }
        Evidence::Violation(rule.into())
    } else if name == "static"
        && (rule.starts_with("max-") || get(o, "symbol").is_ok() || get(o, "threshold").is_ok())
    {
        Evidence::Metric {
            key: symbol(o)?,
            observed: number(o, "observed")?,
            threshold: number(o, "threshold")?,
        }
    } else {
        match kind {
            "info" => Evidence::Info,
            "debt" => Evidence::Debt,
            _ => Evidence::Violation(rule.into()),
        }
    };
    Ok(Finding { id, evidence })
}
fn observation(o: &Object, key: &ProfileKey) -> Result<Observation> {
    use Cause::*;
    let items = list(o, "findings")?;
    let cause = match get(o, "cause")? {
        V::Null => None,
        v => Some(Cause::parse(string(v)?).ok_or(UNSUPPORTED)?),
    };
    let state = field(o, "state")?;
    if !matches!(state, "ran" | "not_applicable" | "error" | "not_run") {
        return Err(UNSUPPORTED);
    }
    if key.0 == "performance" && key.1.is_none() && (state, cause) != ("not_run", Some(MissingData))
    {
        return Err(INVALID);
    }
    match (state, cause) {
        ("ran", None) => Ok(Observation::Ran(
            items
                .iter()
                .map(|v| finding(v, &key.0))
                .collect::<Result<_>>()?,
        )),
        ("not_applicable", None)
            if items.is_empty() && matches!(key.0.as_str(), "static" | "architecture" | "i18n") =>
        {
            Ok(Observation::NotApplicable)
        }
        (
            "not_run",
            Some(
                c @ (NoCapacityBeforeClaim
                | PermissionBeforeClaim
                | PermissionAfterClaim
                | MissingData),
            ),
        ) if items.is_empty() => Ok(Observation::Missing(c)),
        ("error", Some(c @ (LostAfterClaim | ProbeError | ProcessError))) if items.is_empty() => {
            Ok(Observation::Error(c))
        }
        _ => Err(INVALID),
    }
}
fn facts(v: &V) -> Result<GateFacts> {
    let o = object(
        v,
        "snapshot policy expected rules_version core_version env_fingerprint budget_sha256 profiles base_measure",
    )?;
    let snap = object(
        get(o, "snapshot")?,
        "base_commit candidate_commit snapshot_sha256 changed_paths",
    )?;
    for p in list(snap, "changed_paths")? {
        string(p)?;
    }
    let p = object(
        get(o, "policy")?,
        "revision sha256 mode profiles exclusions exceptions_now",
    )?;
    list(p, "exclusions")?;
    field(p, "exceptions_now")?;
    let exp = object(
        get(o, "expected")?,
        "base_commit policy_sha256 snapshot_sha256",
    )?;
    let input = Input {
        base_commit: commit(field(snap, "base_commit")?)?,
        candidate_commit: commit(field(snap, "candidate_commit")?)?,
        snapshot_sha256: hex(field(snap, "snapshot_sha256")?, 64)?,
        policy_revision: field(p, "revision")?.into(),
        policy_sha256: hex(field(p, "sha256")?, 64)?,
        env_fingerprint: field(o, "env_fingerprint")?.into(),
        budget_sha256: hex(field(o, "budget_sha256")?, 64)?,
        core_version: field(o, "core_version")?.into(),
        rules_version: field(o, "rules_version")?.into(),
    };
    let expected = Expected {
        base_commit: commit(field(exp, "base_commit")?)?,
        policy_sha256: hex(field(exp, "policy_sha256")?, 64)?,
        snapshot_sha256: hex(field(exp, "snapshot_sha256")?, 64)?,
    };
    let mut policy = BTreeMap::new();
    for row in list(p, "profiles")? {
        let r = object(row, "profile id required")?;
        if policy.insert(profile(r)?, flag(r, "required")?).is_some() {
            return Err(INVALID);
        }
    }
    if policy.contains_key(&("performance".into(), None))
        && policy
            .keys()
            .any(|(name, id)| name == "performance" && id.is_some())
    {
        return Err(INVALID);
    }
    let mut profiles = BTreeMap::new();
    for row in list(o, "profiles")? {
        let r = object(row, "profile id state cause findings")?;
        let key = profile(r)?;
        if !policy.contains_key(&key) {
            return Err(INVALID);
        }
        let obs = observation(r, &key)?;
        if profiles.insert(key, obs).is_some() {
            return Err(INVALID);
        }
    }
    let mode = Mode::parse(field(p, "mode")?).ok_or(UNSUPPORTED)?;
    if input.policy_sha256 == hex_digest_empty_policy()
        && (mode != Mode::Observe || policy.get(&("static".into(), None)) != Some(&true))
    {
        return Err(INVALID);
    }
    Ok(GateFacts {
        input,
        expected,
        mode,
        policy,
        profiles,
        base: base(get(o, "base_measure")?)?,
    })
}

fn strings(items: Vec<String>) -> V {
    V::Array(items.into_iter().map(V::Str).collect())
}
fn verdict(v: GateVerdict) -> V {
    V::Object(vec![
        ("status".into(), V::Str(v.status.as_str().into())),
        ("blocking".into(), V::Bool(v.blocking)),
        ("charge".into(), V::Int(v.charge.into())),
        ("deferred".into(), V::Bool(v.deferred)),
        ("gaps".into(), strings(v.gaps)),
        (
            "reasons".into(),
            strings(v.reasons.iter().map(|r| r.as_str().into()).collect()),
        ),
        ("finding_ids".into(), strings(v.finding_ids)),
        (
            "observed_violations".into(),
            V::Int(v.observed_violations as i64),
        ),
        (
            "error_fingerprint".into(),
            v.error_fingerprint.map_or(V::Null, V::Str),
        ),
        ("decision_id".into(), V::Str(v.decision_id)),
    ])
}
pub fn run(op: &str, v: &V) -> Result<V> {
    match op {
        "sha256" => binary(v),
        "quality_decide" => Ok(verdict(decide(&facts(v)?))),
        "quality_decision_id" => {
            let o = object(v, "input_id status blocking mode finding_ids")?;
            let ids = list(o, "finding_ids")?
                .iter()
                .map(|x| hex(string(x)?, 32))
                .collect::<Result<Vec<_>>>()?;
            Ok(V::Str(decision_id(
                &hex(field(o, "input_id")?, 64)?,
                Status::parse(field(o, "status")?).ok_or(UNSUPPORTED)?,
                flag(o, "blocking")?,
                Mode::parse(field(o, "mode")?).ok_or(UNSUPPORTED)?,
                &ids,
            )))
        }
        _ => Err(INVALID),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deterministic_abi_fuzz() {
        let valid=br#"{"abi":1,"schema":1,"op":"quality_decide","payload":{"snapshot":{"base_commit":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","candidate_commit":"cccccccccccccccccccccccccccccccccccccccc","snapshot_sha256":"5555555555555555555555555555555555555555555555555555555555555555","changed_paths":[]},"policy":{"revision":"1/0","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","mode":"strict","profiles":[{"profile":"static","id":null,"required":true}],"exclusions":[],"exceptions_now":"0"},"expected":{"base_commit":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","snapshot_sha256":"5555555555555555555555555555555555555555555555555555555555555555","policy_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"base_measure":null,"profiles":[{"profile":"static","id":null,"state":"ran","cause":null,"findings":[]}],"core_version":"1","rules_version":"1","env_fingerprint":"env1","budget_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}} "#;
        for seed in 1u32..=1000 {
            let mut x = seed;
            for i in 0..100 {
                x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                let mut bytes = valid.to_vec();
                if i != 0 {
                    bytes[x as usize % valid.len()] = (x >> 24) as u8;
                }
                let out = crate::dispatch::handle(&bytes, crate::dispatch::DEFAULT_LIMIT).unwrap();
                let v = crate::codec::decode(&out, out.len()).unwrap();
                let V::Object(o) = v else { panic!("envelope") };
                if flag(&o, "ok").unwrap() {
                    assert!(get(&o, "result").is_ok())
                } else {
                    assert_ne!(i, 0);
                    let err = object(get(&o, "error").unwrap(), "code message_key params").unwrap();
                    assert!(field(err, "code").is_ok());
                }
            }
        }
    }
}
