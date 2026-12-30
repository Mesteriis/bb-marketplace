//! Закрытая схема forecast-wire-v1 и преобразование DTO на границе ABI.
use crate::codec::{self, Value as V};
use imperium_core::forecast::*;
use std::collections::{BTreeMap, BTreeSet};
const BAD: &str = "invalid_request";
const EST: &str = "invalid_estimate";
const OTHER: &str = "unsupported_value";

trait Field {
    fn f(&self, name: &str) -> &V;
    fn list(&self) -> &[V];
    fn s(&self) -> &str;
    fn n(&self) -> u64;
    fn opt(&self) -> Option<&V>;
    fn key(&self) -> Key<'_>;
    fn stamp(&self) -> Stamp;
}
impl Field for V {
    fn f(&self, name: &str) -> &V {
        if let V::Object(fields) = self
            && let Some((_, value)) = fields.iter().find(|f| f.0 == name)
        {
            return value;
        }
        &V::Null
    }
    fn list(&self) -> &[V] {
        if let V::Array(a) = self { a } else { &[] }
    }
    fn s(&self) -> &str {
        if let V::Str(s) = self { s } else { "" }
    }
    fn n(&self) -> u64 {
        match self {
            V::Int(n) => *n as u64,
            V::Str(s) => s.parse().unwrap_or(u64::MAX),
            _ => 0,
        }
    }
    fn opt(&self) -> Option<&V> {
        (*self != V::Null).then_some(self)
    }
    fn key(&self) -> Key<'_> {
        let a = self.list();
        (a[0].s(), a[1].n())
    }
    fn stamp(&self) -> Stamp {
        Stamp {
            source: self.f("source_ts").n(),
            received: self.f("received_ts").n(),
            seq: self.f("seq").n(),
        }
    }
}
fn schema(name: &str) -> Option<&'static str> {
    Some(match name {
        "Input" => {
            "v:N domain:bb|development scope:task|goal|campaign id:S members:N[] as_of_ms:M horizon_ms:M zone:S versions:Versions seq:N origins:S,N[] nodes:Node[] edges:N,N,blocks|integration|repeat[] events:Event[] estimates:Estimate[] history:History[] approvals:Approval[] resources:Resource[] blocks:N,S,M?[] factors:Factor[] target:Target? comparison:Change? change:S?"
        }
        "Versions" => {
            "composition:N task_graph_rev:N policy:N calendar:N algorithm:S scenario:Scenario? finish:S dictionary:N"
        }
        "Node" => {
            "id:S project:S campaign:S plan_rev:N result_rev:N route:Step[] state:open|accepted|cancelled|incomplete actual_ms:M? labels:S[] priority:N"
        }
        "Step" => {
            "key:K after:K[] role:S needs:S,N[] state:ready|running|paused|done spent_ms:M? outcome:pass|return|factor|missing duration:Duration?"
        }
        "Resource" => {
            "id:S kind:role|global|provider_account|node|project|campaign capacity:N? windows:M,M,N?[] outages:M,M[] held:S,N,K,N,M?[]"
        }
        "Factor" => "key:Coordinate options:S,N,M?[]",
        "Estimate" => {
            "node:N plan_rev:N rev:N author:S attempt:S? stages:K[] seconds:Seconds hard:B work_type:S? dictionary:N? source_ts:M received_ts:M seq:N"
        }
        "Event" => {
            "id:S node:N plan_rev:N stage:K? attempt:S? rev:N? origin:S origin_seq:N seq:N source_ts:M received_ts:M kind:S data:Data"
        }
        "History" => {
            "id:S project:S key:K type:S? bucket:N? profile:S? received_ts:M active_ms:M? state:complete|censored|incomplete|archived|cancelled"
        }
        "Approval" => {
            "domain:S project:S stage:S type:S bucket:N? window_hash:S method_rev:N approved_by:S approved_at:M"
        }
        "attempt.state_changed" => "from:S? to:S confidence:S profile:S?",
        "attempt.activity_gap" => "start_ms:M end_ms:M reason:S",
        "turn" => "thread_id:S turn_id:S turn_no:N seq:N kind:start|pause|resume|end through_ms:M",
        "transition" => "from:S? to:S result_rev:N",
        "interval" => "category:S start_ms:M end_ms:M?",
        _ => return None,
    })
}
#[derive(Default)]
struct Validation {
    unknown: bool,
    limit: bool,
    estimate: bool,
    invalid: bool,
}
impl Validation {
    fn object(&mut self, v: &V, fields: &str) -> Check<()> {
        let V::Object(pairs) = v else { return Err(BAD) };
        if pairs.len() != fields.split_whitespace().count() {
            return Err(BAD);
        }
        for entry in fields.split_whitespace() {
            let (field, ty) = entry.split_once(':').ok_or(BAD)?;
            let value = &pairs.iter().find(|p| p.0 == field).ok_or(BAD)?.1;
            if ty == "Data" {
                match v.f("kind").s() {
                    k @ ("attempt.state_changed"
                    | "attempt.activity_gap"
                    | "turn"
                    | "transition"
                    | "interval") => self.validate(value, k)?,
                    _ => self.unknown = true,
                }
            } else {
                self.validate(value, ty)?
            }
        }
        Ok(())
    }
    // D334: когнитивная сложность 14 на Rust 1.98.0 — известный долг.
    #[allow(clippy::cognitive_complexity)]
    fn validate(&mut self, v: &V, ty: &str) -> Check<()> {
        if let Some(inner) = ty.strip_suffix("[]") {
            let V::Array(a) = v else { return Err(BAD) };
            for x in a {
                self.validate(x, inner)?
            }
            return Ok(());
        }
        if ty.contains(',') {
            let V::Array(a) = v else { return Err(BAD) };
            if ty.split(',').count() != a.len() {
                return Err(BAD);
            }
            for (x, t) in a.iter().zip(ty.split(',')) {
                self.validate(x, t)?
            }
            return Ok(());
        }
        if let Some(inner) = ty.strip_suffix('?') {
            return if *v == V::Null {
                Ok(())
            } else {
                self.validate(v, inner)
            };
        }
        if let Some(fields) = schema(ty) {
            return self.object(v, fields);
        }
        match ty {
            "S" if !v.s().is_empty() => {}
            "string" if matches!(v, V::Str(_)) => {}
            "B" if matches!(v, V::Bool(_)) => {}
            "N" if matches!(v, V::Int(0..)) => {}
            "M" if !v.s().is_empty()
                && v.s().bytes().all(|b| b.is_ascii_digit())
                && (v.s() == "0" || !v.s().starts_with('0')) =>
            {
                self.limit |= v.n() > MAX_MS
            }
            "K" => {
                self.validate(v, "S,N")?;
                self.invalid |= v.key().1 == 0;
                self.unknown |= !matches!(
                    v.key().0,
                    "author" | "review" | "qa" | "rework" | "integration" | "verify"
                )
            }
            "Target" => self.validate(v, "N,K")?,
            "Change" => self.validate(v, "S,S,N?")?,
            "Scenario" => self.validate(v, "S,N")?,
            "Coordinate" => self.validate(v, "duration|outage|outcome|release,S,string,N")?,
            "Duration" | "Seconds" => {
                self.validate(v, if ty == "Duration" { "N,N,N,B" } else { "N,N,N" })?;
                let [a, c, b] = seconds(v);
                self.estimate |= a == 0 || a > c || c > b || b > 31_536_000;
            }
            _ if ty.contains('|') && matches!(v, V::Str(_)) => {
                self.unknown |= !ty.split('|').any(|s| s == v.s())
            }
            _ => return Err(BAD),
        }
        Ok(())
    }
}
fn seconds(v: &V) -> [u64; 3] {
    [0, 1, 2].map(|i| v.list()[i].n())
}
fn unique<T: Ord>(items: impl Iterator<Item = T>) -> bool {
    let mut seen = BTreeSet::new();
    items.into_iter().all(|x| seen.insert(x))
}
fn route(node: &V) -> &[V] {
    node.f("route").list()
}
fn has(node: &V, key: Key<'_>) -> bool {
    route(node).iter().any(|s| s.f("key").key() == key)
}
fn valid_estimate(e: &V, node: &V) -> bool {
    let stages = e.f("stages").list();
    if stages.is_empty() || stages.iter().any(|k| k.key().1 == 0) {
        return false;
    }
    if e.f("plan_rev") != node.f("plan_rev") {
        return unique(stages.iter().map(Field::key));
    }
    if stages.len() == 1 {
        return has(node, stages[0].key());
    }
    stages.len() == route(node).len()
        && route(node).iter().enumerate().all(|(i, s)| {
            s.f("key") == &stages[i]
                && if i == 0 {
                    s.f("after").list().is_empty()
                } else {
                    s.f("after").list() == &stages[i - 1..i]
                }
        })
}
fn distinct_records(records: &[V]) -> Check<()> {
    let mut keys = BTreeSet::new();
    for record in records {
        let bytes = codec::encode(record, crate::dispatch::DEFAULT_LIMIT).map_err(|_| LIMIT)?;
        if !keys.insert(bytes) {
            return Err(INVALID);
        }
    }
    Ok(())
}
// D334: когнитивная сложность 16 на Rust 1.98.0 — известный долг.
#[allow(clippy::cognitive_complexity)]
fn links(p: &V, task: bool) -> Check<Vec<imperium_core::DependencyEdge>> {
    let nodes = p.f("nodes").list();
    let resources = p.f("resources").list();
    let ids: BTreeMap<_, _> = nodes.iter().map(|n| (n.f("id").s(), n)).collect();
    let resource_ids: BTreeSet<_> = resources.iter().map(|r| r.f("id").s()).collect();
    if ids.len() != nodes.len() || resource_ids.len() != resources.len() {
        return Err(INVALID);
    }
    let node = |i: &V| {
        nodes
            .get(usize::try_from(i.n()).map_err(|_| INVALID)?)
            .ok_or(INVALID)
    };
    let target = p.f("target");
    if task != target.opt().is_some() {
        return Err(BAD);
    }
    if task && !has(node(&target.list()[0])?, target.list()[1].key()) {
        return Err(INVALID);
    }
    let members = p.f("members").list();
    if !unique(members.iter().map(Field::n)) {
        return Err(INVALID);
    }
    for i in members {
        node(i)?;
    }
    for n in nodes {
        if !unique(route(n).iter().map(|s| s.f("key").key()))
            || !unique(n.f("labels").list().iter().map(Field::s))
        {
            return Err(INVALID);
        }
        if (n.f("state").s() == "accepted") != n.f("actual_ms").opt().is_some()
            || n.f("actual_ms").n() > p.f("as_of_ms").n()
        {
            return Err(INVALID);
        }
        for s in route(n) {
            let needs = s.f("needs").list();
            let after = s.f("after").list();
            if !unique(needs.iter().map(|v| v.list()[0].s()))
                || needs
                    .iter()
                    .any(|v| !resource_ids.contains(v.list()[0].s()) || v.list()[1].n() == 0)
                || !unique(after.iter().map(Field::key))
                || after.iter().any(|k| !has(n, k.key()))
            {
                return Err(INVALID);
            }
        }
    }
    if let Some(change) = p.f("comparison").opt() {
        let a = change.list();
        let id = a[1].s();
        let valid = if a[0].s() == "block" {
            ids.contains_key(id)
        } else {
            resource_ids.contains(id)
        };
        if !valid {
            return Err(INVALID);
        }
    }
    distinct_records(p.f("blocks").list())?;
    distinct_records(p.f("approvals").list())?;
    for r in resources {
        distinct_records(r.f("outages").list())?;
        let mut windows: Vec<_> = r
            .f("windows")
            .list()
            .iter()
            .map(|v| (v.list()[0].n(), v.list()[1].n()))
            .collect();
        windows.sort_unstable();
        if windows.windows(2).any(|w| w[0].1 > w[1].0)
            || windows.iter().any(|w| w.0 >= w.1)
            || r.f("outages")
                .list()
                .iter()
                .any(|v| v.list()[0].n() >= v.list()[1].n())
        {
            return Err(INVALID);
        }
        if !unique(r.f("held").list().iter().map(|v| v.list()[0].s())) {
            return Err(INVALID);
        }
        for v in r.f("held").list() {
            let a = v.list();
            if !has(node(&a[1])?, a[2].key()) || a[3].n() == 0 {
                return Err(INVALID);
            }
        }
    }
    for b in p.f("blocks").list() {
        node(&b.list()[0])?;
    }
    let estimates = p.f("estimates").list();
    for e in estimates {
        node(e.f("node"))?;
    }
    if !unique(estimates.iter().map(|e| (e.f("node").n(), e.f("rev").n())))
        || estimates
            .iter()
            .any(|e| e.f("work_type").opt().is_some() && e.f("dictionary") == &V::Null)
    {
        return Err(INVALID);
    }
    if !unique(p.f("origins").list().iter().map(|v| v.list()[0].s()))
        || !unique(p.f("history").list().iter().map(|v| v.f("id").s()))
    {
        return Err(INVALID);
    }
    for e in p.f("events").list() {
        let n = node(e.f("node"))?;
        if e.f("plan_rev") == n.f("plan_rev")
            && e.f("stage").opt().is_some_and(|k| !has(n, k.key()))
        {
            return Err(INVALID);
        }
    }
    if !p.f("factors").list().is_empty() && p.f("versions").f("scenario") == &V::Null {
        return Err(INVALID);
    }
    let mut coords = BTreeSet::new();
    for factor in p.f("factors").list() {
        let k = factor.f("key").list();
        let id = k[1].s();
        let key = (k[2].s(), k[3].n());
        if !coords.insert((k[0].s(), id, key)) {
            return Err(INVALID);
        }
        if key == ("", 0) {
            if matches!(k[0].s(), "duration" | "outcome") || !resource_ids.contains(id) {
                return Err(INVALID);
            }
        } else {
            let step = route(ids.get(id).ok_or(INVALID)?)
                .iter()
                .find(|s| s.f("key").key() == key)
                .ok_or(INVALID)?;
            if k[0].s() == "duration" && step.f("duration").opt().is_some() {
                return Err(INVALID);
            }
        }
        let opts = factor.f("options").list();
        if opts.is_empty() || !unique(opts.iter().map(|v| v.list()[0].s())) {
            return Err(INVALID);
        }
        for opt in opts {
            let a = opt.list();
            if a[1].n() == 0 || (k[0].s() == "outcome") != (a[2] == V::Null) {
                return Err(INVALID);
            }
        }
    }
    let mut edges = BTreeSet::new();
    for v in p.f("edges").list() {
        let a = v.list();
        node(&a[0])?;
        node(&a[1])?;
        if !edges.insert((a[0].n(), a[1].n(), a[2].s())) {
            return Err(INVALID);
        }
    }
    let graph: Vec<_> = edges
        .iter()
        .map(|(i, j, _)| imperium_core::DependencyEdge::new(j.to_string(), i.to_string()))
        .collect();
    Ok(graph)
}

