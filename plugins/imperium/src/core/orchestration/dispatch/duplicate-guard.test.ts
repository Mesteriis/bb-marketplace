// P3D-03: страж дубликатов (ADR-0005 §2 п.3, п.6, §1а, §2а). Двойник fake-bb за настоящим адаптером потоков.
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, FULL, META, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { originOf } from "../../storage/intent-origin.ts";
import { guardDuplicates } from "./duplicate-guard.ts";
import { reconcile } from "./reconcile.ts";
import { readDispatch, recordDispatchEvent, type DispatchRow } from "./registry.ts";

let h: Harness;
afterEach(() => h.close());

const events = () => h.sql<{ action: string; result: string }>("SELECT action, result FROM event ORDER BY seq").map((e) => `${e.action}:${e.result}`);
const intents = () => h.sql<{ kind: string; dedupe_key: string; state: string }>("SELECT kind, dedupe_key, state FROM outbox WHERE kind <> 'thread.spawn' ORDER BY dedupe_key");
const bindFirst = async (): Promise<string> => {
  const id = await h.loseResponse();
  const r = await reconcile(h.deps, "d1");
  expect(r).toEqual({ ok: true, value: { result: "bound", thread: { nodeId: "n1", threadId: id } } });
  return id;
};
const spawnExtra = async (over: Partial<typeof FULL> = {}): Promise<string> => {
  h.fake.clock.advance(10);
  const r = await h.threads.spawnThread({ ...FULL, ...over });
  if (!r.ok) throw new Error("spawn failed");
  return r.value.id;
};

describe("guardDuplicates", () => {
  it("(5) два треда с одним dispatchId: остаётся привязанный ранний, второй duplicate_fenced (событие); в outbox stop и archive; пометка late и квота — P3D-04", async () => {
    h = createHarness();
    const first = await bindFirst();
    const second = await spawnExtra();
    const out = await guardDuplicates(h.deps, "d1");
    expect(out).toEqual({ ok: true, value: { fenced: [{ nodeId: "n1", threadId: second }], kept: { nodeId: "n1", threadId: first } } });
    expect(events()).toContain("dispatch.duplicate_fenced:duplicate_fenced");
    expect(intents()).toEqual([
      { kind: "thread.archive", dedupe_key: `dispatch:archive:d1:${second}`, state: "pending" },
      { kind: "thread.stop", dedupe_key: `dispatch:stop:d1:${second}`, state: "pending" },
    ]);
    expect(h.one<{ state: string; thread_id: string }>("SELECT state, thread_id FROM remote_dispatch WHERE dispatch_id = 'd1'")).toEqual({ state: "bound", thread_id: first });
  });

  it("повторный проход не плодит намерения и события", async () => {
    h = createHarness();
    await bindFirst();
    await spawnExtra();
    await guardDuplicates(h.deps, "d1");
    const second = await guardDuplicates(h.deps, "d1");
    expect(second).toMatchObject({ ok: true, value: { fenced: [] } });
    expect(intents()).toHaveLength(2);
    expect(events().filter((e) => e === "dispatch.duplicate_fenced:duplicate_fenced")).toHaveLength(1);
  });

  it("исполнение намерений: stop и archive уходят в хост через диспетчер, архив — после повторного тика", async () => {
    h = createHarness();
    await bindFirst();
    const second = await spawnExtra();
    await guardDuplicates(h.deps, "d1");
    await h.dispatcher.tick();
    expect(h.fake.calls.filter((c) => c.method === "threads.stop" || c.method === "threads.archive").map((c) => c.method).sort()).toEqual(["threads.archive", "threads.stop"]);
    expect(second).not.toBe("");
  });

  it("(5а) тред-зеркало (kind=mirror, провайдер imperium-mirror) не кандидат: не fenced и не привязывается", async () => {
    h = createHarness();
    await bindFirst();
    const mirror = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "imperium-mirror" });
    h.fake.controls.setPluginMetadata(mirror, { imperium: { kind: "mirror" } });
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [] } });
    expect(intents()).toEqual([]);
  });

  it("(5а) kind=mirror вместе с ключами dispatch или иным провайдером — invalid, но без полного набора ключей тред не fenced", async () => {
    h = createHarness();
    await bindFirst();
    const odd = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "codex" });
    h.fake.controls.setPluginMetadata(odd, { imperium: { kind: "mirror", dispatchId: "d1" } });
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [] } });
    // S-09 (T343 R-04): не «молчаливое исключение» — ровно одно событие аномалии, повтор события не добавляет, намерений нет
    expect(events().filter((e) => e === "dispatch.metadata_anomaly:forged_or_invalid")).toHaveLength(1);
    await guardDuplicates(h.deps, "d1");
    expect(events().filter((e) => e === "dispatch.metadata_anomaly:forged_or_invalid")).toHaveLength(1);
    expect(intents()).toEqual([]);
  });

  it("(5а) тред с originPluginId=imperium без dispatchId не получает duplicate_fenced", async () => {
    h = createHarness();
    await bindFirst();
    h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [] } });
  });

  it("тред с dispatchId d1, но чужим payloadHash — не наш: не fenced (метаданные недоверенные), metadata_anomaly", async () => {
    h = createHarness();
    await bindFirst();
    await spawnExtra({ metadata: { ...META, payloadHash: "evil" } });
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [] } });
    expect(events()).toContain("dispatch.metadata_anomaly:forged_or_invalid");
    expect(intents()).toEqual([]);
  });

  it("(6) фантомный тред (created+deleted без метаданных) игнорируется", async () => {
    h = createHarness();
    await bindFirst();
    h.fake.faults.nextSpawn("hook-failed");
    await h.threads.spawnThread(FULL);
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [] } });
  });

  it("тред, записанный как binding_conflict (событие X, ответ Y), не останавливается автоматически — решает владелец", async () => {
    h = createHarness();
    await bindFirst();
    const x = await spawnExtra();
    h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1") as DispatchRow, 3, { action: "dispatch.binding_conflict", result: "other_thread_bound", confidence: "observed", threads: [{ nodeId: "n1", threadId: x }] }));
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [] } });
    expect(intents()).toEqual([]);
  });

  it("запись не bound или неизвестна — отказ без обращения к хосту", async () => {
    h = createHarness();
    expect(await guardDuplicates(h.deps, "zz")).toEqual({ ok: false, error: { code: "dispatch_not_found" } });
    expect(await guardDuplicates(h.deps, "d1")).toEqual({ ok: true, value: { fenced: [], kept: null } });
    expect(h.fake.calls.filter((c) => c.method === "threads.list")).toEqual([]);
  });

  it("сбой списка тредов — отказ, ничего не записано", async () => {
    h = createHarness();
    await bindFirst();
    const failing = { ...h.deps, threads: { ...h.threads, listThreads: async () => ({ ok: false as const, error: { code: "AdapterTimeout", message: "t", retryable: true } as never }) } };
    expect((await guardDuplicates(failing, "d1")).ok).toBe(false);
    expect(intents()).toEqual([]);
  });
});

