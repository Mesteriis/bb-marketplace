// P3D-03 (решения T301 Р2-4в, Р2-4г): проверка ожидаемой модели на пути event и конфликт «событие X, ответ Y» (ADR-0005 §1 п.5–6).
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, FULL, META, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { bindObservedThread } from "./registry.ts";
import { guardDuplicates } from "./duplicate-guard.ts";

let h: Harness;
afterEach(() => h.close());

const events = () => h.sql<{ action: string; result: string }>("SELECT action, result FROM event ORDER BY seq").map((e) => `${e.action}:${e.result}`);
const obs = (threadId: string, over: Record<string, unknown> = {}) => ({
  dispatchId: "d1", threadNodeId: "n1", threadId, source: "event" as const, observedRev: 1, threadMetadata: { state: "dispatch" as const, value: META }, threadProjectId: "p1", ...over,
});

describe("путь event: проверка модели", () => {
  it("модель хоста не равна запрошенной → ModelMismatch, stopped, model_unavailable, stop в outbox", async () => {
    h = createHarness();
    await h.hang();
    expect(bindObservedThread(h.deps, obs("th9", { observedModel: "claude-opus-5-5" }))).toMatchObject({ ok: true, value: { outcome: "bound" } });
    expect(h.one("SELECT last_error_code FROM remote_dispatch WHERE dispatch_id = 'd1'")).toEqual({ last_error_code: "ModelMismatch" });
    expect(h.one("SELECT execution_state FROM execution_attempt WHERE id = 'at1'")).toEqual({ execution_state: "stopped" });
    expect(h.one("SELECT block_reason FROM task WHERE id = 't1'")).toEqual({ block_reason: "model_unavailable" });
    expect(h.sql("SELECT kind FROM outbox WHERE kind = 'thread.stop'")).toHaveLength(1);
  });

  it("модель не отдана (null) → одно событие model_unverified; повтор события не дублирует", async () => {
    h = createHarness();
    await h.hang();
    bindObservedThread(h.deps, obs("th9", { observedModel: null }));
    bindObservedThread(h.deps, obs("th9", { observedModel: null, observedRev: 2 }));
    expect(events().filter((e) => e === "dispatch.model_unverified:model_not_observed")).toHaveLength(1);
  });

  it("модель совпала → один положительный факт (P3D-11)", async () => {
    h = createHarness();
    await h.hang();
    bindObservedThread(h.deps, obs("th9", { observedModel: "claude-sonnet-5-5" }));
    expect(events().filter((e) => e.startsWith("dispatch.model"))).toEqual(["dispatch.model_verified:ok"]);
  });

  it("вызывающий модель не читал (undefined) → проверка не выполняется", async () => {
    h = createHarness();
    await h.hang();
    bindObservedThread(h.deps, obs("th9"));
    expect(events().filter((e) => e.startsWith("dispatch.model"))).toEqual([]);
  });
});

describe("конфликт «событие привязало X, ответ вернул Y» (§1 п.6)", () => {
  it("событие чужого X после привязки Y: binding_conflict с обеими ссылками, X не останавливается стражем", async () => {
    h = createHarness();
    const y = await h.loseResponse();
    expect(bindObservedThread(h.deps, obs(y))).toMatchObject({ ok: true, value: { outcome: "bound" } });
    h.fake.clock.advance(10);
    const x = await h.threads.spawnThread(FULL);
    const xId = x.ok ? x.value.id : "";
    expect(bindObservedThread(h.deps, obs(xId))).toMatchObject({ ok: true, value: { outcome: "other_thread_bound", changed: false } });
    expect(events()).toContain("dispatch.binding_conflict:other_thread_bound");
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [] } });
    expect(h.sql("SELECT 1 FROM outbox WHERE kind IN ('thread.stop', 'thread.archive')")).toEqual([]);
    expect(FULL.metadata.dispatchId).toBe("d1");
  });
});
