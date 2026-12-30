use crate::codec::Value as V;
use imperium_core::quality::imports;

fn field<'a>(fields: &'a [(String, V)], name: &str) -> Option<&'a str> {
    fields.iter().find_map(|(key, value)| match value {
        V::Str(text) if key == name => Some(text.as_str()),
        _ => None,
    })
}

pub fn run(payload: &V) -> Result<V, &'static str> {
    let V::Object(fields) = payload else {
        return Err("invalid_request");
    };
    if fields.len() != 2 {
        return Err("invalid_request");
    }
    let path = field(fields, "path")
        .filter(|p| !p.is_empty())
        .ok_or("invalid_request")?;
    let text = field(fields, "text").ok_or("invalid_request")?;
    Ok(match imports(path, text) {
        Ok(result) => V::Object(vec![
            (
                "edges".into(),
                V::Array(
                    result
                        .edges
                        .into_iter()
                        .map(|edge| {
                            V::Object(vec![
                                ("specifier".into(), V::Str(edge.specifier)),
                                ("line".into(), V::Int(edge.line as i64)),
                                ("typeOnly".into(), V::Bool(edge.type_only)),
                            ])
                        })
                        .collect(),
                ),
            ),
            (
                "nonliteral".into(),
                V::Array(
                    result
                        .nonliteral
                        .into_iter()
                        .map(|line| V::Int(line as i64))
                        .collect(),
                ),
            ),
        ]),
        Err(reason) => V::Object(vec![("reason".into(), V::Str(reason.into()))]),
    })
}
