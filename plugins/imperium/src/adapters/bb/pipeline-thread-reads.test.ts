// К8 (T1575): чтения треда для надзора — статус, фоновая работа, запросы и последнее событие.
import { describe, expect, it, vi } from "vitest";
import type { TransportsContext } from "./imperium-start.ts";
import { liveTurnEnded, turnStates, threadWatchReads } from "./pipeline-thread-reads.ts";
import { backgroundWork } from "./threads.ts";

interface Host {
  status?: string;
  agents?: number;
  activity?: Partial<Record<"activeBackgroundCommandCount" | "activeBackgroundAgentCount" | "activeWorkflowCount", number>>;
  queue?: string[] | Error;
  interactions?: unknown[] | Error;
  events?: unknown[] | Error;
  list?: Error | [];
}

const reads = (host: Host) => {
  const answer = async <T>(value: T | Error): Promise<T> => {
    if (value instanceof Error) throw value;
    return value;
  };
  const threads = {
    get: async () => ({ id: "th", status: host.status ?? "idle", environmentId: "env", activeBackgroundAgentCount: host.agents ?? 0, queuedMessageCount: host.queue ? 1 : 0 }),
    list: async (args: { environmentId?: string }) => answer(host.list ?? (args.environmentId === "env" ? [
      { id: "other", activity: { activeBackgroundCommandCount: 9, activeBackgroundAgentCount: 0, activeWorkflowCount: 0 } },
      { id: "th", activity: { activeBackgroundCommandCount: 0, activeBackgroundAgentCount: 0, activeWorkflowCount: 0, ...host.activity } },
    ] : [])),
    queue: { list: async () => (await answer(host.queue ?? [])).map((state) => ({ state })) },
    interactions: { list: async () => answer(host.interactions ?? []) },
    events: { list: async () => answer(host.events ?? [{ createdAt: 42 }]) },
  };
  return threadWatchReads({ sdk: { threads } } as unknown as TransportsContext["bb"]).thread("th");
};

