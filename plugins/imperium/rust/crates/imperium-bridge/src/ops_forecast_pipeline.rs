//! Закрытая схема docs/architecture/forecast-pipeline.md. Только преобразование DTO.

use crate::codec::Value as V;
use imperium_core::forecast::pipeline::*;
use imperium_core::forecast::{Check, INVALID, LIMIT, MAX_MS};

struct Fields<'a>(&'a [(String, V)]);

impl<'a> Fields<'a> {
    fn new(value: &'a V, allowed: &[&str]) -> Check<Self> {
        match value {
            V::Object(pairs) if pairs.iter().all(|(key, _)| allowed.contains(&key.as_str())) => {
                Ok(Self(pairs))
            }
            _ => Err(INVALID),
        }
    }

    fn get(&self, key: &str) -> Option<&'a V> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    fn req<T>(&self, key: &str, read: impl FnOnce(&'a V) -> Check<T>) -> Check<T> {
        read(self.get(key).ok_or(INVALID)?)
    }

    fn opt<T>(&self, key: &str, read: impl FnOnce(&'a V) -> Check<T>) -> Check<Option<T>> {
        self.get(key).map(read).transpose()
    }

    fn flag(&self, key: &str) -> Check<bool> {
        match self.get(key) {
            None => Ok(false),
            Some(V::Bool(true)) => Ok(true),
            _ => Err(INVALID),
        }
    }
}

fn string(v: &V) -> Check<&str> {
    match v {
        V::Str(s) if !s.is_empty() => Ok(s),
        _ => Err(INVALID),
    }
}

fn ms(v: &V) -> Check<u64> {
    let s = string(v)?;
    if (s.starts_with('0') && s.len() > 1) || !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err(INVALID);
    }
    let n: u64 = s.parse().map_err(|_| LIMIT)?;
    if n > MAX_MS { Err(LIMIT) } else { Ok(n) }
}

fn nullable<T>(v: &V, read: impl FnOnce(&V) -> Check<T>) -> Check<Option<T>> {
    if v == &V::Null {
        Ok(None)
    } else {
        read(v).map(Some)
    }
}

fn integer(v: &V) -> Check<u64> {
    match v {
        V::Int(n) if *n >= 0 => Ok(*n as u64),
        _ => Err(INVALID),
    }
}

fn boolean(v: &V) -> Check<bool> {
    match v {
        V::Bool(b) => Ok(*b),
        _ => Err(INVALID),
    }
}

fn items(v: &V) -> Check<&[V]> {
    match v {
        V::Array(values) => Ok(values),
        _ => Err(INVALID),
    }
}

fn list<'a, T>(v: &'a V, limit: usize, read: impl FnMut(&'a V) -> Check<T>) -> Check<Vec<T>> {
    let values = items(v)?;
    if values.len() > limit {
        return Err(LIMIT);
    }
    values.iter().map(read).collect()
}

fn parse_gate(v: &V) -> Check<Gate<'_>> {
    let f = Fields::new(v, &["code", "until_ms", "conditional"])?;
    Ok(Gate {
        code: f.req("code", string)?,
        until: f.req("until_ms", |v| nullable(v, ms))?,
        conditional: f.flag("conditional")?,
    })
}

fn parse_estimate(v: &V) -> Check<Estimate> {
    let kind =
        Fields::new(v, &["kind", "triangle_ms", "hard", "samples_ms"])?.req("kind", string)?;
    match kind {
        "triangle" => {
            let f = Fields::new(v, &["kind", "triangle_ms", "hard"])?;
            let [a, c, b] = f.req("triangle_ms", items)? else {
                return Err(INVALID);
            };
            Ok(Estimate::Triangle(
                [ms(a)?, ms(c)?, ms(b)?],
                f.req("hard", boolean)?,
            ))
        }
        "history" => {
            let f = Fields::new(v, &["kind", "samples_ms"])?;
            Ok(Estimate::History(
                f.req("samples_ms", |v| list(v, HISTORY_LIMIT, ms))?,
            ))
        }
        _ => Err(INVALID),
    }
}

fn parse_role(v: &V) -> Check<Role> {
    Ok(match string(v)? {
        "author" => Role::Author,
        "review" => Role::Review,
        "test" => Role::Test,
        "check" => Role::Check,
        "finish" => Role::Finish,
        "summary" => Role::Summary,
        _ => return Err(INVALID),
    })
}

