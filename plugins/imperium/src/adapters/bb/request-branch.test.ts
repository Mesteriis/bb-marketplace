// К3 (T1575): клиент ветки заявки на сервере — вызовы host, рабочая копия треда и её фиксация.
import { describe, expect, it } from "vitest";
import { createRequestBranch, type RequestBranchBb } from "./request-branch.ts";

const TARGET = { hostId: "host-1", repository: "/srv/web", request: "run-1" };
const SHA = "a".repeat(40);
const TICKET = "01930000-0000-7000-8000-000000000001";

function fake(answers: { host?: unknown; thread?: unknown; environment?: unknown } = {}) {
  const calls: unknown[] = [];
  const answer = (value: unknown) => {
    if (value instanceof Error) throw value;
    return value;
  };
  const bb = {
    hosts: {
      experimental_client: () => ({
        call: async (method: string, input: unknown, options: { hostId?: string }) =>
          (calls.push([method, input, options.hostId]), answer(method === "reserveRequestMerge" ? { ok: true, ticket: TICKET } : answers.host)),
      }),
    },
    sdk: {
      threads: { get: async ({ threadId }: { threadId: string }) => (calls.push(["threads.get", threadId]), answer(answers.thread)) },
      environments: {
        get: async ({ environmentId }: { environmentId: string }) => (calls.push(["environments.get", environmentId]), answer(answers.environment)),
      },
    },
  } as unknown as RequestBranchBb;
  return { port: createRequestBranch(bb, (threadId) => (threadId === "thr-9" ? "env-1" : undefined)), calls };
}

const ANNA = { name: "Анна Тестовая", email: "owner@example.invalid" };

it("стоп после первой команды общей проверки отменяет остальные и убирает копию", async () => {
  const steps: string[] = [];
  let stopped = false;
  const port = createRequestBranch({ hosts: { experimental_client: () => ({
    call: async (_method: string, input: { phase: string; command?: string }) => {
      steps.push(input.command ?? input.phase);
      if (input.phase === "prepare") return { ok: true, phase: "prepare", copy: "imperium-check-123456" };
      if (input.phase === "discard") return { ok: true, phase: "discard" };
      stopped = true;
      return { ok: true, phase: "run", exitCode: 0, timedOut: false, tail: "", durationMs: 1, missing: false };
    },
  }) } } as unknown as RequestBranchBb);
  expect(await port.checkResult(TARGET, SHA, ["echo первая", "echo вторая"], () => stopped)).toMatchObject({ ok: false });
  expect(steps).toEqual(["prepare", "echo первая", "discard"]);
});

describe("вызовы host", () => {
  it("открыть ветку: тот host, вход без hostId, ответ без лишнего", async () => {
    const { port, calls } = fake({ host: { ok: true, branch: "imperium/run-1", head: SHA, created: true } });
    expect(await port.open(TARGET, SHA)).toEqual({ ok: true, value: { branch: "imperium/run-1", head: SHA, created: true } });
    expect(calls).toEqual([["openRequestBranch", { repository: "/srv/web", request: "run-1", base: SHA }, "host-1"]]);
  });

  it("конфликт — не ошибка: исход с перечнем файлов", async () => {
    const { port, calls } = fake({ host: { ok: true, outcome: "conflict", files: ["a.txt"], head: SHA } });
    expect(await port.merge(TARGET, "card-a")).toEqual({ ok: true, value: { outcome: "conflict", files: ["a.txt"], head: SHA } });
    expect(calls).toEqual([["mergeIntoRequestBranch", { repository: "/srv/web", request: "run-1", source: "card-a" }, "host-1"]]);
  });

  it("влить итог: причина, по которой копия владельца не тронута, — исход, а не ошибка", async () => {
    const { port, calls } = fake({ host: { ok: true, outcome: "busy", head: SHA } });
    expect(await port.mergeResult(TARGET, "main", ANNA)).toEqual({ ok: true, value: { outcome: "busy", head: SHA } });
    expect(calls).toEqual([
      ["reserveRequestMerge", { repository: "/srv/web", request: "run-1", remainingMs: 120_000 }, "host-1"],
      ["mergeRequestResult", { repository: "/srv/web", request: "run-1", into: "main", author: ANNA, ticket: TICKET, remainingMs: 120_000 }, "host-1"],
    ]);
  });

  it.each([
    [{ outcome: "merged", head: SHA, author: "Анна Тестовая", hooksSkipped: true }],
    [{ outcome: "dirty", files: ["a.txt"], head: SHA }],
  ])("влить итог: порт отдаёт исход host целиком — %j", async (outcome) => {
    const { port } = fake({ host: { ok: true, ...outcome } });
    expect(await port.mergeResult(TARGET, "main", null)).toEqual({ ok: true, value: outcome });
  });

  it.each([[ANNA], [null]])("автор из git владельца: %j", async (author) => {
    const { port, calls } = fake({ host: { ok: true, author } });
    expect(await port.author(TARGET)).toEqual({ ok: true, value: author });
    expect(calls).toEqual([["requestBranchAuthor", { repository: "/srv/web", request: "run-1" }, "host-1"]]);
  });

  it("вершина ветки: null — ветки нет", async () => {
    const { port } = fake({ host: { ok: true, head: null } });
    expect(await port.head(TARGET)).toEqual({ ok: true, value: null });
  });

  it("отказ host — AdapterRejected с его причиной", async () => {
    const { port } = fake({ host: { ok: false, reason: "branch_in_use" } });
    expect(await port.merge(TARGET, "card-a")).toMatchObject({ ok: false, error: { code: "AdapterRejected", originalDetail: "branch_in_use" } });
  });

  it("отказ настроек копии передаёт ключ и файл до конвейера", async () => {
    const { port } = fake({ host: {
      ok: false, reason: "repo_config_not_allowed", setting: "filter.*.process", configFile: "config.worktree рабочей копии",
    } });
    expect(await port.commit(TARGET, "/srv/card", "Карточка готова", null, [])).toMatchObject({
      ok: false, error: {
        code: "AdapterRejected", originalDetail: "repo_config_not_allowed",
        repoRefusal: { refused: "repo_config_not_allowed", setting: "filter.*.process", configFile: "config.worktree рабочей копии" },
      },
    });
  });

  it("host не ответил — исход изменяющего вызова неизвестен; чтения — недоступно", async () => {
    const { port } = fake({ host: new Error("socket hang up") });
    expect(await port.merge(TARGET, "card-a")).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    expect(await port.head(TARGET)).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
  });

  it("ответ не того вида — AdapterUnknownOutcome invalid_response", async () => {
    const { port } = fake({ host: { ok: true } });
    expect(await port.open(TARGET, SHA)).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome", reason: "invalid_response" } });
  });
});

