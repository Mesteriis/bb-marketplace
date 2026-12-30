// @vitest-environment jsdom
// D1186: после перезагрузки с незавершёнными запусками на «Доске» строка с задачами и одна кнопка «Продолжить»
// (`effects.release` с отпечатком показанного списка). Список сменился — показывается новый, молча не отправляется.
import { act, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failed } from "../../src/core/application/result.ts";
import { operationError } from "../../src/core/application/errors.ts";
import { createPanel, mount, testid, unmountAll, until, type Panel } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
}));

beforeEach(() => vi.resetModules());
afterEach(() => {
  unmountAll();
  window.localStorage.clear();
});

const FIRST = "1".repeat(64);
const SECOND = "2".repeat(64);
const hold = (ids: readonly string[], hash: string, titles: readonly string[]) => ({
  held: ids.length > 0, pending: ids.length, unknown: 0, heldIds: ids, heldHash: hash, heldCount: ids.length, unreadable: [], stopRequests: 0,
  tasks: titles.map((title, at) => ({ taskId: `t${at}`, title })),
});
const TEAM = {
  executors: { limit: 1, live: 0 }, reviewers: { limit: 1, live: null }, invalid: [],
  launch: { permissionMode: "accept-edits", allowedProjects: ["bb-1"], attestedProviders: ["claude-code"] },
};
const reads = (held: object, admitted = true): Record<string, unknown> => ({
  "view.board": {
    nodes: [], tasks: [], projects: [], totals: { tasks: { total: 0, truncated: false } }, corrupt: { tasks: 0, events: 0 },
    localNode: { nodeId: "node-7", admission: "admitted", linkState: "up", confirmedAt: null },
  },
  "projects.list": [], "projects.candidates": [], "view.create_targets": { targets: [], total: { total: 0, truncated: false } },
  "view.team": TEAM, "view.roles": [], "view.agents": [], "view.models": [],
  "view.diagnostics": {
    owner: { state: "unconfigured" },
    start: { outcome: "ready", reason: null, journal: "ok", reconciled: true, mode: "normal", modeReason: null, storageSafeMode: null, bootId: "boot-2" },
    hold: held, node: { nodeId: "node-7", admitted }, ownerProofEnabled: true, environment: [],
  },
});

async function open(held: object, confirm: "none" | "phrase" = "none", admitted = true) {
  // Где фраза спрашивается, доска из разделов стоит только у настроенного владельца.
  const panel: Panel = createPanel({ configured: confirm !== "none" });
  panel.confirm = confirm;
  const answers = reads(held, admitted);
  const released: unknown[] = [];
  const replies: unknown[] = [];
  host.rpc = {
    call: async (method, input) => {
      if (method === "effects.release") {
        released.push(input);
        return replies.shift() ?? { status: "ok", entity_refs: [], event_id: "e1" };
      }
      return Object.hasOwn(answers, method) ? { ok: true, value: answers[method] } : panel.rpc.call(method, input);
    },
  };
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let Body!: ComponentType<Record<string, unknown>>;
  app.setup({ slots: { navPanel: (entry: { component: typeof Body }) => { Body = entry.component; } } });
  mount(<Body />);
  await until(() => expect(testid("imperium-root")?.querySelector('[data-part="role"] > b')?.textContent).toBe("1"));
  return {
    released, replies,
    /** Следующее чтение диагностики отдаёт этот раздел удержания. */
    now: (next: object) => Object.assign(answers, reads(next)),
  };
}

const line = () => document.querySelector<HTMLElement>('[data-part="held-launches"]');
const titles = () => Array.from(line()!.querySelectorAll("li"), (item) => item.textContent);
const resume = () => Array.from(line()!.querySelectorAll("button")).find((b) => b.textContent === "Продолжить")!;

describe("незавершённые запуски на «Доске»", () => {
  it("строка с числом и задачами; «Продолжить» отправляет снятие с отпечатком показанного", async () => {
    const t = await open(hold(["o1", "o2"], FIRST, ["Выгрузка", "Отчёт"]));
    await until(() => expect(line()).not.toBeNull());
    expect(line()!.textContent).toContain("После перезапуска остались незавершённые запуски: 2");
    expect(titles()).toEqual(["Выгрузка", "Отчёт"]);
    expect(testid("section-heading")!.textContent).toBe("Доска");
    expect(t.released).toEqual([]);
    await act(async () => resume().click());
    await until(() => expect(t.released).toHaveLength(1));
    expect(t.released[0]).toMatchObject({ scope: { node: "node-7" }, payload: { boot_id: "boot-2", pending_hash: FIRST } });
    expect(t.released[0]).not.toHaveProperty("owner_proof");
  });

  it("список сменился — показан новый, само второй раз не уходит; следующее нажатие шлёт новый отпечаток", async () => {
    const t = await open(hold(["o1", "o2"], FIRST, ["Выгрузка", "Отчёт"]));
    await until(() => expect(line()).not.toBeNull());
    t.replies.push(failed("rejected", operationError("pending_changed", { pending_hash: SECOND, pending: 1 })));
    t.now(hold(["o3"], SECOND, ["Новая задача"]));
    await act(async () => resume().click());
    await until(() => expect(titles()).toEqual(["Новая задача"]));
    expect(line()!.textContent).toContain("незавершённые запуски: 1");
    expect(line()!.textContent).toContain("Список изменился: вот новый. Нажмите «Продолжить» ещё раз");
    expect(t.released).toHaveLength(1);
    await act(async () => resume().click());
    await until(() => expect(t.released).toHaveLength(2));
    expect(t.released[1]).toMatchObject({ payload: { pending_hash: SECOND } });
    expect((t.released[1] as { command_id: string }).command_id).not.toBe((t.released[0] as { command_id: string }).command_id);
  });

  it("удержанного нет — строки нет", async () => {
    await open(hold([], FIRST, []));
    expect(line()).toBeNull();
  });

  it("компьютер ещё не готов — вместо кнопки причина без слова о допуске (D1193)", async () => {
    await open(hold(["o1"], FIRST, ["Выгрузка"]), "none", false);
    await until(() => expect(line()).not.toBeNull());
    expect(line()!.textContent).toContain("Пока нельзя: этот компьютер ещё не готов");
    expect(line()!.textContent).not.toContain("допущен");
    expect(line()!.querySelector("button")).toBeNull();
  });

  it("режим фразы или отпечатка строки не отменяет: продолжение приёмкой не является (D1219)", async () => {
    await open(hold(["o1"], FIRST, ["Выгрузка"]), "phrase");
    await until(() => expect(line()).not.toBeNull());
  });
});