describe("чтения треда для надзора", () => {
  it("для простоя приёмщика ищет явное событие конца хода", async () => {
    const list = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ type: "turn/completed" }]).mockRejectedValueOnce(new Error("нет чтения"));
    const ended = liveTurnEnded({ sdk: { threads: { events: { list } } } } as unknown as TransportsContext["bb"]);
    expect(await ended("acceptor")).toBe(false);
    expect(await ended("acceptor")).toBe(true);
    expect(await ended("acceptor")).toBe(false);
    expect(list).toHaveBeenCalledWith({ threadId: "acceptor", types: ["turn/completed"], limit: 1, signal: expect.any(AbortSignal) });
  });
  it("проверяет фоновую работу треда за пределами первых пятидесяти строк окружения", async () => {
    const rows = [...Array.from({ length: 50 }, (_, index) => ({ id: `other-${index}` })),
      { id: "th", activity: { activeBackgroundAgentCount: 0 } }];
    const queries: unknown[] = [];
    const signal = AbortSignal.timeout(1000);
    const threads = { list: async (args: { threadIds?: readonly string[]; limit?: number }) => {
      queries.push(args);
      const matching = args.threadIds === undefined ? rows : rows.filter(({ id }) => args.threadIds?.includes(id));
      return matching.slice(0, args.limit);
    } };
    const sdk = { threads } as unknown as TransportsContext["bb"]["sdk"];
    expect(await backgroundWork(sdk, "env", "th", signal, true)).toBe(false);
    expect(queries).toEqual([{ environmentId: "env", threadIds: ["th"], includeHidden: true, limit: 1, signal }]);
  });

  it("доставка напоминания подтверждается событием с его маркером и временем BB", async () => {
    const rows = [
      { type: "client/turn/requested", seq: 1, createdAt: 12, data: { input: [{ type: "text", text: "Другое сообщение" }] } },
      { type: "client/turn/requested", seq: 2, createdAt: 26, data: { input: [{ type: "text", text: "Сдайте отчёт ⟦imperium:msg:r1⟧" }] } },
    ];
    const threads = { events: { list: async () => rows } };
    const watch = threadWatchReads({ sdk: { threads } } as unknown as TransportsContext["bb"]);
    expect(await watch.reminderDeliveredAt?.("th", "r2")).toBeUndefined();
    expect(await watch.reminderDeliveredAt?.("th", "r1")).toBe(26);
  });

  it("ход кончен и фоновой работы нет — простой; время последнего события названо", async () => {
    expect(await reads({})).toEqual({ status: "idle", asking: false, lastEventAt: 42, environmentId: "env" });
  });

  it("события не читаются — времени нет", async () => {
    expect(await reads({ events: new Error("events") })).toEqual({ status: "idle", asking: false, environmentId: "env" });
  });

  it.each(["activeBackgroundCommandCount", "activeBackgroundAgentCount", "activeWorkflowCount"] as const)("%s после конца хода — не простой", async (kind) => {
    expect(await reads({ activity: { [kind]: 1 } })).toMatchObject({ status: "busy" });
  });

  it("субагент виден и без списка тредов", async () => {
    expect(await reads({ agents: 1, list: new Error("list") })).toMatchObject({ status: "busy" });
  });

  it("если фон не удалось прочитать, тред не считается простаивающим", async () => {
    expect(await reads({ list: new Error("list") })).toMatchObject({ status: "busy" });
    expect(await reads({ list: [] })).toMatchObject({ status: "busy" });
  });

  it("при error фоновый агент держит место и не запускает разбор сбоя", async () => {
    expect(await reads({ status: "error", agents: 1 })).toMatchObject({ status: "busy" });
    expect(await reads({ status: "error", activity: { activeBackgroundAgentCount: 1 } })).toMatchObject({ status: "busy" });
    expect(await reads({ status: "error", list: new Error("list") })).toMatchObject({ status: "busy" });
  });

  it("при error ожидающее сообщение держит место, в том числе если очередь не прочиталась", async () => {
    expect(await reads({ status: "error", queue: ["queued"] })).toMatchObject({ status: "busy", queued: true });
    expect(await reads({ status: "error", queue: new Error("queue") })).toMatchObject({ status: "busy", queued: true });
    expect(await reads({ status: "error", queue: ["failed_exhausted"] })).toMatchObject({ status: "failed" });
  });

  it.each([["active", "busy"], ["starting", "busy"], ["pending", "busy"], ["stopping", "stopping"], ["error", "failed"]])("статус %s — %s", async (status, seen) => {
    expect(await reads({ status })).toMatchObject({ status: seen });
  });

  it("запросы не читаются — статус виден, а ждёт ли тред ответа, неизвестно", async () => {
    expect(await reads({ status: "error", interactions: new Error("interactions") })).toEqual({ status: "failed", asking: undefined, lastEventAt: 42, environmentId: "env" });
  });

  it.each([
    ["provider/error", { errorInfo: { category: "rate-limit" } }],
    ["turn/completed", { error: { errorInfo: { category: "rate-limit" } } }],
  ])("причина сбоя берётся из события %s", async (type, data) => {
    expect(await reads({ status: "error", events: [{ type, createdAt: 42, data }] })).toMatchObject({ status: "failed", failure: "rate-limit" });
  });

  const limit = { errorInfo: { category: "rate-limit" } };
  const row = (type: string, data: object = {}) => ({ type, createdAt: 42, data });
  const ended = (status: string, error?: object) => row("turn/completed", { status, ...(error === undefined ? {} : { error }) });

  it.each([
    ["ошибка нынешнего хода перед его концом", [ended("failed"), row("provider/error", limit), row("turn/started")], "rate-limit"],
    ["ошибка без хода", [row("provider/error", limit), ended("completed")], "rate-limit"],
    ["лимит прошлого хода, нынешний сорвался без категории", [ended("failed"), row("turn/started"), ended("failed", limit)], undefined],
    ["лимит до хода, который кончился успехом", [row("provider/error"), ended("completed"), row("provider/error", limit)], undefined],
    ["новый запрос сорвался до начала хода", [row("provider/error"), row("client/turn/requested"), ended("failed", limit)], undefined],
  ])("причина берётся только у нынешнего сбоя: %s", async (_name, events, failure) => {
    const found = await reads({ status: "error", events });
    expect(found).toMatchObject({ status: "failed" });
    expect((found as { failure?: string }).failure).toBe(failure);
  });

  it("у временного лимита учитывает самый поздний сброс из заблокированных окон текущего хода", async () => {
    const windows = [
      { status: "blocked", resetsAtMs: 120_000 },
      { status: "blocked", resetsAtMs: 300_000 },
      { status: "warning", resetsAtMs: 900_000 },
    ];
    expect(await reads({ status: "error", events: [
      row("provider/error", limit),
      row("provider/rateLimits/updated", { rateLimits: { status: "blocked", windows } }),
      row("turn/started"),
    ] })).toMatchObject({ status: "failed", failure: "rate-limit", retryAt: 300_000 });
  });

  it("границы хода спрашиваются у хоста вместе с ошибками", async () => {
    const asked: unknown[] = [];
    const threads = {
      get: async () => ({ id: "th", status: "error", environmentId: null, activeBackgroundAgentCount: 0 }),
      interactions: { list: async () => [] }, events: { list: async (args: { types?: unknown }) => (asked.push(args.types), []) },
    };
    await threadWatchReads({ sdk: { threads } } as unknown as TransportsContext["bb"]).thread("th");
    expect(asked).toContainEqual(["provider/error", "turn/completed", "turn/started", "client/turn/requested", "provider/rateLimits/updated"]);
  });

  it("запрос без ответа — тред ждёт", async () => {
    expect(await reads({ interactions: [{ status: "pending", createdAt: 1, payload: { kind: "approval" } }] })).toMatchObject({ asking: true });
  });
});