macro_rules! obj{($($name:literal:$value:expr),*$(,)?)=>{V::Object(vec![$(($name.into(),$value)),*])}}
fn string(s: &str) -> V {
    V::Str(s.into())
}
fn number(n: u64) -> V {
    V::Int(n as i64)
}
fn ms(n: u64) -> V {
    V::Str(n.to_string())
}
fn optional<T>(v: Option<T>, convert: impl FnOnce(T) -> V) -> V {
    v.map_or(V::Null, convert)
}
fn array(values: impl Iterator<Item = V>) -> V {
    V::Array(values.collect())
}
fn key_value(k: Key<'_>) -> V {
    V::Array(vec![string(k.0), number(k.1)])
}
fn reason(code: &str, id: &str, key: Option<Key<'_>>) -> V {
    V::Array(vec![string(code), string(id), optional(key, key_value)])
}
type Rows<'a> = BTreeMap<Attempt<'a>, Progress<'a>>;
fn events(p: &V) -> Check<Rows<'_>> {
    let at = p.f("as_of_ms").n();
    let origins: BTreeMap<_, _> = p
        .f("origins")
        .list()
        .iter()
        .map(|x| (x.list()[0].s(), x.list()[1].n()))
        .collect();
    let mut ids = BTreeMap::new();
    let mut positions = BTreeSet::new();
    let mut visible = vec![];
    for e in p.f("events").list() {
        let origin = e.f("origin").s();
        let id = e.f("id").s();
        let position = e.f("origin_seq").n();
        if !e.stamp().visible(at, p.f("seq").n())
            || position > *origins.get(origin).ok_or(INVALID)?
        {
            continue;
        }
        if let Some(old) = ids.insert((origin, id), e) {
            if codec::encode(old, usize::MAX) != codec::encode(e, usize::MAX) {
                return Err(INVALID);
            }
            continue;
        }
        if !positions.insert((origin, position)) {
            return Err(INVALID);
        }
        let d = e.f("data");
        let data = match e.f("kind").s() {
            "attempt.state_changed" => Data::State(
                d.f("from").opt().map(Field::s),
                d.f("to").s(),
                d.f("profile").opt().map(Field::s),
            ),
            "turn" => Data::Turn {
                thread: d.f("thread_id").s(),
                id: d.f("turn_id").s(),
                no: d.f("turn_no").n(),
                seq: d.f("seq").n(),
                kind: d.f("kind").s(),
                through: d.f("through_ms").n(),
            },
            "attempt.activity_gap" => Data::Gap {
                start: d.f("start_ms").n(),
                end: d.f("end_ms").n(),
                reason: d.f("reason").s(),
            },
            "interval" => Data::Interval(
                d.f("category").s(),
                d.f("start_ms").n(),
                d.f("end_ms").opt().map(Field::n),
            ),
            _ => Data::Transition,
        };
        let attempt = e.f("stage").opt().zip(e.f("attempt").opt()).map(|(k, a)| {
            (
                e.f("node").n() as usize,
                e.f("plan_rev").n(),
                k.key(),
                a.s(),
            )
        });
        if attempt.is_none() && !matches!(data, Data::Transition | Data::Interval(..)) {
            return Err(INVALID);
        }
        visible.push(Event {
            origin,
            id,
            position,
            attempt,
            stamp: e.stamp(),
            rev: e.f("rev").opt().map(Field::n),
            data,
        });
    }
    let domain = if p.f("domain").s() == "bb" {
        Journal::Bb
    } else {
        Journal::Development
    };
    fold_journal(&visible, at, domain)
}
fn estimates<'a>(
    p: &'a V,
    i: usize,
    plan: u64,
    key: Key<'_>,
) -> impl Iterator<Item = Estimate<'a>> {
    p.f("estimates")
        .list()
        .iter()
        .filter(move |e| {
            let stages = e.f("stages").list();
            e.f("node").n() == i as u64
                && e.f("plan_rev").n() == plan
                && stages.len() == 1
                && stages[0].key() == key
                && e.stamp().visible(p.f("as_of_ms").n(), p.f("seq").n())
        })
        .map(|e| Estimate {
            rev: e.f("rev").n(),
            times: seconds(e.f("seconds")),
            hard: e.f("hard") == &V::Bool(true),
            work_type: e.f("work_type").opt().map(Field::s),
            stamp: e.stamp(),
        })
}
fn facts(p: &V, rows: &Rows<'_>) -> V {
    let nodes = p.f("nodes").list();
    let mut indexes: Vec<_> = (0..nodes.len()).collect();
    indexes.sort_by_key(|&i| nodes[i].f("id").s());
    let mut result = vec![];
    let mut gaps = BTreeSet::new();
    let mut starts = BTreeMap::new();
    for (&(i, plan, _, _), r) in rows {
        if let Some(t) = r.start {
            starts
                .entry((i, plan))
                .and_modify(|s: &mut Stamp| {
                    if (t.source, t.seq) < (s.source, s.seq) {
                        *s = t
                    }
                })
                .or_insert(t);
        }
    }
    for (index, i) in indexes.into_iter().enumerate() {
        let plan = nodes[i].f("plan_rev").n();
        for (&(_, _, key, attempt), r) in rows.iter().filter(|(k, _)| k.0 == i && k.1 == plan) {
            let original = estimates(p, i, plan, key)
                .filter(|e| starts.get(&(i, plan)).is_some_and(|s| e.stamp.before(*s)))
                .max_by_key(|e| e.rev);
            let current = estimates(p, i, plan, key).map(|e| e.rev).max();
            if r.active.is_none() {
                gaps.insert((nodes[i].f("id").s(), key));
            }
            let intervals = array(
                r.intervals
                    .iter()
                    .map(|&(cat, a, b)| V::Array(vec![string(cat), ms(a), ms(b)])),
            );
            result.push(obj! {
                "node": number(index as u64),
                "key": key_value(key),
                "attempt": string(attempt),
                "active_ms": optional(r.active,ms),
                "elapsed_ms": optional(r.elapsed,ms),
                "complete": V::Bool(r.active.is_some()),
                "intervals": intervals,
                "original_rev": optional(original.map(|e|e.rev),number),
                "current_rev": optional(current,number),
                "profile": optional(r.profile,string),
                "type": optional(original.and_then(|e|e.work_type),string),
                "bucket": optional(original.map(|e|e.bucket()),number)
            });
        }
    }
    obj! {
        "v": number(1),
        "rows": V::Array(result),
        "gaps": array(gaps.into_iter().map(|(id,k)|reason("incomplete",id,Some(k))))
    }
}

