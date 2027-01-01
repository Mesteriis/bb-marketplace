import { cliReply } from "./cli-output.ts";
// T1531: раздел «Удержание» диагностики из состояния запуска — в том числе когда списки не прочитаны (D1065).
import { describe, expect, it, vi } from "vitest";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { createAuxiliaryRpc, type ProjectsConnection, type ReadSources } from "./rpc-auxiliary.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { pipelinePass, startPipelineMonitor } from "./pipeline-monitor.ts";

async function diagnosticsOf(status: Record<string, unknown>, input: Record<string, unknown>, scopes: unknown[] = [], section: "hold" | "start" = "hold"): Promise<unknown> {
  const st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  const context = {
    bb: { sdk: {}, onDispose: () => {} },
    boundary: { evidence: () => ({ ok: true, evidence: {} }), establish: () => ({ ok: true, subject: { actor: {} } }) },
    permissions: { forExecute: (asked: { scope: unknown }) => (scopes.push(asked.scope), { allowed: true }) },
    clock: { now: () => 0 }, storage: { uow: { read: (run: (reader: unknown) => unknown) => run(st.port) } },
    status: () => ({ held: true, pending: 3, unknown: 0, unreadable: ["o9"], stop_requests: 2, pending_hash: "h", declared: [], transports: {}, ...status }),
    reconciled: () => true, ownerProofEnabled: true, bootId: "b1", nodeId: "own",
  } as unknown as TransportsContext;
  const sources = { node: () => ({}), environmentPending: () => false } as unknown as ReadSources;
  const ids = { newCommandId: () => "id" };
  const reply = await createAuxiliaryRpc(context, {} as ProjectsConnection, sources, ids as never)["view.diagnostics"](input);
  st.close();
  return (reply as { value: { hold: unknown; start: unknown } }).value[section];
}

const holdOf = (status: Record<string, unknown>) => diagnosticsOf(status, { nodeId: "n1" });

describe("право на чтение диагностики", () => {
  it("при пустом ответе базы панель получает только предупреждение своего диспетчера", async () => {
    vi.useFakeTimers();
    const unavailable = () => { throw new Error("отказ базы"); };
    const context = {
      bb: { sdk: { hosts: { list: async () => [] } }, realtime: { publish: vi.fn() }, onDispose: vi.fn() },
      clock: { now: Date.now }, bootId: "b2", nodeId: "own", reconciled: () => true,
      effects: { held: () => false }, status: unavailable,
      storage: { uow: { read: unavailable, run: unavailable } },
    } as unknown as TransportsContext;
    const monitor = startPipelineMonitor(context, pipelinePass(Date.now).read, vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(90_000);
      const read = createAuxiliaryRpc(context, {} as ProjectsConnection, {} as ReadSources, { newCommandId: () => "id" } as never)["view.diagnostics"];
      expect(await read({})).toEqual({ ok: true, value: { dispatcher: { alert: { cause: "storage", minutes: 1 }, storage: "unavailable" } } });
      expect(await read({ nodeId: "remote" })).toEqual({ ok: false, code: "storage_unavailable" });
    } finally { monitor(); vi.useRealTimers(); }
  });

  it.each([
    ["узел не назван — по своему", {}, "own"],
    ["узел назван — по названному", { nodeId: "n1" }, "n1"],
  ])("%s", async (_name, input, node) => {
    const scopes: unknown[] = [];
    await diagnosticsOf({ pending_held: [], mode_held: [] }, input, scopes);
    expect(scopes).toEqual([{ node }]);
  });
});

describe("раздел удержания диагностики", () => {
  it("порченые строки, остановки и общее число удержанного — из состояния запуска", async () => {
    expect(await holdOf({ pending_held: ["o1", "o2"], mode_held: ["o2", "o3"] })).toEqual({
      held: true, pending: 3, unknown: 0, heldIds: ["o1", "o2"], heldHash: "h", heldCount: 3, unreadable: ["o9"], stopRequests: 2, tasks: [],
    });
  });

  it.each([
    ["удержанное эффектом", { pending_held: null, mode_held: ["o1"] }],
    ["удержанное режимом", { pending_held: ["o1"], mode_held: null }],
  ])("%s не прочитано — число неизвестно, а не 0", async (_name, lists) => {
    expect(await holdOf(lists)).toMatchObject({ heldCount: null });
  });
});

it("диагностика своего узла показывает код полного набора главного треда", async () => {
  const start = await diagnosticsOf({ main_toolset_fallback: "toolset_not_ignored", pending_held: [], mode_held: [] }, {}, [], "start");
  expect(start).toMatchObject({ mainToolsetFallback: "toolset_not_ignored" });
  expect(cliReply("diagnostics", { ok: true, value: { start } }, false)).toMatchObject({
    exitCode: 0,
    stdout: "Данные наблюдения за диспетчером пока недоступны.\nПричина полного набора главного треда — toolset_not_ignored.",
  });
});