fn read_step(v: &V) -> Check<Step<'_>> {
    let f = Fields::new(
        v,
        &[
            "key", "role", "needs", "state", "spent_ms", "estimate", "fallback", "gate",
        ],
    )?;
    let running = match f.req("state", string)? {
        "ready" => false,
        "running" => true,
        _ => return Err(INVALID),
    };
    Ok(Step {
        key: f.req("key", string)?,
        role: f.req("role", parse_role)?,
        needs: f.req("needs", |v| list(v, STEPS_LIMIT, string))?,
        running,
        spent: f.req("spent_ms", |v| nullable(v, ms))?,
        estimate: f.req("estimate", |v| {
            if v == &V::Null {
                Ok(None)
            } else {
                parse_estimate(v).map(Some)
            }
        })?,
        fallback: f.opt("fallback", parse_estimate)?,
        gate: f.opt("gate", parse_gate)?,
    })
}

fn read_card(v: &V) -> Check<Card<'_>> {
    let f = Fields::new(
        v,
        &[
            "id",
            "campaign",
            "stage_key",
            "plan_order",
            "created_ms",
            "after",
            "steps",
            "required",
            "visible",
            "actual_ms",
            "cancelled",
        ],
    )?;
    Ok(Card {
        id: f.req("id", string)?,
        campaign: f.opt("campaign", string)?,
        stage: f.req("stage_key", string)?,
        order: f.req("plan_order", integer)?,
        created: f.req("created_ms", ms)?,
        after: f.req("after", |v| list(v, EDGES_LIMIT, string))?,
        steps: f.req("steps", |v| list(v, STEPS_LIMIT, read_step))?,
        required: f.req("required", boolean)?,
        visible: f.req("visible", boolean)?,
        actual: f.opt("actual_ms", ms)?,
        cancelled: f.flag("cancelled")?,
    })
}

fn read_pool(v: &V) -> Check<Pool<'_>> {
    let f = Fields::new(v, &["id", "capacity", "held_until_ms"])?;
    Ok(Pool {
        id: f.req("id", string)?,
        capacity: f.req("capacity", |v| nullable(v, integer))?,
        held_until: f.req("held_until_ms", |v| {
            list(v, STEPS_LIMIT, |v| nullable(v, ms))
        })?,
    })
}

fn read_turn(v: &V) -> Check<(u64, u64)> {
    let [at, order] = items(v)? else {
        return Err(INVALID);
    };
    Ok((ms(at)?, integer(order)?))
}

fn read_campaign(v: &V) -> Check<Campaign<'_>> {
    let f = Fields::new(v, &["id", "started_ms", "last_author", "last_review"])?;
    Ok(Campaign {
        id: f.req("id", string)?,
        started: f.req("started_ms", ms)?,
        author: f.opt("last_author", read_turn)?,
        review: f.opt("last_review", read_turn)?,
    })
}

fn read_scenario(v: &V) -> Check<Scenario<'_>> {
    let f = Fields::new(v, &["id", "weight", "durations"])?;
    let durations = f.req("durations", |v| {
        list(v, STEPS_LIMIT, |row| {
            let [card, step, remaining] = items(row)? else {
                return Err(INVALID);
            };
            Ok((string(card)?, string(step)?, nullable(remaining, ms)?))
        })
    })?;
    Ok(Scenario {
        id: f.req("id", string)?,
        weight: f.req("weight", integer)?,
        durations,
    })
}

fn read_input(v: &V) -> Check<Input<'_>> {
    let f = Fields::new(
        v,
        &[
            "v",
            "as_of_ms",
            "focus_campaign",
            "campaigns",
            "horizon_ms",
            "cards",
            "pools",
            "gate",
            "ready_actual_ms",
            "stopped",
            "scenarios",
            "explain_cards",
        ],
    )?;
    if f.req("v", integer)? != 1 {
        return Err("unsupported_version");
    }
    Ok(Input {
        as_of: f.req("as_of_ms", ms)?,
        focus_campaign: f.opt("focus_campaign", string)?,
        campaigns: f
            .opt("campaigns", |v| list(v, CARDS_LIMIT, read_campaign))?
            .unwrap_or_default(),
        horizon: f.req("horizon_ms", ms)?,
        cards: f.req("cards", |v| list(v, CARDS_LIMIT, read_card))?,
        pools: f.req("pools", |v| list(v, STEPS_LIMIT, read_pool))?,
        gate: f.opt("gate", parse_gate)?,
        ready_actual: f.opt("ready_actual_ms", ms)?,
        stopped: f.flag("stopped")?,
        scenarios: f
            .opt("scenarios", |v| {
                let scenarios = list(v, SCENARIO_LIMIT, read_scenario)?;
                if scenarios.is_empty() {
                    Err(INVALID)
                } else {
                    Ok(scenarios)
                }
            })?
            .unwrap_or_default(),
        explain_cards: f
            .opt("explain_cards", |v| list(v, CARDS_LIMIT, string))?
            .unwrap_or_default(),
    })
}