describe("пропавший тред", () => {
  const read = (get: () => Promise<unknown>) =>
    threadWatchReads({ sdk: { threads: { get, interactions: { list: async () => [] }, events: { list: async () => [] }, list: async () => [] } } } as unknown as TransportsContext["bb"]).thread("th");
  const row = (over: object) => async () => ({ id: "th", status: "idle", environmentId: null, activeBackgroundAgentCount: 0, archivedAt: null, deletedAt: null, ...over });

  it.each([
    ["в архиве", { archivedAt: 5 }, { status: "gone", gone: "Тред в архиве", asking: false }],
    ["удалён", { deletedAt: 5 }, { status: "gone", gone: "Тред удалён", asking: false, deleted: true }],
  ] as const)("%s — gone", async (_name, over, expected) => {
    expect(await read(row(over))).toEqual(expected);
    expect(await read(row({ ...over, environmentId: "env" }))).toEqual({ ...expected, environmentId: "env" });
  });

  it("хост отвечает «не найден» — gone; прочая ошибка о треде не говорит", async () => {
    expect(await read(async () => Promise.reject(Object.assign(new Error("404"), { status: 404, code: "not_found" })))).toEqual({ status: "gone", gone: "Тред удалён", asking: false, deleted: true });
    expect(await read(async () => Promise.reject(Object.assign(new Error("500"), { status: 500 })))).toBeUndefined();
  });
});

describe("состояние треда перед шагом", () => {
  const state = async (get: () => Promise<unknown>) =>
    (await turnStates({ sdk: { threads: { get } } } as unknown as TransportsContext["bb"])(["th"])).get("th");

  it.each([["idle", "idle"], ["error", "failed"]])("ход кончен (%s) — %s", async (status, expected) => {
    expect(await state(async () => ({ status }))).toEqual({ active: false, seat: expected });
  });

  it.each([
    ["идёт команда", [{ id: "th", activity: { activeBackgroundCommandCount: 1 } }], "busy"],
    ["идёт агент", [{ id: "th", activity: { activeBackgroundAgentCount: 1 } }], "busy"],
    ["идёт workflow", [{ id: "th", activity: { activeWorkflowCount: 1 } }], "busy"],
    ["список не прочитан", new Error("list"), "busy"],
    ["своего треда нет в списке", [{ id: "other", activity: { activeBackgroundCommandCount: 0 } }], "busy"],
    ["фона нет", [{ id: "th", activity: { activeBackgroundCommandCount: 0 } }], "idle"],
  ] as const)("idle: %s — снимок для надзора, конец хода для фиксации сохраняется", async (_name, rows, seat) => {
    const threads = {
      get: async () => ({ id: "th", status: "idle", environmentId: "env", activeBackgroundAgentCount: 0 }),
      list: async () => {
        if (rows instanceof Error) throw rows;
        return rows;
      },
    };
    const seen = await turnStates({ sdk: { threads } } as unknown as TransportsContext["bb"])(["th"]);
    expect(seen.get("th")).toEqual({ active: false, seat });
  });

  it("архив активного треда не подтверждает окончание его хода", async () => {
    expect(await state(async () => ({ status: "active", archivedAt: 5 }))).toEqual({ active: true, seat: "busy" });
  });

  it("ход идёт — занят; тред не найден — свободен; прочая ошибка — неизвестен", async () => {
    expect(await state(async () => ({ status: "active" }))).toEqual({ active: true, seat: "busy" });
    expect(await state(async () => Promise.reject(Object.assign(new Error("404"), { status: 404, code: "not_found" })))).toEqual({ active: false, seat: "gone" });
    expect(await state(async () => Promise.reject(Object.assign(new Error("500"), { status: 500 })))).toEqual({ active: true, seat: "unknown" });
  });

  /** Тред простаивает, а в очереди лежат сообщения в названных состояниях. */
  const holding = async (status: string, states: string[] | Error) => (await turnStates({ sdk: { threads: {
    get: async () => ({ id: "th", status, queuedMessageCount: 1 }),
    queue: { list: async () => (states instanceof Error ? Promise.reject(states) : states.map((state) => ({ state }))) },
  } } } as unknown as TransportsContext["bb"])(["th"])).get("th");

  it("сообщение ждёт в очереди BB — занят; очередь не читается — тоже; только исчерпавшие повторы — свободен", async () => {
    expect(await holding("idle", ["queued"])).toEqual({ active: true, seat: "busy" });
    expect(await holding("idle", new Error("queue"))).toEqual({ active: true, seat: "busy" });
    expect(await holding("idle", ["failed_exhausted"])).toEqual({ active: false, seat: "idle" });
  });

  it("при error очередь и фоновый агент видны и при последнем чтении перед пуском", async () => {
    expect(await state(async () => ({ status: "error", activeBackgroundAgentCount: 1 }))).toEqual({ active: false, seat: "busy" });
    expect(await holding("error", ["queued"])).toEqual({ active: false, seat: "busy" });
    expect(await holding("error", new Error("queue"))).toEqual({ active: false, seat: "busy" });
    expect(await holding("error", ["failed_exhausted"])).toEqual({ active: false, seat: "failed" });
  });
});
