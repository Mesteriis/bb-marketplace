import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { canonicalBytes } from "../../src/core/federation/protocol/canonical-json.ts";
import { advance, type CardFacts, type StepInput } from "../../src/core/orchestration/pipeline/advance.ts";
import { allot } from "../../src/core/orchestration/pipeline/limits.ts";
import type { PlanCard } from "../../src/core/orchestration/pipeline/plan-file.ts";
import { createRustCore } from "../../src/adapters/bb/rust-core.ts";
import { buildCoreWasm, loadRawHost } from "../support/rust-artifact.ts";

const doc = readFileSync(new URL("../../docs/architecture/forecast-pipeline.md", import.meta.url), "utf8");
const [example, expected] = Array.from(doc.matchAll(/```json\n([\s\S]*?)\n```/g), (match) => JSON.parse(match[1]));
let bytes: Uint8Array;
let host: Awaited<ReturnType<typeof loadRawHost>>;

beforeAll(async () => {
  bytes = buildCoreWasm().bytes;
  host = await loadRawHost(bytes);
}, 120000);

function raw(request: unknown): Uint8Array {
  const reply = host.call(new TextEncoder().encode(JSON.stringify(request)));
  expect(reply.status).toBe(0);
  return new Uint8Array(reply.output);
}

it("схема F4 даёт те же канонические байты в native и wasm", async () => {
  expect(raw(example)).toEqual(canonicalBytes(expected));
  const reordered = structuredClone(example);
  reordered.payload.pools.reverse();
  reordered.payload.cards[0].steps[0].needs.reverse();
  host = await loadRawHost(bytes);
  expect(raw(reordered)).toEqual(canonicalBytes(expected));
});

function liveInput(ids: readonly string[], parallel: number, authors: number): StepInput {
  const limits = { cards: 8, runHours: 1 };
  const roles = [{ role: "worker", model: { provider_id: "codex", model_id: "test" } }];
  const card = (id: string, plan = false): CardFacts => ({
    task_id: id, campaign_id: "run", stage_key: plan ? "plan" : "build", kind: "work",
    plan_key: plan ? null : id, role: null, label: null, what: null, commands: null,
    subject_task_id: null, step: null, round: 1, merge: null, phase: plan ? "accepted" : "ready",
    attempt: plan ? "finished" : null, dispatched: false, assigned: false, after: [], runs: {},
    turnActive: false, no: null, returns: 0, return_cause: null, asked_round: null, reminded_round: null,
    relaunched_round: null, head_branch: null, head_commit: null, plan: null, plan_round: null,
    verdict: null, verdict_text: null, verdict_at: null, wait_reason: null, wait_params: null, wait_since: null,
  });
  const planned = (key: string): PlanCard =>
    ({ key, title: key, what: "Работа", role: null, label: null, after: [], commands: [] });
  const stage = { roles, permissionMode: "full", verify: [], waitOwner: false, returns: 0, cardMinutes: 1 } as const;
  return {
    run: {
      campaign_id: "run", pipeline_id: "dev", version: 1, branch: "example/run", state: "running", finish_started: 0,
      stage_key: null, limits, started_at: 0, ended_at: null, result: null, result_head: null, main_thread: null,
      prompt: null, merging_head: null, deadline_at: 3600000, paused_at: null, confirmed_stage_key: null,
      seq: 0, rev: 1, author: null, wait_reason: null, wait_params: null, wait_since: null,
    },
    version: { pipeline_id: "dev", version: 1, limits, stages: [
      { ...stage, key: "plan", kind: "plan", title: "План", parallel: 1 },
      { ...stage, key: "build", kind: "fanout", title: "Работа", parallel },
    ] },
    cards: [card("plan", true), ...[...ids].reverse().map((id) => card(id))],
    plans: { plan: { ok: true, cards: ids.map(planned) } },
    caps: { authors, reviewers: 1 },
    now: 1000,
  };
}

it.each([
  { authors: 1, parallel: 3, first: ["B"] },
  { authors: 2, parallel: 2, first: ["B", "A"] },
  { authors: 2, parallel: 1, first: ["B"] },
])("Rust и живой шаг выбирают первые пуски в порядке плана $authors/$parallel", ({ authors, parallel, first }) => {
  const ids = ["B", "A", "C"];
  const live = liveInput(ids, parallel, authors);
  const launches = advance(live).flatMap((a) => a.kind === "launch" ? [a.task_id] : []);
  const wanted = ids.map((task_id) => ({ task_id, stage_key: "build", reviewer: false }));
  expect([...allot(wanted, [], live.caps, () => parallel)]).toEqual(first);
  expect(launches).toEqual(first);

  const request = structuredClone(example);
  const p = request.payload;
  const card = p.cards[0];
  p.cards = ids.map((id, plan_order) => ({
    ...card, id, plan_order, steps: card.steps.slice(0, 1),
  })).reverse();
  p.pools[0].capacity = authors;
  p.pools[1].capacity = parallel;
  p.explain_cards = ids;
  const response = JSON.parse(new TextDecoder().decode(raw(request)));
  expect(response.ok).toBe(true);
  const startsAtSlice = response.result.cards
    .filter((c: { forecast: { p50: { path: Array<{ start_ms: string }> } } }) => c.forecast.p50.path.at(-1)?.start_ms === "1000")
    .map((c: { card_id: string }) => c.card_id);
  expect(startsAtSlice).toEqual(first);
});

it("общий темп сохраняет байты при перестановке, а округление делается после расчёта", () => {
  const request = structuredClone(example);
  const a = request.payload.cards[0];
  const author = {
    ...a.steps[0],
    needs: [],
    estimate: { kind: "triangle", triangle_ms: ["60000", "120000", "300000"], hard: true },
  };
  const b = { ...a, id: "B", plan_order: 1, after: ["A"], steps: [author] };
  request.payload.cards = [{ ...a, steps: [author] }, b];
  const canonical = raw(request);
  request.payload.cards.reverse();
  expect(raw(request)).toEqual(canonical);
  expect(raw(request)).toEqual(canonical);
  const { ready, cards } = JSON.parse(new TextDecoder().decode(canonical)).result;
  expect(ready.method).toBe("common_pace_100");
  expect([ready.p50.remaining_ms, ready.p90.remaining_ms]).toEqual(["306062", "468548"]);
  expect([ready.p50, ready.p90].map((p) => Math.ceil(Number(p.remaining_ms) / 1000))).toEqual([307, 469]);
  expect([cards[0].forecast.p50, cards[0].forecast.p90].map((p) => Math.ceil(Number(p.remaining_ms) / 1000))).toEqual([154, 235]);
});

it("отказ прогноза через штатный адаптер оставляет экземпляр работоспособным", async () => {
  const core = createRustCore({ artifactPath: buildCoreWasm().path });
  try {
    await core.start();
    const corrupt = structuredClone(example.payload);
    corrupt.cards[0].after = ["A"];
    expect(() => core.call("forecast_pipeline", corrupt)).toThrow(expect.objectContaining({ code: "task_graph_corrupt" }));
    expect(core.state()).toBe("ready");
    expect(core.call("forecast_pipeline", example.payload)).toEqual(expected.result);
  } finally {
    core.dispose();
  }
});