fn history<'a>(
    p: &'a V,
    node: &V,
    key: Key<'_>,
    estimate: Option<Estimate<'a>>,
) -> Check<Group<'a>> {
    let at = p.f("as_of_ms").n();
    let mut window: Vec<_> = p
        .f("history")
        .list()
        .iter()
        .filter(|s| {
            s.f("project") == node.f("project")
                && s.f("key").key() == key
                && s.f("received_ts").n() <= at
        })
        .collect();
    window.sort_by_key(|s| std::cmp::Reverse((s.f("received_ts").n(), s.f("id").s())));
    let samples: Vec<_> = window
        .iter()
        .map(|s| Sample {
            id: s.f("id").s(),
            work_type: s.f("type").opt().map(Field::s),
            bucket: s.f("bucket").opt().map(Field::n),
            active: s.f("active_ms").opt().map(Field::n),
            state: s.f("state").s(),
        })
        .collect();
    let hash = window_hash(
        codec::encode(
            &array(window.into_iter().cloned()),
            crate::dispatch::DEFAULT_LIMIT,
        )
        .map_err(|_| LIMIT)?,
    );
    Ok(select(estimate, &samples, |bucket, kind| {
        p.f("approvals").list().iter().any(|a| {
            a.f("domain") == p.f("domain")
                && a.f("project") == node.f("project")
                && a.f("stage").s() == key.0
                && a.f("type").s() == kind
                && a.f("bucket").opt().map(Field::n) == bucket
                && a.f("window_hash").s() == hash
                && a.f("method_rev").n() == 1
                && a.f("approved_at").n() <= at
        })
    }))
}
fn weight(w: u128) -> V {
    if w > u128::from(MAX_MS) {
        V::Str(w.to_string())
    } else {
        number(w as u64)
    }
}
fn position(status: &str, remaining: Option<u64>, at: Option<u64>, reasons: V) -> V {
    obj! {
        "status": string(status),
        "remaining_ms": optional(remaining,ms),
        "at_ms": optional(at,ms),
        "reasons": reasons
    }
}
fn same(pos: V) -> V {
    obj! {"p50":pos.clone(),"p90":pos,"mass":V::Array(vec![])}
}
fn stage_reasons(proj: &Projection, id: &str, key: Key<'_>, blocked: bool) -> V {
    array(
        proj.reasons(blocked)
            .map(|code| reason(code, id, (code != "blocked").then_some(key))),
    )
}
fn pair(
    proj: &Projection,
    id: &str,
    key: Key<'_>,
    at: Option<u64>,
    horizon: u64,
    delay: u64,
) -> (V, V) {
    if let Some(code) = proj.issue {
        let reasons = stage_reasons(proj, id, key, false);
        let status = if code == "exhausted" {
            "reestimate"
        } else {
            "unknown"
        };
        return (same(position(status, None, None, reasons.clone())), reasons);
    }
    let [p50, p90] = proj.quantiles.map(|t| {
        let t = t + delay; // два операнда не более 2^53−1
        if t > horizon {
            position(
                "beyond",
                None,
                None,
                V::Array(vec![reason("horizon", id, None)]),
            )
        } else {
            position("value", Some(t), at.map(|a| a + t), V::Array(vec![]))
        }
    });
    let mass = if proj.triangle.is_some() {
        V::Null
    } else {
        array(
            proj.delayed_mass(horizon, delay)
                .into_iter()
                .map(|(t, w)| V::Array(vec![t.map_or_else(|| string("beyond"), ms), weight(w)])),
        )
    };
    (obj! {"p50":p50,"p90":p90,"mass":mass}, V::Array(vec![]))
}
fn distribution(proj: &Projection, spent: u64) -> V {
    if proj.issue.is_some() {
        return V::Null;
    }
    let points = array(
        proj.points
            .iter()
            .map(|&(t, w)| V::Array(vec![ms(t), number(w)])),
    );
    obj! {
        "kind": string(if proj.triangle.is_some(){"triangle"}else{"discrete"}),
        "spent_ms": ms(spent),
        "triangle_ms": optional(proj.triangle,|t|array(t.into_iter().map(ms))),
        "points": points
    }
}
fn scenario<'a>(p: &'a V, node: &V, step: &'a V) -> Model<'a> {
    let key = step.f("key").key();
    if let Some(f) = p.f("factors").list().iter().find(|f| {
        let k = f.f("key").list();
        k[0].s() == "duration" && k[1] == *node.f("id") && (k[2].s(), k[3].n()) == key
    }) {
        return Model::Discrete(
            f.f("options")
                .list()
                .iter()
                .map(|o| {
                    let a = o.list();
                    (a[2].n(), a[0].s(), a[1].n())
                })
                .collect(),
        );
    }
    step.f("duration").opt().map_or(Model::Missing, |d| {
        Model::Triple(seconds(d), d.list()[3] == V::Bool(true))
    })
}
fn task(p: &V, rows: &Rows<'_>) -> Check<V> {
    let target = p.f("target").list();
    let i = target[0].n() as usize;
    let key = target[1].key();
    let node = &p.f("nodes").list()[i];
    let id = node.f("id").s();
    let plan = node.f("plan_rev").n();
    let step = route(node)
        .iter()
        .find(|s| s.f("key").key() == key)
        .ok_or(INVALID)?;
    let at = p.f("as_of_ms").n();
    let horizon = p.f("horizon_ms").n();
    let attempts = rows
        .iter()
        .filter(|(k, _)| k.0 == i && k.1 == plan && k.2 == key);
    let state = step.f("state").s();
    let active_state =
        (matches!(state, "running" | "paused") && p.f("domain").s() == "bb").then_some(state);
    let spent = if node.f("state").s() == "incomplete" {
        None
    } else {
        stage_coverage(
            attempts.map(|(_, r)| r),
            step.f("spent_ms").opt().map(Field::n),
            active_state,
        )?
    };
    let e = estimates(p, i, plan, key).max_by_key(|e| e.rev);
    let group = history(p, node, key, e)?;
    let (n, censored) = (group.n, group.censored);
    let (mut source, model) = stage_model(scenario(p, node, step), e, group);
    let done = step.f("state").s() == "done";
    let proj = project(model, spent);
    let mut method = proj.method;
    let mut dist = distribution(&proj, spent.unwrap_or(0));
    let mut conditional = V::Null;
    let mut delay = 0;
    let mut blocked = false;
    if step.f("state").s() == "ready" {
        for block in p
            .f("blocks")
            .list()
            .iter()
            .filter(|b| b.list()[0] == target[0])
        {
            match block.list()[2].opt() {
                Some(end) => delay = delay.max(end.n().saturating_sub(at)),
                None => blocked = true,
            }
        }
    }
    let (mut result, mut gaps) = pair(&proj, id, key, Some(at), horizon, delay);
    match node.f("state").s() {
        "accepted" | "cancelled" => {
            source = "fact";
            method = "fact";
            dist = V::Null;
            gaps = V::Array(vec![]);
            result = same(position(
                if node.f("actual_ms").opt().is_some() {
                    "actual"
                } else {
                    "cancelled"
                },
                None,
                node.f("actual_ms").opt().map(Field::n),
                gaps.clone(),
            ));
        }
        _ if done => {
            source = "fact";
            gaps = V::Array(vec![]);
            method = "fact";
            dist = V::Null;
            result = same(position("value", Some(0), Some(at), V::Array(vec![])));
        }
        _ if blocked => {
            method = "none";
            conditional = obj! {
                "conditions": V::Array(vec![reason("release",id,None)]),
                "pair": pair(&proj,id,key,None,horizon,delay).0
            };
            gaps = stage_reasons(&proj, id, key, true);
            result = same(position("unknown", None, None, gaps.clone()));
        }
        _ => {}
    }
    let delta = p.f("comparison").opt().and_then(|change| {
        let a = change.list();
        if method == "fact" || blocked || a[0].s() != "block" || a[2] != V::Null {
            return None;
        }
        let variant = if a[1].s() == id { 0 } else { delay };
        proj.delay_delta(delay, variant, horizon)
    });
    Ok(obj! {
        "v": number(1),
        "domain": p.f("domain").clone(),
        "scope": p.f("scope").clone(),
        "id": p.f("id").clone(),
        "finish": string("stage"),
        "composition": p.f("versions").f("composition").clone(),
        "as_of_ms": ms(at),
        "zone": p.f("zone").clone(),
        "source": string(source),
        "n": number(n as u64),
        "censored": number(censored as u64),
        "method": string(method),
        "change": p.f("change").clone(),
        "distribution": dist,
        "pair": result,
        "conditional": conditional,
        "delta": optional(delta,|d|array(d.into_iter().map(|x|V::Str(x.to_string())))),
        "gap_count": number(gaps.list().len() as u64),
        "gaps": gaps,
        "path": V::Array(vec![]),
        "slack": V::Array(vec![]),
        "limits": V::Array(vec![])
    })
}