describe("рабочая копия треда", () => {
  const environment = { id: "env-1", hostId: "host-1", path: "/srv/wt/env-1", branchName: "bb/card-a" };

  it("путь и ветка — из окружения треда", async () => {
    const { port, calls } = fake({ thread: { id: "thr-1", environmentId: "env-1" }, environment });
    expect(await port.workspaceOf("thr-1")).toEqual({ ok: true, value: { environmentId: "env-1", hostId: "host-1", path: "/srv/wt/env-1", branch: "bb/card-a" } });
    expect(calls).toEqual([["threads.get", "thr-1"], ["environments.get", "env-1"]]);
  });

  it("ветка не названа — null", async () => {
    const { port } = fake({ thread: { id: "thr-1", environmentId: "env-1" }, environment: { ...environment, branchName: null } });
    expect(await port.workspaceOf("thr-1")).toMatchObject({ ok: true, value: { branch: null } });
  });

  it.each([
    ["у треда нет окружения", { thread: { id: "thr-1", environmentId: null } }],
    ["у окружения нет пути", { thread: { id: "thr-1", environmentId: "env-1" }, environment: { ...environment, path: null } }],
  ])("%s — AdapterRejected", async (_name, answers) => {
    const { port } = fake(answers);
    expect(await port.workspaceOf("thr-1")).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
  });

  it.each([
    ["тред не найден", { thread: Object.assign(new Error("404"), { status: 404, code: "not_found" }) }],
    ["у пропавшего треда окружение уже не названо", { thread: { id: "thr-9", environmentId: null } }],
  ])("%s — копия по запомненному окружению", async (_name, answers) => {
    const { port, calls } = fake({ ...answers, environment });
    expect(await port.workspaceOf("thr-9")).toMatchObject({ ok: true, value: { environmentId: "env-1", path: "/srv/wt/env-1" } });
    expect(calls).toEqual([["threads.get", "thr-9"], ["environments.get", "env-1"]]);
  });

});

describe("запись файла и фиксация", () => {
  it.each([
    ["repo_config_changed", "AdapterRejected"],
    ["repo_config_rollback_failed", "AdapterUnknownOutcome"],
  ])("возвращает причину %s и сохраняет определённость исхода", async (reason, code) => {
    const { port } = fake({ host: { ok: false, reason } });
    expect(await port.put(TARGET, "docs/imperium/run-1/RESULT.md", "итог", "Империум: итог", ANNA)).toMatchObject({
      ok: false, error: { code, repoRefusal: { refused: reason } },
    });
  });
  it("put — host получает путь, текст и сообщение; ответ — вершина", async () => {
    const { port, calls } = fake({ host: { ok: true, head: SHA } });
    expect(await port.put(TARGET, "docs/imperium/run-1/RESULT.md", "итог", "Империум: итог", ANNA)).toEqual({ ok: true, value: { head: SHA } });
    expect(calls).toEqual([["putRequestFile", { repository: "/srv/web", request: "run-1", path: "docs/imperium/run-1/RESULT.md", text: "итог", message: "Империум: итог", author: ANNA }, "host-1"]]);
  });

  it.each([
    [{ outcome: "committed", head: SHA }],
    [{ outcome: "clean", head: SHA }],
    [{ outcome: "merge_filter_required", files: ["m.bin"], head: SHA }],
    [{ outcome: "nested_repository", files: ["app/"], head: SHA }],
    [{ outcome: "conflict_markers", files: ["a.ts"], head: SHA }],
  ])("commit — свой git на host, BB не зовётся: исход %j", async (outcome) => {
    const { port, calls } = fake({ host: { ok: true, ...outcome } });
    expect(await port.commit(TARGET, "/wt/card", "работа", ANNA, [".vscode/settings.json"])).toEqual({ ok: true, value: outcome });
    expect(calls).toEqual([["commitCardWork", { repository: "/srv/web", request: "run-1", path: "/wt/card", message: "работа", author: ANNA, keep: [".vscode/settings.json"] }, "host-1"]]);
  });

  it("commit после обрыва связи — AdapterUnknownOutcome", async () => {
    const { port } = fake({ host: new Error("socket hang up") });
    expect(await port.commit(TARGET, "/wt/card", "работа", null, [])).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
  });
});
