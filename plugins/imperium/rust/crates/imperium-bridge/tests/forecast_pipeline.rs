use imperium_bridge::codec::{self, Value};
use imperium_bridge::dispatch::{DEFAULT_LIMIT, handle};

fn call(payload: &str) -> Vec<u8> {
    let request = format!(r#"{{"abi":1,"schema":1,"op":"forecast_pipeline","payload":{payload}}}"#);
    handle(request.as_bytes(), DEFAULT_LIMIT).unwrap()
}

fn reply(payload: &str) -> Value {
    codec::decode(&call(payload), DEFAULT_LIMIT).unwrap()
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    let Value::Object(fields) = value else {
        panic!("{value:?}")
    };
    &fields
        .iter()
        .find(|f| f.0 == key)
        .unwrap_or_else(|| panic!("нет поля {key}: {value:?}"))
        .1
}

fn pair(forecast: &Value, expected: [&str; 2]) {
    for (key, expected) in ["p50", "p90"].into_iter().zip(expected) {
        let p = field(forecast, key);
        let metric = if expected.bytes().all(|b| b.is_ascii_digit()) {
            "remaining_ms"
        } else {
            "status"
        };
        assert_eq!(field(p, metric), &Value::Str(expected.into()));
    }
}

fn ready(result: &Value) -> &Value {
    field(field(result, "result"), "ready")
}

fn triangle(a: u64, c: u64, b: u64) -> String {
    format!(r#"{{"kind":"triangle","triangle_ms":["{a}","{c}","{b}"],"hard":true}}"#)
}

fn step(key: &str, needs: &str, estimate: &str) -> String {
    let role = if key == "review" {
        "review"
    } else if key == "finish" {
        "finish"
    } else {
        "author"
    };
    format!(
        r#"{{"key":"{key}","role":"{role}","needs":[{needs}],"state":"ready","spent_ms":"0","estimate":{estimate}}}"#
    )
}

fn work(key: &str, needs: &str, ms: u64) -> String {
    step(key, needs, &triangle(ms, ms, ms))
}

fn card(id: &str, order: u32, after: &str, steps: &[String]) -> String {
    format!(
        r#"{{"id":"{id}","stage_key":"build","plan_order":{order},"created_ms":"0","after":[{after}],"steps":[{}],"required":true,"visible":true}}"#,
        steps.join(",")
    )
}

fn pool(id: &str, capacity: &str, held: &str) -> String {
    format!(r#"{{"id":"{id}","capacity":{capacity},"held_until_ms":[{held}]}}"#)
}

fn input(cards: &[String], pools: &[String], horizon: u64, extra: &str) -> String {
    format!(
        r#"{{"v":1,"as_of_ms":"0","horizon_ms":"{horizon}","cards":[{}],"pools":[{}]{extra}}}"#,
        cards.join(","),
        pools.join(",")
    )
}

#[test]
fn shared_seats_favor_the_earlier_launch_even_with_running_work() {
    for lane in ["authors", "reviewers"] {
        let seat = format!(r#""{lane}""#);
        let role = if lane == "authors" {
            "author"
        } else {
            "review"
        };
        let running = work(role, &seat, 30).replace(r#""state":"ready""#, r#""state":"running""#);
        let big_one = card("large-running", 0, "", &[running]).replace(
            r#""required":true,"visible":true"#,
            r#""campaign":"large","required":false,"visible":false"#,
        );
        let big_two = card("large-queued", 1, "", &[work(role, &seat, 40)]).replace(
            r#""required":true,"visible":true"#,
            r#""campaign":"large","required":false,"visible":false"#,
        );
        let small = card("small-queued", 2, "", &[work(role, &seat, 10)]).replace(
            r#""required":true"#,
            r#""campaign":"small","required":true"#,
        );
        let request = input(
            &[big_one.clone(), big_two.clone(), small.clone()],
            &[pool(lane, "2", "")],
            100,
            r#","focus_campaign":"small","campaigns":[{"id":"large","started_ms":"0","last_author":["1",1],"last_review":["1",1]},{"id":"small","started_ms":"1","last_author":["2",2],"last_review":["2",2]}]"#,
        );
        let request = request.replace(r#""as_of_ms":"0""#, r#""as_of_ms":"3""#);
        pair(ready(&reply(&request)), ["40", "40"]);

        let history = r#","focus_campaign":"small","campaigns":[{"id":"large","started_ms":"0","last_author":["5",2],"last_review":["5",2]},{"id":"small","started_ms":"1","last_author":["3",1],"last_review":["3",1]}]"#;
        let request = input(
            &[big_one, big_two.clone(), small.clone()],
            &[pool(lane, "1", "")],
            100,
            history,
        )
        .replace(r#""as_of_ms":"0""#, r#""as_of_ms":"6""#);
        let result = reply(&request);
        pair(ready(&result), ["40", "40"]);
        let encoded = codec::encode(&result, DEFAULT_LIMIT).unwrap();
        let output = std::str::from_utf8(&encoded).unwrap();
        assert!(output.contains(r#""start_ms":"36""#));
        assert!(!output.contains("large-running") && !output.contains("large-queued"));

        let request = input(&[big_two, small], &[pool(lane, "1", "")], 100, history)
            .replace(r#""as_of_ms":"0""#, r#""as_of_ms":"6""#);
        pair(ready(&reply(&request)), ["10", "10"]);
    }
}

#[test]
fn a_change_analysis_hold_and_launch_history_count_for_the_same_campaign() {
    let active = card("a-next", 0, "", &[work("author", r#""authors""#, 10)])
        .replace(r#""required":true"#, r#""campaign":"a","required":true"#);
    let peer = card("b-next", 0, "", &[work("author", r#""authors""#, 10)]).replace(
        r#""required":true,"visible":true"#,
        r#""campaign":"b","required":false,"visible":false"#,
    );
    // У A уже идёт разбор: место снаружи графа, а его пуск — во времени заявки.
    let request = input(
        &[active, peer],
        &[pool("authors", "2", r#""100""#)],
        150,
        r#","focus_campaign":"a","campaigns":[{"id":"a","started_ms":"0","last_author":["2",2]},{"id":"b","started_ms":"1","last_author":["1",1]}]"#,
    )
    .replace(r#""as_of_ms":"0""#, r#""as_of_ms":"3""#);
    pair(ready(&reply(&request)), ["20", "20"]);
}

#[test]
fn shared_seat_alternates_after_every_launch() {
    let make = |id, campaign, order, ms: u64| {
        card(id, order, "", &[work("author", r#""authors""#, ms)]).replace(
            r#""required":true,"visible":true"#,
            &format!(
                r#""campaign":"{campaign}","required":{0},"visible":{0}"#,
                campaign == "a"
            ),
        )
    };
    let request = input(
        &[
            make("a1", "a", 0, 100),
            make("a2", "a", 1, 300),
            make("b1", "b", 2, 200),
            make("b2", "b", 3, 200),
        ],
        &[pool("authors", "1", "")],
        1000,
        r#","focus_campaign":"a""#,
    );
    pair(ready(&reply(&request)), ["600", "600"]);
}

#[test]
fn documented_call_matches_canonical_bytes() {
    let doc = include_str!("../../../../docs/architecture/forecast-pipeline.md");
    let mut json = doc
        .split("```json\n")
        .skip(1)
        .map(|p| p.split("\n```").next().unwrap());
    let request = json.next().unwrap();
    let expected = codec::encode(
        &codec::decode(json.next().unwrap().as_bytes(), DEFAULT_LIMIT).unwrap(),
        DEFAULT_LIMIT,
    )
    .unwrap();
    assert_eq!(handle(request.as_bytes(), DEFAULT_LIMIT).unwrap(), expected);
}

#[test]
fn a90_triangle_running_and_review() {
    let t = card(
        "A",
        0,
        "",
        &[
            step("author", "", &triangle(60000, 120000, 300000)),
            work("finish", "", 0),
        ],
    );
    for (horizon, q) in [
        (3600000, ["153031", "234274"]),
        (153030, ["beyond", "beyond"]),
        (234273, ["153031", "beyond"]),
    ] {
        pair(
            ready(&reply(&input(std::slice::from_ref(&t), &[], horizon, ""))),
            q,
        );
    }
    let running = card(
        "A",
        0,
        "",
        &[work("author", "", 100000), work("finish", "", 0)],
    )
    .replacen(
        r#""state":"ready","spent_ms":"0""#,
        r#""state":"running","spent_ms":"30000""#,
        1,
    );
    pair(
        ready(&reply(&input(
            std::slice::from_ref(&running),
            &[],
            3600000,
            "",
        ))),
        ["70000", "70000"],
    );
    pair(
        ready(&reply(&input(
            &[running.replace("30000", "100000")],
            &[],
            3600000,
            "",
        ))),
        ["reestimate", "reestimate"],
    );
    let missing = card(
        "A",
        0,
        "",
        &[
            work("author", "", 100000),
            step("review", "", "null"),
            work("finish", "", 0),
        ],
    );
    let result = reply(&input(&[missing], &[], 3600000, ""));
    pair(ready(&result), ["unknown", "unknown"]);
    let Value::Array(reasons) = field(field(ready(&result), "p50"), "reasons") else {
        panic!()
    };
    assert_eq!(field(&reasons[0], "step"), &Value::Str("review".into()));
    assert_eq!(
        field(&reasons[0], "code"),
        &Value::Str("no_estimate".into())
    );
    let reviewed = card(
        "A",
        0,
        "",
        &[
            work("author", "", 100000),
            work("review", r#""reviewers""#, 20000),
            work("finish", "", 0),
        ],
    );
    for (held, q) in [("", "120000"), (r#""130000""#, "150000")] {
        pair(
            ready(&reply(&input(
                std::slice::from_ref(&reviewed),
                &[pool("reviewers", "1", held)],
                3600000,
                "",
            ))),
            [q, q],
        );
    }
}

#[test]
fn a91_dependencies_capacity_and_shared_pace() {
    let secs = work("author", r#""authors","stage""#, 100000);
    let at = |id, order, after| card(id, order, after, &[secs.clone(), work("finish", "", 0)]);
    let a = at("A", 0, "");
    for (authors, stage, q) in [
        ("1", "2", "200000"),
        ("2", "2", "100000"),
        ("2", "1", "200000"),
    ] {
        let pools = [pool("authors", authors, ""), pool("stage", stage, "")];
        let b = at("B", 1, "");
        let normal = input(&[a.clone(), b.clone()], &pools, 3600000, "");
        let swapped = input(&[b, a.clone()], &pools, 3600000, "");
        pair(ready(&reply(&normal)), [q, q]);
        assert_eq!(call(&normal), call(&swapped));
        assert_eq!(call(&normal), call(&normal));
    }
    pair(
        ready(&reply(&input(
            &[a, at("B", 1, r#""A""#), at("C", 2, r#""B""#)],
            &[pool("authors", "2", ""), pool("stage", "2", "")],
            3600000,
            "",
        ))),
        ["300000", "300000"],
    );
    let t = step("author", "", &triangle(60000, 120000, 300000));
    let chain = [
        card("A", 0, "", std::slice::from_ref(&t)),
        card("B", 1, r#""A""#, &[t]),
    ];
    let result = reply(&input(&chain, &[], 3600000, ""));
    pair(ready(&result), ["306062", "468548"]);
    assert_eq!(
        field(ready(&result), "method"),
        &Value::Str("common_pace_100".into())
    );
}

#[test]
fn a92_weighted_horizon_returns_and_pool_states() {
    let a = card(
        "A",
        0,
        "",
        &[
            work("author", r#""authors""#, 100000),
            work("review", "", 20000),
            work("rework", "", 10000),
            work("repeat", "", 5000),
            work("finish", "", 0),
        ],
    );
    for (cap, q) in [("1", "135000"), ("null", "unknown"), ("0", "beyond")] {
        pair(
            ready(&reply(&input(
                std::slice::from_ref(&a),
                &[pool("authors", cap, "")],
                3600000,
                "",
            ))),
            [q, q],
        );
    }
    let a = card("A", 0, "", &[work("author", "", 100000)]);
    for (late, q) in [
        (r#""7200000""#, ["3600000", "beyond"]),
        ("null", ["unknown", "unknown"]),
    ] {
        let scenarios = format!(
            r#","scenarios":[{{"id":"first","weight":85,"durations":[["A","author","3600000"]]}},{{"id":"late","weight":15,"durations":[["A","author",{late}]]}}]"#
        );
        pair(
            ready(&reply(&input(
                std::slice::from_ref(&a),
                &[],
                3600000,
                &scenarios,
            ))),
            q,
        );
    }
    let cycle = reply(&input(
        &[a.replace(r#""after":[]"#, r#""after":["A"]"#)],
        &[],
        3600000,
        "",
    ));
    assert_eq!(
        field(field(&cycle, "error"), "code"),
        &Value::Str("task_graph_corrupt".into())
    );
}

fn by_card<'a>(response: &'a Value, wanted: &str) -> &'a Value {
    let Value::Array(cards) = field(field(response, "result"), "cards") else {
        panic!()
    };
    let card = cards
        .iter()
        .find(|c| field(c, "card_id") == &Value::Str(wanted.into()))
        .unwrap();
    field(card, "forecast")
}

#[test]
fn open_gate_keeps_independent_card_and_replays_conditional() {
    let a = card("A", 0, "", &[work("author", r#""separate""#, 100000)]);
    let a = a.replace(
        r#""estimate":"#,
        r#""gate":{"code":"waiting_owner","until_ms":null,"conditional":true},"estimate":"#,
    );
    let b = card("B", 1, r#""A""#, &[work("author", "", 20000)]);
    let c = card("C", 2, "", &[work("author", r#""authors""#, 100000)]);
    let pools = [pool("separate", "1", ""), pool("authors", "1", "")];
    let result = reply(&input(&[a, b, c], &pools, 3600000, ""));
    pair(ready(&result), ["unknown", "unknown"]);
    pair(by_card(&result, "A"), ["unknown", "unknown"]);
    pair(by_card(&result, "B"), ["unknown", "unknown"]);
    pair(by_card(&result, "C"), ["100000", "100000"]);
    pair(field(ready(&result), "conditional"), ["120000", "120000"]);
    pair(
        field(by_card(&result, "B"), "conditional"),
        ["120000", "120000"],
    );
}

#[test]
fn author_seat_is_released_before_reviews_and_uncertainty_is_local() {
    let a = card(
        "A",
        0,
        "",
        &[
            work("author", r#""authors""#, 100000),
            work("review", r#""reviewers""#, 150000),
        ],
    );
    let b = card("B", 1, "", &[work("author", r#""authors""#, 100000)]);
    let pools = [pool("authors", "1", ""), pool("reviewers", "1", "")];
    let result = reply(&input(
        &[a.clone(), b.clone()],
        &pools,
        3600000,
        r#","explain_cards":["B"]"#,
    ));
    pair(ready(&result), ["250000", "250000"]);
    let b_forecast = by_card(&result, "B");
    pair(b_forecast, ["200000", "200000"]);
    let Value::Array(path) = field(field(b_forecast, "p50"), "path") else {
        panic!()
    };
    assert_eq!(field(&path[0], "card_id"), &Value::Str("A".into()));
    assert_eq!(field(&path[1], "start_ms"), &Value::Str("100000".into()));

    let a = a.replace(
        r#"{"kind":"triangle","triangle_ms":["150000","150000","150000"],"hard":true}"#,
        "null",
    );
    let result = reply(&input(&[a, b], &pools, 3600000, ""));
    pair(ready(&result), ["unknown", "unknown"]);
    pair(by_card(&result, "B"), ["200000", "200000"]);
}

#[test]
fn external_hold_and_horizon_are_measured_at_the_slice() {
    let a = card("A", 0, "", &[work("author", r#""authors""#, 20000)]);
    let result = reply(&input(
        std::slice::from_ref(&a),
        &[pool("authors", "1", "null")],
        3600000,
        "",
    ));
    pair(ready(&result), ["unknown", "unknown"]);
    let result = reply(&input(
        std::slice::from_ref(&a),
        &[pool("authors", "1", r#""3600001""#)],
        3600000,
        "",
    ));
    pair(ready(&result), ["beyond", "beyond"]);
    let result = reply(&input(
        &[a],
        &[pool("authors", "1", "")],
        3600000,
        r#","gate":{"code":"provider_limit","until_ms":"130000"}"#,
    ));
    pair(ready(&result), ["150000", "150000"]);
}

#[test]
fn stopped_and_actual_have_priority_and_history_keeps_literal_ranks() {
    let old = r#"{"id":"old","stage_key":"build","plan_order":0,"created_ms":"0","after":[],"steps":[],"actual_ms":"0","required":true,"visible":true}"#.to_owned();
    let running = card("A", 1, "", &[work("author", "", 100000)]).replace(
        r#""state":"ready","spent_ms":"0""#,
        r#""state":"running","spent_ms":"10000""#,
    );
    let result = reply(&input(
        &[old, running],
        &[],
        3600000,
        r#","stopped":true,"ready_actual_ms":"0""#,
    ));
    pair(by_card(&result, "A"), ["stopped", "stopped"]);
    pair(by_card(&result, "old"), ["actual", "actual"]);
    pair(ready(&result), ["actual", "actual"]);
    let history = r#"{"kind":"history","samples_ms":["80000","20000","10000","60000","50000","70000","30000","40000"]}"#;
    let c = card("historic", 0, "", &[step("prior_remainder", "", history)]);
    let result = reply(&input(&[c], &[], 3600000, ""));
    pair(ready(&result), ["40000", "80000"]);
    assert_eq!(
        field(ready(&result), "source"),
        &Value::Str("history".into())
    );
    assert_eq!(field(ready(&result), "sample_count"), &Value::Int(8));
}

#[test]
fn schema_rejects_malformed_forecast_inputs() {
    let a = card("A", 0, "", &[work("author", "", 100000)]);
    let valid = input(&[a], &[], 3600000, "");
    for (payload, code) in [
        (valid.replace(r#""v":1"#, r#""v":2"#), "unsupported_version"),
        (
            valid.replace(r#""as_of_ms":"0""#, r#""as_of_ms":"00""#),
            "invalid_input",
        ),
        (
            valid.replace(r#""as_of_ms":"0""#, r#""as_of_ms":"9007199254740991""#),
            "limit_exceeded",
        ),
        (
            valid.replace(r#""after":[]"#, r#""after":["missing"]"#),
            "invalid_input",
        ),
        (
            valid.replace(r#""needs":[]"#, r#""needs":["missing"]"#),
            "invalid_input",
        ),
    ] {
        let response = reply(&payload);
        assert_eq!(
            field(field(&response, "error"), "code"),
            &Value::Str(code.into())
        );
    }
}

#[test]
fn pending_owner_keeps_active_step_and_limits_only_future_starts() {
    let a = card("A", 0, "", &[work("author", r#""authors""#, 100000)]).replace(
        r#""state":"ready","spent_ms":"0""#,
        r#""state":"running","spent_ms":"30000""#,
    );
    let response = reply(&input(
        &[a],
        &[pool("authors", "1", "")],
        3600000,
        r#","gate":{"code":"waiting_owner","until_ms":null,"conditional":true}"#,
    ));
    pair(ready(&response), ["unknown", "unknown"]);
    pair(by_card(&response, "A"), ["70000", "70000"]);
    pair(field(ready(&response), "conditional"), ["70000", "70000"]);
}

#[test]
fn a_long_explanation_refuses_the_whole_response() {
    let mut cards = Vec::new();
    for i in 0..15 {
        let id = format!("card-{i}");
        let after = if i == 0 {
            String::new()
        } else {
            format!(r#""card-{}""#, i - 1)
        };
        cards.push(card(&id, i, &after, &[work("author", "", 100000)]));
    }
    let ids = (0..15)
        .map(|i| format!(r#""card-{i}""#))
        .collect::<Vec<_>>()
        .join(",");
    let payload = input(
        &cards,
        &[],
        3600000,
        &format!(r#","explain_cards":[{ids}]"#),
    );
    let request = format!(r#"{{"abi":1,"schema":1,"op":"forecast_pipeline","payload":{payload}}}"#);
    let response = handle(request.as_bytes(), request.len()).unwrap();
    let result = codec::decode(&response, request.len()).unwrap();
    assert_eq!(
        field(field(&result, "error"), "code"),
        &Value::Str("limit_exceeded".into())
    );
}

#[test]
fn review_zero_finish_preserves_the_current_launch_wave() {
    let a = card("A", 0, "", &[work("finish", "", 0)]);
    let b = card(
        "B",
        1,
        r#""A""#,
        &[
            work("author", r#""authors""#, 10),
            work("review", r#""reviewers""#, 10),
        ],
    );
    let c = card("C", 2, "", &[work("author", r#""authors""#, 20)]);
    let pools = [pool("authors", "1", ""), pool("reviewers", "1", "")];
    let result = reply(&input(&[a, b.clone(), c.clone()], &pools, 1000, ""));
    pair(ready(&result), ["40", "40"]);
    pair(by_card(&result, "C"), ["20", "20"]);
    pair(by_card(&result, "B"), ["40", "40"]);

    let accepted = r#"{"id":"A","stage_key":"build","plan_order":0,"created_ms":"0","after":[],"steps":[],"actual_ms":"0","required":true,"visible":true}"#.to_owned();
    let result = reply(&input(&[accepted, b, c], &pools, 1000, ""));
    pair(ready(&result), ["30", "30"]);
    pair(by_card(&result, "B"), ["20", "20"]);
}

#[test]
fn review_unknown_gate_cannot_reserve_a_future_reviewer_yet() {
    let author = work("author", r#""authors""#, 100).replace(
        r#""estimate":"#,
        r#""gate":{"code":"waiting_owner","until_ms":null},"estimate":"#,
    );
    let a = card("A", 0, "", &[author, work("review", r#""reviewers""#, 10)]);
    let b = card("B", 1, "", &[work("review", r#""reviewers""#, 5)]);
    let pools = [pool("authors", "1", ""), pool("reviewers", "1", "")];
    let result = reply(&input(&[a.clone(), b.clone()], &pools, 1000, ""));
    pair(by_card(&result, "A"), ["unknown", "unknown"]);
    pair(by_card(&result, "B"), ["5", "5"]);

    for (until, finish) in [(99, "104"), (100, "unknown")] {
        let gated = b.replace(
            r#""estimate":"#,
            &format!(r#""gate":{{"code":"rate_limit","until_ms":"{until}"}},"estimate":"#),
        );
        let result = reply(&input(&[a.clone(), gated], &pools, 1000, ""));
        pair(by_card(&result, "B"), [finish, finish]);
    }
}

#[test]
fn review_known_stage_release_makes_room_despite_unknown_external_release() {
    let a = card("A", 0, "", &[work("author", r#""authors","stage""#, 25)]);
    let b = card("B", 1, "", &[work("author", r#""authors","stage""#, 10)]);
    for parallel in ["1", "2"] {
        let result = reply(&input(
            &[a.clone(), b.clone()],
            &[pool("authors", "2", "null"), pool("stage", parallel, "")],
            1000,
            "",
        ));
        pair(by_card(&result, "A"), ["25", "25"]);
        pair(by_card(&result, "B"), ["35", "35"]);
    }
}

#[test]
fn review_running_work_requires_an_accepted_predecessor() {
    let a = card("A", 0, "", &[work("author", "", 100)]);
    let b = card("B", 1, r#""A""#, &[work("author", "", 20)]).replace(
        r#""state":"ready","spent_ms":"0""#,
        r#""state":"running","spent_ms":"5""#,
    );
    let result = reply(&input(&[a, b.clone()], &[], 1000, ""));
    assert_eq!(
        field(field(&result, "error"), "code"),
        &Value::Str("invalid_input".into())
    );

    let accepted = r#"{"id":"A","stage_key":"build","plan_order":0,"created_ms":"0","after":[],"steps":[],"actual_ms":"0","required":true,"visible":true}"#.to_owned();
    let result = reply(&input(&[accepted, b], &[], 1000, ""));
    pair(by_card(&result, "B"), ["15", "15"]);
}

#[test]
fn review_zero_duration_with_an_unknown_gate_cannot_hold_a_pool() {
    let a = card("A", 0, "", &[work("review", r#""reviewers""#, 0)]).replace(
        r#""estimate":"#,
        r#""gate":{"code":"waiting_owner","until_ms":null},"estimate":"#,
    );
    let b = card("B", 1, "", &[work("review", r#""reviewers""#, 5)]);
    let result = reply(&input(&[a, b], &[pool("reviewers", "1", "")], 1000, ""));
    pair(by_card(&result, "A"), ["unknown", "unknown"]);
    pair(by_card(&result, "B"), ["5", "5"]);
}

#[test]
fn review_dependency_beyond_horizon_cannot_taint_a_pool() {
    let a = card("A", 0, "", &[work("author", "", 0)]).replace(
        r#""estimate":"#,
        r#""gate":{"code":"waiting_owner","until_ms":null},"estimate":"#,
    );
    let b = card("B", 1, "", &[work("author", "", 10)]).replace(
        r#""estimate":"#,
        r#""gate":{"code":"rate_limit","until_ms":"1001"},"estimate":"#,
    );
    let c = card(
        "C",
        2,
        r#""A","B""#,
        &[work("review", r#""reviewers""#, 10)],
    );
    let d = card("D", 3, "", &[work("review", r#""reviewers""#, 5)]).replace(
        r#""estimate":"#,
        r#""gate":{"code":"rate_limit","until_ms":"1"},"estimate":"#,
    );
    let result = reply(&input(
        &[a, b, c, d],
        &[pool("reviewers", "1", "")],
        1000,
        "",
    ));
    pair(by_card(&result, "C"), ["beyond", "beyond"]);
    pair(by_card(&result, "D"), ["6", "6"]);
}

#[test]
fn review_open_step_gate_keeps_the_common_start_boundary() {
    let author = work("author", r#""authors""#, 10).replace(
        r#""estimate":"#,
        r#""gate":{"code":"waiting_owner","until_ms":null,"conditional":true},"estimate":"#,
    );
    let a = card("A", 0, "", &[author, work("review", r#""reviewers""#, 5)]);
    let b = card("B", 1, "", &[work("review", r#""reviewers""#, 5)]);
    let pools = [pool("authors", "1", ""), pool("reviewers", "1", "")];
    let result = reply(&input(
        &[a, b],
        &pools,
        1000,
        r#","gate":{"code":"provider_limit","until_ms":"20"},"explain_cards":["B"]"#,
    ));

    let b = by_card(&result, "B");
    pair(b, ["25", "25"]);
    pair(by_card(&result, "A"), ["unknown", "unknown"]);
    pair(field(ready(&result), "conditional"), ["35", "35"]);
    let Value::Array(path) = field(field(b, "p50"), "path") else {
        panic!("ожидался путь ревью");
    };
    assert_eq!(field(&path[0], "start_ms"), &Value::Str("20".into()));
    assert_eq!(
        field(field(&path[0], "delay"), "code"),
        &Value::Str("provider_limit".into())
    );
}

/// Поминутная модель двух заявок. Сравнение меток пуска задаёт очередь один раз:
/// у каждой заявки ровно одна карточка, повторной выдачи от неё нет.
fn pair_by_ticks(places: usize, held: &[u64], arrival: [u64; 2], duration: [u64; 2]) -> u64 {
    let order = if arrival[0] <= arrival[1] {
        [0, 1]
    } else {
        [1, 0]
    };
    let mut finishes = [None; 2];
    let mut queue = order.into_iter();
    let mut next = queue.next();
    for tick in 10..100 {
        let outsiders = held.iter().filter(|&&until| until > tick).count();
        let working = finishes
            .iter()
            .filter(|&&finish| finish.is_some_and(|at| at > tick))
            .count();
        for _ in outsiders + working..places {
            if let Some(id) = next {
                finishes[id] = Some(tick + duration[id]);
                next = queue.next();
            }
        }
        if let Some(finish) = finishes[0] {
            return finish - 10;
        }
    }
    panic!("места не освободились");
}

#[test]
fn random_campaign_pairs_match_tick_model_for_one_two_and_three_places() {
    let mut state = 0x5678_019a_bcde_f123_u64;
    let mut sample = |n: u64| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        (state >> 32) % n
    };
    for lane in ["authors", "reviewers"] {
        let role = if lane == "authors" {
            "author"
        } else {
            "review"
        };
        let resource = format!(r#""{lane}""#);
        for places in 1..=3 {
            for _ in 0..256 {
                let arrival = [sample(10), sample(10)];
                let duration = [1 + sample(18), 1 + sample(18)];
                let held: Vec<_> = (0..sample(places as u64 + 1)).map(|_| sample(24)).collect();
                let until = held
                    .iter()
                    .map(|t| format!(r#""{t}""#))
                    .collect::<Vec<_>>()
                    .join(",");
                let a = card("a", 0, "", &[work(role, &resource, duration[0])])
                    .replace(r#""required":true"#, r#""campaign":"a","required":true"#);
                let b = card("b", 0, "", &[work(role, &resource, duration[1])]).replace(
                    r#""required":true,"visible":true"#,
                    r#""campaign":"b","required":false,"visible":false"#,
                );
                let (a_last, b_last) = (arrival[0], arrival[1]);
                let campaigns = format!(
                    r#","focus_campaign":"a","campaigns":[{{"id":"a","started_ms":"0","last_author":["{a_last}",1],"last_review":["{a_last}",1]}},{{"id":"b","started_ms":"0","last_author":["{b_last}",1],"last_review":["{b_last}",1]}}]"#
                );
                let request = input(
                    &[a, b],
                    &[pool(lane, &places.to_string(), &until)],
                    100,
                    &campaigns,
                )
                .replace(r#""as_of_ms":"0""#, r#""as_of_ms":"10""#);
                let expected = pair_by_ticks(places, &held, arrival, duration).to_string();
                pair(ready(&reply(&request)), [&expected, &expected]);
            }
        }
    }
}