describe("m23: удалённый дубликат", () => {
  it("тред с deletedAt≠null (в списке при подложном ответе хоста): событие duplicate_fenced есть, намерений stop/archive нет — остановить и архивировать нечего", async () => {
    h = createHarness();
    await bindFirst();
    const second = await spawnExtra();
    const real = await h.threads.listThreads({ originPluginId: "imperium", includeHidden: true });
    if (!real.ok) throw new Error("list failed");
    const withDeleted = { ...h.deps, threads: { ...h.threads, listThreads: async () => ({ ok: true as const, value: real.value.map((s) => (s.id === second ? { ...s, deletedAt: 1 } : s)) }) } };
    const out = await guardDuplicates(withDeleted, "d1");
    expect(out).toMatchObject({ ok: true, value: { fenced: [{ nodeId: "n1", threadId: second }] } });
    expect(events()).toContain("dispatch.duplicate_fenced:duplicate_fenced");
    expect(intents()).toEqual([]);
  });
});

describe("страж дубликатов: открытие раунда (P3D-03e)", () => {
  it("после выданного повтора два треда записи — вопрос о дубликате и событие с обоими owned; повторный проход без новых событий", async () => {
    h = createHarness();
    await h.hang();
    await reconcile(h.deps, "d1");
    h.fake.clock.advance(30_000);
    expect(await reconcile(h.deps, "d1")).toMatchObject({ value: { result: "retry_scheduled" } });
    await h.dispatcher.tick();
    const bound = h.one<{ thread_id: string }>("SELECT thread_id FROM remote_dispatch")!.thread_id;
    const extra = await spawnExtra();
    await guardDuplicates(h.deps, "d1");
    await guardDuplicates(h.deps, "d1");
    const bodies = h.sql<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'reconcile.opened' ORDER BY seq").map((e) => JSON.parse(e.payload_json) as Record<string, unknown>);
    expect(bodies.map((b) => [b.question_id, b.candidates])).toEqual([[
      "question:duplicate_thread_needs_owner:d1",
      [bound, extra].sort().map((thread_id) => ({ node_id: "n1", thread_id, verdict: "owned", deleted: false })),
    ]]);
  });
});

describe("происхождение (P3D-05c)", () => {
  it("fenceDuplicate — обе строки internal, шаг fence_duplicate", async () => {
    h = createHarness();
    await bindFirst();
    await spawnExtra();
    await guardDuplicates(h.deps, "d1");
    const ids = h.sql<{ id: string }>("SELECT id FROM outbox WHERE kind IN ('thread.stop','thread.archive')").map((r) => r.id);
    expect(ids.map((id) => h.deps.uow.read((rd) => originOf(rd, id)))).toEqual([{ step: "fence_duplicate" }, { step: "fence_duplicate" }]);
  });
});
