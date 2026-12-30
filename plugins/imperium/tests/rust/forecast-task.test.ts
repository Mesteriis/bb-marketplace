import { beforeAll, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { canonicalBytes } from "../../src/core/federation/protocol/canonical-json.ts";
import { buildCoreWasm, loadRawHost } from "../support/rust-artifact.ts";

function corpus(name: string) {
  return JSON.parse(
    readFileSync(
      new URL(
        "../../docs/architecture/forecast-" + name + ".json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
}
const vectors = [...corpus("wire-v1"), ...corpus("wire-t754")].filter(
  (x) => x.request.op !== "forecast_graph",
);
const request = (name = "analytic") =>
  structuredClone(vectors.find((x) => x.name === name).request);
let host: Awaited<ReturnType<typeof loadRawHost>>;
let bytes: Uint8Array;
beforeAll(async () => {
  bytes = buildCoreWasm().bytes;
  host = await loadRawHost(bytes);
}, 120000);

function raw(input: string) {
  const reply = host.call(new TextEncoder().encode(input));
  expect(reply.status).toBe(0);
  return Buffer.from(reply.output);
}
const call = (input: unknown) =>
  JSON.parse(raw(JSON.stringify(input)).toString());

for (const vector of vectors) {
  it(
    "ADR15: " + vector.name + " — канонические байты после перезапуска",
    async () => {
      const expected = Buffer.from(canonicalBytes(vector.response));
      expect(raw(JSON.stringify(vector.request))).toEqual(expected);
      host = await loadRawHost(bytes);
      expect(raw(JSON.stringify(vector.permutation ?? vector.request))).toEqual(
        expected,
      );
    },
  );
}

const hour = (value: number) => String(value * 3600000);
const stage = ["author", 1];
const estimate = {
  node: 0,
  plan_rev: 1,
  rev: 1,
  author: "u",
  attempt: null,
  stages: [stage],
  seconds: [128, 128, 128],
  hard: true,
  work_type: "bug",
  dictionary: 1,
  source_ts: "0",
  received_ts: "0",
  seq: 0,
};
function goldenInput(input: {
  as_of: number;
  horizon: number;
  tasks: { spent: number; durations: number[][] }[];
}) {
  const r = request("repeat"),
    p = r.payload,
    task = input.tasks[0];
  p.as_of_ms = hour(input.as_of);
  p.horizon_ms = hour(input.horizon);
  p.nodes[0].route[0].spent_ms = hour(task.spent);
  p.factors[0].options = task.durations.map(([t, w], i) => [
    String(i),
    w,
    hour(t),
  ]);
  return r;
}
for (const { id, input, expected } of corpus("golden")) {
  if (!/^[367](\.|$)/.test(id)) continue;
  it.each(["bb", "development"])("ADR15:T653 " + id + " %s", (domain) => {
    const r = goldenInput(input);
    r.payload.domain = domain;
    if (input.events) {
      const seen = new Map();
      for (const [key, source, received, h] of input.events) {
        seen.set(key, {
          ...estimate,
          rev: key === "a" ? 1 : 2,
          source_ts: hour(source),
          received_ts: hour(received),
          seconds: [h * 3600, h * 3600, h * 3600],
        });
      }
      r.payload.estimates = [...seen.values()];
      r.payload.factors = [];
      expect(call(r).result.distribution.points).toEqual([
        [hour(input.tasks[0].durations[0][0]), 1],
      ]);
    }
    const { pair, conditional, distribution } = call(r).result;
    if (id === "6") expect(distribution.points).toHaveLength(100);
    expect(conditional).toBeNull();
    expect(
      [pair.p50, pair.p90].map((x) =>
        x.status === "value" ? Number(x.remaining_ms) / 3600000 : x.status,
      ),
    ).toEqual(expected.q);
    expect(
      pair.mass.map(([t, w]: [string, number]) => [
        t === "beyond" ? t : Number(t) / 3600000,
        w,
      ]),
    ).toEqual(expected.mass);
  });
}

it("ADR15: ошибки версии, формы, диапазона, оценки и ссылок", () => {
  const r = request(),
    p = r.payload;
  for (const [change, code] of [
    [{ v: 2 }, "unsupported_schema"],
    [{ extra: null }, "invalid_request"],
    [{ origins: null }, "invalid_request"],
    [{ domain: "other" }, "unsupported_value"],
    [{ as_of_ms: "01" }, "invalid_request"],
    [{ as_of_ms: "9007199254740991" }, "limit_exceeded"],
    [{ target: [2, stage] }, "invalid_input"],
    [{ estimates: [{ ...estimate, seconds: [4, 3, 5] }] }, "invalid_estimate"],
    [{ edges: [[0, 0, "blocks"]] }, "task_graph_corrupt"],
  ] as const)
    expect(call({ ...r, payload: { ...p, ...change } }).error.code).toBe(code);
  expect(
    JSON.parse(raw(JSON.stringify(r).replace("120,", "120.5,")).toString())
      .error.message_key,
  ).toBe("core.codec.number_format");
  p.as_of_ms = "9007199254740990";
  p.horizon_ms = "1";
  p.nodes[0].route[0].duration = null;
  expect(call(r).result.pair.p50.reasons[0][0]).toBe("no_estimate");
});
function historyRequest(n: number) {
  const r = request(),
    p = r.payload;
  p.nodes[0].route[0].duration = null;
  p.estimates = [structuredClone(estimate)];
  p.history = Array.from({ length: n }, (_, i) => ({
    id: String(i),
    project: "P",
    key: stage,
    type: "bug",
    bucket: 7,
    profile: null,
    received_ts: "0",
    active_ms: String((i + 1) * 100000),
    state: "complete",
  }));
  return r;
}
function approve(p: ReturnType<typeof request>, bucket: number | null) {
  const window_hash = createHash("sha256")
    .update(canonicalBytes([...p.history].reverse()))
    .digest("hex");
  p.approvals = [
    {
      domain: "bb",
      project: "P",
      stage: "author",
      type: "bug",
      bucket,
      window_hash,
      method_rev: 1,
      approved_by: "o",
      approved_at: "0",
    },
  ];
}
it("ADR15: допуск привязан к окну до отбора", () => {
  const r = historyRequest(10),
    p = r.payload;
  expect(call(r).result.source).toBe("estimate");
  approve(p, 7);
  expect(call(r).result).toMatchObject({
    source: "history_exact",
    n: 10,
    pair: { p50: { remaining_ms: "500000" }, p90: { remaining_ms: "900000" } },
  });
  p.history[0].id = "z";
  expect(call(r).result.source).toBe("estimate");
  expect(call(historyRequest(2001)).error.code).toBe("limit_exceeded");
});
it("ADR15: пороги ступеней", () => {
  const r = historyRequest(8),
    p = r.payload;
  p.estimates[0].seconds = [127, 127, 127];
  for (let i = 0; i < 4; i++) p.history[i].bucket = 7;
  for (let i = 4; i < 8; i++) p.history[i].bucket = 6;
  approve(p, null);
  expect(call(r).result).toMatchObject({ source: "history_type", n: 8 });
  p.history.push({ ...p.history[7], id: "8" });
  approve(p, 6);
  expect(call(r).result).toMatchObject({ source: "history_exact", n: 5 });
});
function journal() {
  const r = request("order-conflict"),
    p = r.payload;
  const x = p.events[0];
  p.nodes[0].state = "open";
  p.events = [
    { ...x, rev: 1, data: { ...x.data, from: null, to: "running" } },
    {
      ...x,
      id: "z",
      seq: 2,
      origin_seq: 2,
      rev: null,
      kind: "turn",
      data: {
        thread_id: "h",
        turn_id: "u",
        turn_no: 1,
        seq: 1,
        kind: "start",
        through_ms: "5000",
      },
    },
  ];
  p.estimates = [structuredClone(estimate)];
  return r;
}
it("ADR15:T754-02 признаки, поздний старт, повтор и разрыв", () => {
  const r = journal(),
    p = r.payload;
  const row = () => call(r).result.rows[0];
  expect(row()).toMatchObject({
    active_ms: "4000",
    original_rev: 1,
    current_rev: 1,
    profile: "p1",
    type: "bug",
    bucket: 7,
  });
  p.events[0].data.profile = "p2";
  expect(row()).toMatchObject({ type: "bug", profile: "p2" });
  p.nodes[0].labels = ["docs"];
  expect(row()).toMatchObject({ type: "bug", profile: "p2" });
  p.estimates[0] = { ...estimate, work_type: "docs" };
  expect(row().type).toBe("docs");
  p.events[0].data.profile = null;
  p.estimates[0] = { ...estimate, work_type: null, dictionary: null };
  expect(row()).toMatchObject({ type: null, bucket: 7, profile: null });
  p.estimates = [];
  expect(row()).toMatchObject({
    original_rev: null,
    current_rev: null,
    type: null,
    bucket: null,
    profile: null,
  });
  p.estimates = [{ ...estimate, source_ts: "2000", received_ts: "2000" }];
  p.events[0].received_ts = "3000";
  expect(row().original_rev).toBeNull();
  p.events.push(p.events[1]);
  expect(row().active_ms).toBe("4000");
  p.events[1].data.through_ms = "4999";
  expect(row()).toMatchObject({
    complete: false,
    active_ms: null,
    elapsed_ms: null,
  });
});

it("ADR15: отсутствие оценки, мягкий хвост, исчерпание и условие", () => {
  const r = request(),
    p = r.payload,
    s = p.nodes[0].route[0];
  s.duration = null;
  expect(call(r).result.pair.p50.reasons).toEqual([
    ["no_estimate", "A", stage],
  ]);
  s.duration = [1, 1, 1, false];
  expect(call(r).result.pair.p90.reasons).toEqual([
    ["tail_unknown", "A", stage],
  ]);
  s.duration = [1, 1, 1, true];
  s.spent_ms = "2000";
  expect(call(r).result.pair.p50.status).toBe("reestimate");
  p.blocks = [[0, "owner", null]];
  expect(call(r).result).toMatchObject({
    pair: { p50: { status: "unknown" } },
    conditional: {
      conditions: [["release", "A", null]],
      pair: { p90: { status: "reestimate" } },
    },
  });
  s.spent_ms = "0";
  expect(call(r).result.conditional.pair.p50).toMatchObject({
    at_ms: null,
    remaining_ms: "1000",
  });
});
it("ADR15: пауза не сокращает календарный интервал, явный gap исключает образец", () => {
  const r = journal(),
    p = r.payload,
    start = p.events[1];
  p.origins = [["bb", 4]];
  p.seq = 4;
  const pause = {
    ...start,
    id: "p",
    seq: 3,
    origin_seq: 3,
    source_ts: "2000",
    data: { ...start.data, kind: "pause", seq: 2 },
  };
  p.events.push(pause);
  expect(call(r).result.rows[0]).toMatchObject({
    active_ms: "1000",
    elapsed_ms: "4000",
    intervals: [["running", "1000", "2000"]],
  });
  p.events.push({
    ...pause,
    id: "g",
    seq: 4,
    origin_seq: 4,
    kind: "attempt.activity_gap",
    data: { start_ms: "2000", end_ms: "3000", reason: "unverified_turn" },
  });
  expect(call(r).result.gaps).toEqual([["incomplete", "A", stage]]);
});
it("ADR15: конфликт позиции и конфликт профиля", () => {
  const r = journal(),
    p = r.payload;
  p.events.push({ ...p.events[0], id: "other" });
  expect(call(r).error.code).toBe("invalid_input");
  p.origins = [["bb", 3]];
  p.events[2].origin_seq = 3;
  p.events[2].data = { ...p.events[0].data, profile: "p3" };
  expect(call(r).error.code).toBe("invalid_input");
});
it("ADR15: пересечение предела времени и неверный размер", () => {
  const r = request(),
    p = r.payload;
  p.as_of_ms = "9007199254740990";
  p.horizon_ms = "2";
  expect(call(r).error.code).toBe("limit_exceeded");
  p.as_of_ms = "0";
  p.nodes[0].route[0].duration = [1, 2, 31536001, true];
  expect(call(r).error.code).toBe("invalid_estimate");
});
it("ADR15: порядок вариантов и вес за безопасным пределом", () => {
  const r = request("repeat"),
    options = r.payload.factors[0].options;
  options[0][1] = 9007199254740991;
  options.reverse();
  expect(call(r).result).toMatchObject({
    distribution: {
      points: [
        ["1000", 9007199254740991],
        ["1000", 3],
      ],
    },
    pair: { mass: [["1000", "9007199254740994"]] },
  });
});
it("ADR15: запоздалый старт виден только на новом срезе", () => {
  const r = journal(),
    p = r.payload;
  p.estimates = [{ ...estimate, received_ts: "2000", source_ts: "2000" }];
  for (const event of p.events) event.received_ts = "3000";
  p.as_of_ms = "2000";
  const old = call(r);
  expect(old.result.rows).toEqual([]);
  p.as_of_ms = "3000";
  expect(call(r).result.rows[0]).toMatchObject({
    original_rev: null,
    current_rev: 1,
  });
  p.as_of_ms = "2000";
  expect(call(r)).toEqual(old);
});
it("ADR15: отсутствующий узел оценки не превращается в пустой прогноз", () => {
  const r = request();
  r.payload.estimates = [{ ...estimate, node: 4294967296 }];
  expect(call(r).error.code).toBe("invalid_input");
});
it("ADR15: после разрыва последовательности ходов нет численного ответа", () => {
  const r = journal();
  r.op = "forecast_task";
  r.payload.target = [0, stage];
  expect(call(r).result.pair.p50.remaining_ms).toBe("124000");
  r.payload.events[1].data.seq = 2;
  expect(call(r).result.pair).toMatchObject({
    mass: [],
    p50: { status: "unknown", reasons: [["incomplete", "A", stage]] },
  });
});
it("ADR15: исполняемая стадия без покрытия не получает искусственный ноль", () => {
  const r = request();
  r.payload.nodes[0].route[0].state = "running";
  expect(call(r).result.pair.p50.reasons).toEqual([["incomplete", "A", stage]]);
});
it("ADR15: обязательные поля реального ответа без условия и сравнения", () => {
  const response = call(request());
  expect(response.result).toHaveProperty("conditional", null);
  expect(response.result).toHaveProperty("delta", null);
  expect(response).toEqual(vectors.find((x) => x.name === "analytic").response);
});
it("ADR15: пропуск ревизии и повтор той же границы хода", () => {
  const r = journal(),
    p = r.payload;
  p.origins = [["bb", 3]];
  p.seq = 3;
  p.events.push({ ...p.events[1], id: "retry", origin_seq: 3, seq: 3 });
  expect(call(r).result.rows[0].active_ms).toBe("4000");
  p.events[2] = {
    ...p.events[0],
    id: "exit",
    origin_seq: 3,
    seq: 3,
    rev: 3,
    source_ts: "4000",
    received_ts: "4000",
    data: { ...p.events[0].data, from: "running", to: "finished" },
  };
  expect(call(r).result.rows[0].active_ms).toBeNull();
});
it("ADR15: интервал разработки задан журналом без хода BB", () => {
  const r = journal(),
    p = r.payload;
  p.domain = "development";
  p.events = [
    {
      ...p.events[0],
      kind: "interval",
      data: { category: "running", start_ms: "1000", end_ms: null },
    },
  ];
  expect(call(r).result.rows[0]).toMatchObject({
    active_ms: "4000",
    elapsed_ms: "4000",
    original_rev: 1,
  });
});
it("ADR15: слепок словаря обязателен при известном типе", () => {
  const r = journal();
  r.payload.estimates[0].dictionary = null;
  expect(call(r).error.code).toBe("invalid_input");
});
it("ADR15: нормализация индекса и пустой срез", () => {
  const r = journal(),
    p = r.payload;
  p.nodes.unshift({ ...p.nodes[0], id: "Z" });
  p.members = [1];
  p.estimates[0].node = 1;
  for (const e of p.events) e.node = 1;
  expect(call(r).result.rows[0]).toMatchObject({ node: 0, active_ms: "4000" });
  p.seq = 0;
  expect(call(r).result).toEqual({ v: 1, rows: [], gaps: [] });
});

function asTask(r: ReturnType<typeof journal>) {
  return {
    ...r,
    op: "forecast_task",
    payload: { ...r.payload, target: [0, stage] },
  };
}
function incomplete(r: ReturnType<typeof journal>) {
  expect(call(r).result.rows[0]).toMatchObject({
    complete: false,
    active_ms: null,
    elapsed_ms: null,
    intervals: [],
  });
  const pos = {
    status: "unknown",
    remaining_ms: null,
    at_ms: null,
    reasons: [["incomplete", "A", stage]],
  };
  expect(call(asTask(r)).result.pair).toEqual({ p50: pos, p90: pos, mass: [] });
}
it.each([null, 2])(
  "T818-01: первая ревизия %s не доказывает создание",
  (rev) => {
    const r = journal();
    r.payload.events[0].rev = rev;
    incomplete(r);
  },
);
it("T818-01: отсутствует создание попытки", () => {
  const r = journal();
  r.payload.events[0].data.from = "queued";
  incomplete(r);
});
function ended() {
  const r = journal(),
    p = r.payload;
  const start = p.events[1];
  p.seq = 4;
  p.origins = [["bb", 4]];
  start.data.through_ms = "1000";
  p.events.push({
    ...start,
    id: "end",
    origin_seq: 3,
    seq: 3,
    source_ts: "2000",
    data: { ...start.data, kind: "end", seq: 2, through_ms: "2000" },
  });
  return r;
}
it("T819-01: конец хода не закрывает попытку", () => {
  const r = ended(),
    p = r.payload;
  incomplete(r);
  const state = p.events[0];
  p.events.push({
    ...state,
    id: "finish",
    origin_seq: 4,
    seq: 4,
    rev: 2,
    source_ts: "2000",
    data: { ...state.data, from: "running", to: "finished" },
  });
  expect(call(r).result.rows[0]).toMatchObject({
    complete: true,
    active_ms: "1000",
  });
});
it("T819-01: более позднее доказательство закрывает gap на новом срезе", () => {
  const r = journal(),
    p = r.payload,
    start = p.events[1];
  p.seq = 4;
  p.origins = [["bb", 4]];
  start.data.through_ms = "1000";
  p.events.push({
    ...start,
    id: "gap",
    origin_seq: 3,
    seq: 3,
    source_ts: "2000",
    data: { start_ms: "1000", end_ms: "2000", reason: "unverified_turn" },
    kind: "attempt.activity_gap",
  });
  incomplete(r);
  p.events.push({
    ...start,
    id: "end",
    seq: 4,
    origin_seq: 4,
    source_ts: "3000",
    received_ts: "5000",
    data: { ...start.data, seq: 2, kind: "end", through_ms: "5000" },
  });
  expect(call(r).result.rows[0]).toMatchObject({
    complete: true,
    active_ms: "2000",
  });
  expect(call(asTask(r)).result.pair.p90.remaining_ms).toBe("126000");
});
it("T819-02: ожидание старта сохраняет активную тройку", () => {
  const r = request();
  r.payload.blocks = [[0, "owner", "8000"]];
  expect(call(r).result).toMatchObject({
    distribution: { triangle_ms: ["60000", "120000", "300000"] },
    pair: {
      p50: { remaining_ms: "161031", at_ms: "161031" },
      p90: { remaining_ms: "242274", at_ms: "242274" },
    },
  });
});
it("T819-02: последняя граница старта и горизонт включительно", () => {
  const r = request("repeat"),
    p = r.payload;
  p.as_of_ms = "1000";
  p.blocks = [
    [0, "a", "4000"],
    [0, "b", "8000"],
  ];
  p.horizon_ms = "8000";
  expect(call(r).result).toMatchObject({
    distribution: {
      points: [
        ["1000", 2],
        ["1000", 3],
      ],
    },
    pair: { p50: { remaining_ms: "8000", at_ms: "9000" }, mass: [["8000", 5]] },
  });
  p.horizon_ms = "7999";
  expect(call(r).result.pair).toMatchObject({
    p90: { status: "beyond" },
    mass: [["beyond", 5]],
  });
});
it("T819-03: порядок причин в байтах обеих позиций и gaps", () => {
  const r = request();
  r.payload.nodes[0].route[0].spent_ms = null;
  r.payload.blocks = [[0, "owner", null]];
  const reasons = [
    ["incomplete", "A", stage],
    ["blocked", "A", null],
  ];
  const pos = { status: "unknown", at_ms: null, remaining_ms: null, reasons };
  const result = call(r).result;
  expect(canonicalBytes([result.pair, result.gaps])).toEqual(
    canonicalBytes([{ p50: pos, p90: pos, mass: [] }, reasons]),
  );
});
function rejected(r: ReturnType<typeof request>) {
  expect(call(r)).toEqual({
    abi: 1,
    schema: 1,
    ok: false,
    error: {
      code: "invalid_input",
      message_key: "core.forecast.invalid_input",
      params: {},
    },
  });
}
it.each([
  ["block", "Z", null],
  ["capacity", "Z", 1],
])("T819-04: ссылка %s на отсутствующий объект", (kind, id, n) => {
  const r = request();
  r.payload.comparison = [kind, id, n];
  rejected(r);
});
it("T819-04: тройка и фактор одной стадии", () => {
  const r = request("repeat");
  r.payload.nodes[0].route[0].duration = [2, 2, 2, true];
  rejected(r);
});
it("T818-03: повтор блока", () => {
  const r = request();
  r.payload.blocks = [
    [0, "owner", null],
    [0, "owner", null],
  ];
  rejected(r);
});
it("T818-03: повтор простоя", () => {
  const r = request();
  r.payload.resources[0].outages = [
    ["1", "2"],
    ["1", "2"],
  ];
  rejected(r);
});
it("T818-03: повтор допуска окна", () => {
  const r = historyRequest(8);
  approve(r.payload, 7);
  r.payload.approvals.push(r.payload.approvals[0]);
  rejected(r);
});
it("T819-05: конфликт позиции до цикла", () => {
  const r = request("order-conflict");
  r.payload.events[1].origin_seq = 1;
  r.payload.edges = [[0, 0, "blocks"]];
  rejected(r);
});
it("G12 T818-04 M4: исчерпание непрерывного треугольника", () => {
  const r = request();
  r.payload.nodes[0].route[0].spent_ms = "300000";
  expect(call(r).result.pair).toMatchObject({
    mass: [],
    p50: { status: "reestimate", reasons: [["exhausted", "A", stage]] },
    p90: { status: "reestimate", reasons: [["exhausted", "A", stage]] },
  });
});
it("G12 T818-04 M8: для хэша сначала время, затем id", () => {
  const r = historyRequest(5),
    p = r.payload;
  p.as_of_ms = "3";
  p.history[4].id = "a";
  p.history[0].id = "z";
  p.history[4].received_ts = "3";
  p.history[0].received_ts = "0";
  p.history[1].received_ts = "1";
  p.history[2].received_ts = "2";
  p.history[3].received_ts = "2";
  approve(p, 7);
  p.history.reverse();
  expect(call(r).result).toMatchObject({ source: "history_exact", n: 5 });
});
for (const [labels, dictionary, work_type, source, n] of [
  [["bug", "other"], 1, "bug", "history_exact", 8],
  [["other"], 1, null, "estimate", 0],
  [["bug", "docs"], 1, null, "estimate", 0],
  [["bug"], null, null, "estimate", 0],
] as const) {
  it("ADR15:D160 снимок " + labels.join(","), () => {
    const r = historyRequest(8),
      p = r.payload;
    approve(p, 7);
    p.nodes[0].labels = labels;
    p.estimates[0] = { ...estimate, dictionary, work_type };
    const before = call(r);
    expect(before.result).toMatchObject({ source, n });
    p.nodes[0].labels = ["docs"];
    expect(call(r)).toEqual(before);
  });
}

function runningJournal() {
  const r = journal(),
    step = r.payload.nodes[0].route[0];
  step.state = "running";
  step.spent_ms = null;
  expect(call(asTask(r)).result.pair.p50.remaining_ms).toBe("124000");
  return r;
}
it("T840-01: только ходы без журнала состояний", () => {
  const r = runningJournal();
  r.payload.events.shift();
  incomplete(r);
});
it("T840-01: в BB интервал без состояний не служит доказательством", () => {
  const r = runningJournal(),
    p = r.payload;
  p.events = [
    {
      ...p.events[0],
      kind: "interval",
      data: { category: "running", start_ms: "1000", end_ms: null },
    },
  ];
  incomplete(r);
});
it("T840-01: running без начала работы в журнале", () => {
  const r = runningJournal();
  r.payload.events[0].data.to = "dispatching";
  incomplete(r);
});
it("T840-01: running без начала хода", () => {
  const r = runningJournal();
  r.payload.events.pop();
  incomplete(r);
});
it("T840-01: running без событий даже при числовом снимке", () => {
  const r = runningJournal();
  r.payload.events = [];
  r.payload.nodes[0].route[0].spent_ms = "4000";
  const pos = {
    status: "unknown",
    remaining_ms: null,
    at_ms: null,
    reasons: [["incomplete", "A", stage]],
  };
  expect(call(asTask(r)).result.pair).toEqual({ p50: pos, p90: pos, mass: [] });
});
it("T840-01: разрыв rev внутри журнала", () => {
  const r = runningJournal(),
    p = r.payload,
    x = p.events[0];
  p.seq = 3;
  p.origins = [["bb", 3]];
  p.events.push({
    ...x,
    id: "next",
    seq: 3,
    origin_seq: 3,
    rev: 3,
    source_ts: "2000",
    data: { ...x.data, from: "running" },
  });
  incomplete(r);
});
it("T840-01: разрыв seq хода в обеих операциях", () => {
  const r = runningJournal();
  r.payload.events[1].data.seq = 2;
  incomplete(r);
});
it("T840-01: ход не расширяет доказанный интервал running", () => {
  const r = runningJournal(),
    p = r.payload;
  p.events[0].source_ts = "2000";
  p.events[1].origin_seq = 1;
  p.events[0].origin_seq = 2;
  expect(call(r).result.rows[0]).toMatchObject({
    complete: true,
    active_ms: "3000",
    intervals: [["running", "2000", "5000"]],
  });
  expect(call(asTask(r)).result.pair.p90.remaining_ms).toBe("125000");
});
for (const [name, q50, q90] of [
  ["analytic", "161031", "242274"],
  ["repeat", "9000", "9000"],
] as const) {
  it("T840-02: снятие всех блоков " + name, () => {
    const r = request(name),
      p = r.payload;
    p.blocks = [
      [0, "owner", "8000"],
      [0, "other", "3000"],
    ];
    const base = call(r).result;
    expect(base.pair).toMatchObject({
      p50: { remaining_ms: q50 },
      p90: { remaining_ms: q90 },
    });
    p.comparison = ["block", "A", null];
    expect(call(r).result).toEqual({
      ...base,
      delta: ["-8000", "-8000"],
      limits: [],
    });
  });
}
it("T840-02: неизвестная или запредельная позиция исключает дельту", () => {
  const r = request(),
    p = r.payload;
  p.comparison = ["block", "A", null];
  p.blocks = [[0, "owner", "8000"]];
  p.horizon_ms = "240000";
  expect(call(r).result).toMatchObject({
    pair: { p50: { status: "value" }, p90: { status: "beyond" } },
    delta: null,
  });
  p.blocks[0][2] = null;
  expect(call(r).result).toMatchObject({
    pair: { p50: { status: "unknown" } },
    delta: null,
  });
  p.blocks[0][2] = "8000";
  p.nodes[0].route[0].spent_ms = null;
  expect(call(r).result).toMatchObject({
    pair: { p50: { status: "unknown" } },
    delta: null,
  });
});
it("T840-02: снятие истёкшего блока даёт нулевую дельту", () => {
  const r = request("repeat"),
    p = r.payload;
  p.as_of_ms = "10000";
  p.blocks = [[0, "owner", "8000"]];
  p.comparison = ["block", "A", null];
  expect(call(r).result.delta).toEqual(["0", "0"]);
});
it("G11 T840-03: отсутствие модели независимо от покрытия и блока", () => {
  const r = request(),
    p = r.payload,
    s = p.nodes[0].route[0];
  s.duration = null;
  s.spent_ms = null;
  const first = ["incomplete", "A", stage],
    last = ["no_estimate", "A", stage];
  const both = [first, last],
    all = [first, ["blocked", "A", null], last];
  expect(call(r).result).toMatchObject({
    gaps: both,
    gap_count: 2,
    pair: { p50: { reasons: both }, p90: { reasons: both } },
  });
  p.blocks = [[0, "owner", null]];
  expect(call(r).result).toMatchObject({
    gaps: all,
    gap_count: 3,
    pair: {
      p50: { status: "unknown", reasons: all },
      p90: { status: "unknown", reasons: all },
    },
    conditional: { pair: { p50: { reasons: both }, p90: { reasons: both } } },
  });
});
it.each(["duration", "outcome"])(
  "T839-02: %s не может ссылаться на общий ресурс",
  (kind) => {
    const r = request("repeat"),
      factor = r.payload.factors[0];
    factor.key = [kind, "author", "", 0];
    if (kind === "outcome")
      factor.options = [
        ["pass", 1, null],
        ["return", 1, null],
      ];
    rejected(r);
  },
);
it("T840-01: только создание в queued не доказывает running", () => {
  const r = runningJournal(),
    p = r.payload;
  p.events.pop();
  p.events[0].data.to = "queued";
  const pos = {
    status: "unknown",
    remaining_ms: null,
    at_ms: null,
    reasons: [["incomplete", "A", stage]],
  };
  expect(call(asTask(r)).result.pair).toEqual({ p50: pos, p90: pos, mass: [] });
});
it("G11 T840-03: мягкая граница без хвоста и без покрытия", () => {
  const r = request(),
    s = r.payload.nodes[0].route[0];
  s.spent_ms = null;
  s.duration[3] = false;
  expect(call(r).result.gaps).toEqual([
    ["incomplete", "A", stage],
    ["tail_unknown", "A", stage],
  ]);
});

// D183. События в порядке источника, регистрация независимо от data.seq и rev.
function stateEvent(
  rev: number | null,
  from: string | null,
  to: string,
  time: number,
) {
  return {
    kind: "attempt.state_changed",
    rev,
    source_ts: String(time),
    data: { from, to, profile: "p1", confidence: "observed" },
  };
}
function boundary(
  kind: string,
  time: number,
  seq: number,
  through = 5000,
  id = "u",
  no = 1,
  thread = "h",
) {
  return {
    kind: "turn",
    rev: null,
    source_ts: String(time),
    data: {
      kind,
      thread_id: thread,
      turn_id: id,
      turn_no: no,
      seq,
      through_ms: String(through),
    },
  };
}
function gapEvent(rev: number | null = 3) {
  return {
    kind: "attempt.activity_gap",
    rev,
    source_ts: "2000",
    data: { start_ms: "1000", end_ms: "2000", reason: "unverified_turn" },
  };
}
function intervalEvent(start = 1000, end: string | null = null) {
  return {
    kind: "interval",
    rev: null,
    source_ts: String(start),
    data: { category: "running", start_ms: String(start), end_ms: end },
  };
}
const queued = stateEvent(1, null, "queued", 0),
  dispatching = stateEvent(2, "queued", "dispatching", 500),
  running = stateEvent(3, "dispatching", "running", 1000);
const states = [queued, dispatching, running],
  direct = stateEvent(1, null, "running", 1000);
const start = boundary("start", 1000, 1),
  short = boundary("start", 1000, 1, 1000),
  endTurn = boundary("end", 2000, 2, 2000),
  pauseTurn = boundary("pause", 2000, 2, 2000);
const J = [...states, start],
  O = [...states, short, endTurn, stateEvent(4, "running", "stopped", 2000)];
const N = [
  stateEvent(1, null, "queued", 2500),
  stateEvent(2, "queued", "dispatching", 2750),
  stateEvent(3, "dispatching", "running", 3000),
  boundary("start", 3000, 1, 5000, "v", 1, "i"),
].map((e) => ({ ...e, attempt: "w" }));
function coverage(events: object[] = J, status = "running") {
  const r = journal(),
    p = r.payload;
  Object.assign(p.nodes[0].route[0], { state: status, spent_ms: null });
  p.horizon_ms = "200000";
  p.events = events.map((event, i) => ({
    ...p.events[0],
    id: "e" + i,
    seq: i + 1,
    origin_seq: i + 1,
    received_ts: "5000",
    ...structuredClone(event),
  }));
  p.seq = events.length;
  p.origins = [["bb", events.length]];
  return r;
}
const hole = [["incomplete", "A", stage]];
function unknownStage(r: ReturnType<typeof journal>) {
  const pos = {
    status: "unknown",
    remaining_ms: null,
    at_ms: null,
    reasons: hole,
  };
  for (const spent_ms of [null, "4000"]) {
    const task = asTask(structuredClone(r));
    task.payload.nodes[0].route[0].spent_ms = spent_ms;
    expect(call(task).result).toMatchObject({
      pair: { p50: pos, p90: pos, mass: [] },
      gaps: hole,
    });
  }
}
function checkRows(r: ReturnType<typeof journal>, active: (string | null)[]) {
  const result = call(r).result;
  expect(result.gaps).toEqual(active.includes(null) ? hole : []);
  expect(result.rows).toMatchObject(
    active.map((ms) =>
      ms === null
        ? { complete: false, active_ms: null, elapsed_ms: null, intervals: [] }
        : { complete: true, active_ms: ms },
    ),
  );
}
function broken(
  name: string,
  events: object[],
  active: (string | null)[] = [null],
) {
  it(name, () => {
    const r = coverage(events);
    checkRows(r, active);
    unknownStage(r);
  });
}
function proven(
  name: string,
  events: object[],
  active: string[],
  remaining: string,
  status = "running",
) {
  it(name, () => {
    const r = coverage(events, status);
    checkRows(r, active);
    const pos = { status: "value", remaining_ms: remaining };
    expect(call(asTask(r)).result.pair).toMatchObject({
      p50: pos,
      p90: pos,
      mass: [[remaining, 1]],
    });
  });
}
proven("G01 J", J, ["4000"], "124000");
proven("G01 создание", [direct, start], ["4000"], "124000");
it("G01 повтор и календарный размах", () => {
  const r = coverage();
  r.payload.events.push(r.payload.events[0]);
  expect(call(r).result.rows[0]).toMatchObject({
    active_ms: "4000",
    elapsed_ms: "4000",
    intervals: [["running", "1000", "5000"]],
  });
  expect(call(asTask(r)).result.pair).toMatchObject({
    p50: { remaining_ms: "124000" },
    p90: { remaining_ms: "124000" },
  });
});
proven("G01 interval BB", [intervalEvent(0, "5000"), ...J], ["4000"], "124000");
proven(
  "G02 пересечение",
  [start, stateEvent(1, null, "running", 2000)],
  ["3000"],
  "125000",
);
proven(
  "G03 resume",
  [...states, short, pauseTurn, boundary("resume", 3000, 3)],
  ["3000"],
  "125000",
);
proven(
  "G03 pause",
  [...states, short, boundary("pause", 2000, 2)],
  ["1000"],
  "127000",
  "paused",
);
proven(
  "G04 новый ход",
  [...states, short, endTurn, boundary("start", 3000, 3, 5000, "v", 2)],
  ["3000"],
  "125000",
);
proven(
  "G04 закрытый ход",
  [...states, short, boundary("end", 2000, 2)],
  ["1000"],
  "127000",
);
const proof = boundary("end", 3000, 2);
for (const rev of [3, null]) {
  const stream = [...states, short, gapEvent(rev), proof];
  proven("G05 сверка " + rev, stream, ["2000"], "126000");
  it("G05 прежний срез " + rev, () => {
    const r = coverage(stream);
    r.payload.seq = 5;
    checkRows(r, [null]);
    unknownStage(r);
    checkRows(coverage(stream), ["2000"]);
    checkRows(r, [null]);
    unknownStage(r);
  });
}
const repair = [
  ...states,
  short,
  stateEvent(4, "running", "running", 2000),
  gapEvent(4),
];
proven("G06 правка", [...repair, proof], ["2000"], "126000");
proven(
  "G06 две правки",
  [...repair, stateEvent(5, "running", "running", 2500), proof],
  ["2000"],
  "126000",
);
proven("G07 перезапуск", [...O, ...N], ["1000", "2000"], "125000");
proven(
  "G07 терминальная правка",
  [...O, stateEvent(5, "stopped", "stopped", 2200), ...N],
  ["1000", "2000"],
  "125000",
);
const awaiting = stateEvent(4, "running", "awaiting_input", 3000);
proven("G08 ожидание", [...J, awaiting], ["2000"], "126000", "paused");
proven(
  "G08 возврат",
  [...J, awaiting, stateEvent(5, "awaiting_input", "running", 4000)],
  ["3000"],
  "125000",
);
it("G09 разработка", () => {
  const r = coverage([intervalEvent()]);
  r.payload.domain = "development";
  expect(call(r).result.rows[0]).toMatchObject({
    complete: true,
    active_ms: "4000",
    elapsed_ms: "4000",
  });
  expect(call(asTask(r)).result.pair).toMatchObject({
    p50: { remaining_ms: "124000" },
    p90: { remaining_ms: "124000" },
  });
});
broken("J01 пусто", [], []);
broken("J02 ход", [start]);
broken("J02 интервал", [intervalEvent()]);
broken("J02 оба", [intervalEvent(), start]);
broken("J03 нет создания", J.slice(1));
for (const rev of [2, null])
  broken("J03 первая " + rev, [{ ...direct, rev }, start]);
broken("J03 from", [
  { ...direct, data: { ...direct.data, from: "queued" } },
  start,
]);
for (const rev of [4, 2, null])
  broken("J04 ревизия " + rev, [
    queued,
    dispatching,
    { ...running, rev },
    start,
  ]);
broken("J04 null между состояниями", [
  queued,
  { ...dispatching, rev: null },
  running,
  start,
]);
broken("J04 from", [
  queued,
  dispatching,
  stateEvent(3, "lost", "running", 1000),
  start,
]);
for (const to of ["running", "unknown", "bogus"])
  broken("J05 queued " + to, [
    queued,
    stateEvent(2, "queued", to, 1000),
    start,
  ]);
broken("J05 повтор создания", [...J, stateEvent(4, null, "running", 2000)]);
for (const terminal of [
  "stopped",
  "finished",
  "failed_agent",
  "failed_infra",
  "superseded",
])
  broken("J06 " + terminal, [
    ...O.slice(0, -1),
    stateEvent(4, "running", terminal, 2000),
    stateEvent(5, terminal, "running", 3000),
  ]);
broken("J07 queued", [queued], ["0"]);
broken("J07 dispatching", [queued, dispatching]);
broken("J07 без running", [queued, dispatching, start]);
broken("J07 нет хода", states);
broken("J08 первая seq", [...states, boundary("start", 1000, 2)]);
broken("J08 пропуск", [...states, short, boundary("end", 2000, 3)]);
broken("J08 номер", [...states, boundary("start", 1000, 1, 5000, "u", 2)]);
broken("J08 thread", [
  ...states,
  short,
  boundary("end", 2000, 2, 5000, "u", 1, "i"),
]);
broken("J08 id", [...states, short, boundary("end", 2000, 2, 5000, "v")]);
for (const kind of ["pause", "end"])
  broken("J09 до start " + kind, [...states, boundary(kind, 1000, 1)]);
broken("J09 второй start", [
  ...states,
  short,
  boundary("start", 2000, 2, 5000, "v", 2),
]);
broken("J09 повтор pause", [
  ...states,
  short,
  pauseTurn,
  boundary("pause", 3000, 3),
]);
broken("J09 resume", [...states, short, boundary("resume", 2000, 2)]);
broken("J09 старый id", [
  ...states,
  short,
  endTurn,
  boundary("start", 3000, 3, 5000, "u", 2),
]);
broken("J09 номер", [
  ...states,
  short,
  endTurn,
  boundary("start", 3000, 3, 5000, "v", 3),
]);
broken("J10 4999", [...states, boundary("start", 1000, 1, 4999)]);
broken("J10 граница", [...states, boundary("start", 1000, 1, 999), proof]);
broken("J10 end", [...states, short, endTurn]);
broken("J10 pause", [...states, short, pauseTurn]);
it("J10 10 секунд", () => {
  const r = coverage([...states, short, endTurn]);
  r.payload.estimates[0].seconds = [10, 10, 10];
  checkRows(r, [null]);
  unknownStage(r);
});
broken("J11 часы", [...states, short, boundary("end", 900, 2)]);
broken("J11 интервал", [...J, intervalEvent(3000, "2000")]);
const conflict = request("order-conflict").payload.events;
broken("J11 конфликт", conflict);
broken("J11 обратная подача", [...conflict].reverse());
broken("J12 gap", [...J, gapEvent()]);
broken("J12 повтор", [...J, gapEvent(), start]);
broken("J12 два gap", [
  ...states,
  short,
  gapEvent(),
  boundary("end", 2000, 2),
  gapEvent(),
]);
for (const rev of [4, 5]) {
  broken("J13 H " + rev, [...states, short, gapEvent(rev), proof]);
  broken("J13 равенство " + rev, [
    ...states,
    short,
    gapEvent(rev),
    boundary("end", 2000, 2),
  ]);
  broken("J13 открытый " + rev, [
    ...states,
    short,
    gapEvent(rev),
    pauseTurn,
    boundary("resume", 3000, 3),
  ]);
}
broken("J14 нет 4", [
  ...states,
  short,
  gapEvent(5),
  stateEvent(5, "running", "running", 2500),
  proof,
]);
broken("J14 seq", [...states, short, gapEvent(), boundary("end", 3000, 3)]);
broken("J14 through", [
  ...states,
  short,
  gapEvent(),
  boundary("end", 3000, 2, 4999),
]);
for (const status of ["running", "paused"]) {
  for (const cut of [
    "нет",
    "queued",
    "received_ts",
    "source_ts",
    "seq",
    "origins",
  ]) {
    it("J15 " + status + " " + cut, () => {
      const r = coverage([...O, ...N], status),
        p = r.payload;
      if (cut === "нет") p.events = p.events.slice(0, 6);
      if (cut === "queued")
        p.events = [
          ...p.events.slice(0, 6),
          { ...p.events[6], source_ts: "3000" },
        ];
      if (cut === "origins") p.origins = [["bb", 6]];
      if (cut === "seq") p.seq = 6;
      if (cut.endsWith("_ts"))
        for (const event of p.events.slice(6)) event[cut] = "5001";
      checkRows(r, cut === "queued" ? ["1000", "0"] : ["1000"]);
      unknownStage(r);
    });
  }
}
broken("J16 без running", [...O, N[0], N[1], N[3]], ["1000", null]);
broken("J16 без хода", [...O, ...N.slice(0, 3)], ["1000", null]);
broken("J16 прошлая", [O[0], ...O.slice(2), ...N], [null, "2000"]);
broken("J17 две живых", [...J, ...N], ["4000", "2000"]);
for (const field of ["node", "plan_rev", "stage", "round"]) {
  it("J17 " + field, () => {
    const r = coverage([...O, ...N]),
      p = r.payload;
    const key = field === "stage" ? ["review", 1] : ["author", 2];
    if (field === "node") {
      p.nodes.push({ ...structuredClone(p.nodes[0]), id: "B" });
      p.members.push(1);
    }
    if (field === "stage" || field === "round")
      p.nodes[0].route.push({ ...p.nodes[0].route[0], key });
    for (const event of p.events.slice(6)) {
      if (field === "node") event.node = 1;
      else if (field === "plan_rev") event.plan_rev = 2;
      else event.stage = key;
    }
    checkRows(r, field === "plan_rev" ? ["1000"] : ["1000", "2000"]);
    unknownStage(r);
  });
}
for (const state of ["awaiting_input", "lost", "unknown", "stop_requested"])
  broken(
    "J18 " + state,
    [...J, stateEvent(4, "running", state, 3000)],
    ["2000"],
  );
broken("J05 unknown с возвратом", [
  queued,
  stateEvent(2, "queued", "unknown", 500),
  stateEvent(3, "unknown", "running", 1000),
  start,
]);
broken("J12 обратный gap", [
  ...states,
  short,
  {
    ...gapEvent(),
    data: { start_ms: "3000", end_ms: "2000", reason: "unverified_turn" },
  },
  proof,
]);
broken("J12 без ревизии и причины", [
  ...states,
  short,
  {
    ...gapEvent(null),
    data: { start_ms: "1000", end_ms: "2000", reason: "missing" },
  },
  proof,
]);
broken("J13 нулевая ревизия", [...states, short, gapEvent(0), proof]);
broken("J14 большой H", [...states, short, gapEvent(9007199254740991), proof]);

function rejectBoth(
  name: string,
  r: ReturnType<typeof request>,
  code = "invalid_input",
) {
  it(name, () => {
    expect(call(asTask(r)).error?.code).toBe(code);
    expect(
      call({
        ...r,
        op: "forecast_facts",
        payload: { ...r.payload, target: null },
      }).error?.code,
    ).toBe(code);
  });
}
for (const field of ["id", "origin_seq"]) {
  const r = coverage();
  r.payload.events[1][field] = r.payload.events[0][field];
  rejectBoth("V01 V04 " + field, r);
  if (field === "origin_seq") {
    const loop = structuredClone(r);
    loop.payload.edges = [[0, 0, "blocks"]];
    rejectBoth("V01 конфликт до цикла", loop);
  }
}
rejectBoth("V01 data.seq", coverage([...J, boundary("end", 2000, 1)]));
rejectBoth(
  "V01 profile",
  coverage([
    queued,
    dispatching,
    { ...running, data: { ...running.data, profile: "p2" } },
    start,
  ]),
);
for (const field of ["stage", "attempt"])
  for (const event of [running, gapEvent(), start]) {
    const r = coverage([
      queued,
      dispatching,
      running,
      short,
      gapEvent(),
      proof,
    ]);
    r.payload.events.find((e: { kind: string }) => e.kind === event.kind)[
      field
    ] = null;
    rejectBoth("V02 " + field + " " + event.kind, r);
  }
const noDictionary = coverage();
noDictionary.payload.estimates[0].dictionary = null;
rejectBoth("V02 словарь", noDictionary);
for (const id of ["absent", "Z"]) {
  const r = request();
  r.payload.comparison = ["block", id, null];
  rejectBoth("V03 " + id, r);
}
const blocksTwice = request();
blocksTwice.payload.blocks = [
  [0, "owner", null],
  [0, "owner", null],
];
rejectBoth("V04 блок", blocksTwice);
const outagesTwice = request();
outagesTwice.payload.resources[0].outages = [
  ["1", "2"],
  ["1", "2"],
];
rejectBoth("V04 простой", outagesTwice);
const approvalsTwice = historyRequest(8);
approve(approvalsTwice.payload, 7);
approvalsTwice.payload.approvals.push(approvalsTwice.payload.approvals[0]);
rejectBoth("V04 допуск", approvalsTwice);
const labelsTwice = request();
labelsTwice.payload.nodes[0].labels = ["bug", "bug"];
rejectBoth("V04 метка", labelsTwice);
const estimatesTwice = coverage();
estimatesTwice.payload.estimates.push(estimate);
rejectBoth("V04 ревизия", estimatesTwice);
const doubleModel = request("repeat");
doubleModel.payload.nodes[0].route[0].duration = [2, 2, 2, true];
rejectBoth("V05 тройка", doubleModel);
function outcomeRequest() {
  const r = request("repeat");
  r.payload.nodes[0].route[0].outcome = "factor";
  r.payload.factors = [
    {
      key: ["outcome", "A", "author", 1],
      options: [
        ["pass", 1, null],
        ["return", 1, null],
      ],
    },
  ];
  return r;
}
for (const kind of ["duration", "outcome", "outage", "release"]) {
  const r = kind === "outcome" ? outcomeRequest() : request("repeat");
  const resource = [kind, "author", "", 0];
  if (kind === "outage") r.payload.factors[0].key = resource;
  else if (kind === "release")
    r.payload.factors[0].key = ["release", "A", "author", 1];
  else {
    const wrong = structuredClone(r);
    wrong.payload.factors[0].key = resource;
    rejectBoth("V05 " + kind, wrong);
  }
  const unversioned = structuredClone(r);
  unversioned.payload.versions.scenario = null;
  rejectBoth("V07 " + kind, unversioned);
  it("G13 версия " + kind, () => {
    expect(call(r).ok).toBe(true);
    expect(
      call({
        ...r,
        op: "forecast_facts",
        payload: { ...r.payload, target: null },
      }).ok,
    ).toBe(true);
  });
}
const bogus = outcomeRequest();
bogus.payload.factors[0].options[0][0] = "bogus";
rejectBoth("V06 bogus", bogus, "unsupported_value");
for (const index of [0, 1]) {
  const r = outcomeRequest();
  r.payload.factors[0].options[index][2] = "0";
  rejectBoth("V06 длительность " + index, r);
}
it("G13 без сценария", () => {
  const r = request();
  r.payload.versions.scenario = null;
  expect(call(r).result.pair).toMatchObject({
    p50: { remaining_ms: "153031" },
    p90: { remaining_ms: "234274" },
  });
});
for (const [name, q50, q90, low, free50, free90] of [
  ["analytic", "161031", "242274", "242273", "153031", "234274"],
  ["repeat", "9000", "9000", "8999", "1000", "1000"],
]) {
  it("G10 границы " + name, () => {
    const r = request(name),
      p = r.payload;
    expect(call(r).result.pair).toMatchObject({
      p50: { remaining_ms: free50 },
      p90: { remaining_ms: free90 },
    });
    p.comparison = ["block", "A", null];
    p.blocks = [[0, "owner", "8000"]];
    p.horizon_ms = q90;
    expect(call(r).result).toMatchObject({
      pair: { p50: { remaining_ms: q50 }, p90: { remaining_ms: q90 } },
      delta: ["-8000", "-8000"],
      limits: [],
    });
    p.horizon_ms = low;
    expect(call(r).result.delta).toBeNull();
    p.horizon_ms = q90;
    p.nodes[0].route[0].spent_ms = null;
    expect(call(r).result.delta).toBeNull();
  });
}
broken("J11 конфликт при допустимом времени", [
  { ...direct, rev: 2, data: { ...direct.data, from: "running" } },
  direct,
  start,
]);
broken("J12 gap за срезом", [
  ...states,
  short,
  {
    ...gapEvent(),
    data: { start_ms: "1000", end_ms: "5001", reason: "unverified_turn" },
  },
  proof,
]);
broken("J13 H из хода", [...states, { ...start, rev: 4 }]);
broken("J16 две неполные строки", [...states, ...N.slice(0, 3)], [null, null]);
proven(
  "G04 end на паузе",
  [...states, short, pauseTurn, boundary("end", 3000, 3)],
  ["1000"],
  "127000",
);
it("G02 границы running", () => {
  const r = coverage([start, stateEvent(1, null, "running", 2000)]);
  expect(call(r).result.rows[0].intervals).toEqual([
    ["running", "2000", "5000"],
  ]);
});
it("G01 интервал BB не меняет размах", () => {
  const r = coverage([intervalEvent(0, "5000"), ...J]);
  expect(call(r).result.rows[0]).toMatchObject({
    elapsed_ms: "4000",
    intervals: [["running", "1000", "5000"]],
  });
});