fn obj(entries: impl IntoIterator<Item = (&'static str, V)>) -> V {
    V::Object(
        entries
            .into_iter()
            .map(|(key, value)| (key.into(), value))
            .collect(),
    )
}

fn text(s: &str) -> V {
    V::Str(s.into())
}
fn time(ms: u64) -> V {
    V::Str(ms.to_string())
}

fn reason(r: Reason) -> V {
    obj([
        ("code", Some(text(r.code))),
        ("card_id", r.card.map(text)),
        ("stage_key", r.stage.map(text)),
        ("step", r.step.map(text)),
        ("pool_id", r.pool.map(text)),
        ("until_ms", r.until.map(time)),
    ]
    .into_iter()
    .filter_map(|(k, v)| v.map(|value| (k, value))))
}

fn link(item: Link) -> V {
    let role = match item.role {
        Role::Author => "author",
        Role::Review => "review",
        Role::Test => "test",
        Role::Check => "check",
        Role::Finish => "finish",
        Role::Summary => "summary",
    };
    let fields = [
        ("card_id", text(item.card)),
        ("stage_key", text(item.stage)),
        ("step", text(item.step)),
        ("role", text(role)),
        ("start_ms", time(item.start)),
        ("finish_ms", time(item.finish)),
        ("source", text(item.source)),
        ("sample_count", V::Int(item.samples as i64)),
    ];
    obj(fields
        .into_iter()
        .chain(item.delay.map(|r| ("delay", reason(r)))))
}

fn position(p: Position) -> V {
    match p {
        Position::Value(ms, path) => obj([("status", text("value")), ("remaining_ms", time(ms))]
            .into_iter()
            .chain(path.map(|p| ("path", V::Array(p.into_iter().map(link).collect()))))),
        Position::Actual(at) => obj([("status", text("actual")), ("at_ms", time(at))]),
        Position::Gap(status, reasons) => {
            let tag = match status {
                Status::Unknown => "unknown",
                Status::Reestimate => "reestimate",
                Status::Beyond => "beyond",
                Status::Cancelled => "cancelled",
                Status::Stopped => "stopped",
            };
            obj([
                ("status", text(tag)),
                (
                    "reasons",
                    V::Array(reasons.into_iter().map(reason).collect()),
                ),
            ])
        }
    }
}

fn result(target: &str, f: Forecast) -> V {
    let [p50, p90] = f.positions.map(position);
    let fields = [
        ("target", text(target)),
        ("p50", p50),
        ("p90", p90),
        ("source", text(f.source)),
        ("sample_count", V::Int(f.samples as i64)),
        ("method", text(f.method)),
        (
            "assumptions",
            V::Array(f.assumptions.into_iter().map(text).collect()),
        ),
    ];
    obj(fields
        .into_iter()
        .chain(f.conditional.map(|(conditions, pair)| {
            let [p50, p90] = pair.map(position);
            (
                "conditional",
                obj([
                    (
                        "conditions",
                        V::Array(conditions.into_iter().map(reason).collect()),
                    ),
                    ("p50", p50),
                    ("p90", p90),
                ]),
            )
        })))
}

pub fn run(payload: &V, limit: usize) -> Check<V> {
    let mut input = read_input(payload)?;
    let (as_of, horizon) = (input.as_of, input.horizon);
    let output = forecast(&mut input, limit)?;
    let cards = output
        .cards
        .into_iter()
        .map(|(id, f)| obj([("card_id", text(id)), ("forecast", result("accepted", f))]))
        .collect();
    Ok(obj([
        ("v", V::Int(1)),
        ("as_of_ms", time(as_of)),
        ("horizon_ms", time(horizon)),
        ("ready", result("result_ready", output.ready)),
        ("cards", V::Array(cards)),
    ]))
}