pub(crate) fn run(op: &str, p: &V) -> Check<V> {
    match p.f("v") {
        V::Int(1) => {}
        V::Int(_) => return Err("unsupported_schema"),
        _ => return Err(BAD),
    }
    let mut check = Validation::default();
    check.validate(p, "Input")?;
    let is_task = op == "forecast_task";
    if is_task != p.f("target").opt().is_some() {
        return Err(BAD);
    }
    let unknown_outcome = p.f("factors").list().iter().any(|f| {
        f.f("key").list()[0].s() == "outcome"
            && f.f("options")
                .list()
                .iter()
                .any(|o| !matches!(o.list()[0].s(), "pass" | "return"))
    });
    if check.unknown || unknown_outcome {
        return Err(OTHER);
    }
    let nodes = p.f("nodes").list();
    let mut counts = BTreeMap::new();
    for h in p.f("history").list() {
        let count = counts.entry(h.f("key").key()).or_insert(0);
        *count += 1;
        if *count > 2000 {
            return Err(LIMIT);
        }
    }
    if check.limit
        || nodes.len() > 2000
        || p.f("edges").list().len() > 20000
        || p.f("factors")
            .list()
            .iter()
            .any(|f| f.f("options").list().len() > 2000)
        || p.f("as_of_ms").n() + p.f("horizon_ms").n() > MAX_MS
    {
        return Err(LIMIT);
    }
    if check.estimate
        || p.f("estimates").list().iter().any(|e| {
            usize::try_from(e.f("node").n())
                .ok()
                .and_then(|i| nodes.get(i))
                .is_some_and(|n| !valid_estimate(e, n))
        })
    {
        return Err(EST);
    }
    if check.invalid {
        return Err(INVALID);
    }
    let graph = links(p, is_task)?;
    let rows = events(p)?;
    if matches!(
        imperium_core::find_cycle(&graph),
        imperium_core::CycleScan::Cycle { .. }
    ) {
        return Err("task_graph_corrupt");
    }

    if is_task {
        task(p, &rows)
    } else {
        Ok(facts(p, &rows))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_wire() {
        for bytes in [
            include_bytes!("../../../../docs/architecture/forecast-wire-v1.json").as_slice(),
            include_bytes!("../../../../docs/architecture/forecast-wire-t754.json").as_slice(),
        ] {
            let vectors = codec::decode(bytes, crate::dispatch::DEFAULT_LIMIT).unwrap();
            for v in vectors.list() {
                if v.f("request").f("op").s() == "forecast_graph" {
                    continue;
                }
                for r in [v.f("request"), v.f("permutation")]
                    .into_iter()
                    .filter(|r| r.opt().is_some())
                {
                    let input = codec::encode(r, usize::MAX).unwrap();
                    let output =
                        crate::dispatch::handle(&input, crate::dispatch::DEFAULT_LIMIT).unwrap();
                    assert_eq!(
                        String::from_utf8(output).unwrap(),
                        String::from_utf8(codec::encode(v.f("response"), usize::MAX).unwrap())
                            .unwrap()
                    );
                }
            }
        }
    }
}
