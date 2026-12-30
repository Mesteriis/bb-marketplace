import { createProjects, projects } from "../src/composition/projects.ts";
// P3C-06, ревью T1483: что транспорт отсекает на входе и что не выпускает наружу — предел тела запроса, отмена
// привязки, сбой хранилища и чужой вид вызывающего.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { registerImperiumTool } from "../src/adapters/bb/tools.ts";
import type { ImperiumParts } from "../src/adapters/bb/imperium-start.ts";
import { composeApplication } from "../src/composition/application.ts";
import type { Result } from "../src/core/application/result.ts";
import { APPLICATION_RU } from "../src/ui/i18n/ru/application.ts";
import { meta, owned, seedExecutor, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { bbOfSource } from "./support/p3c-repo-facts.ts";
import { facts, fakeSource } from "./support/projects-kit.ts";
import type { TransportsHost } from "./support/transports-host.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

/** 1 МиБ. */
const LIMIT = 1_048_576;
const TOO_LARGE = { code: "invalid_payload", params: { limit_bytes: LIMIT } };
const count = (h: TransportsHost, table: "task" | "command_log" | "event" | "owner_credential" | "project_binding") => sql(h).all(`SELECT 1 FROM ${table}`).length;
const written = (h: TransportsHost) => [count(h, "task"), count(h, "command_log"), count(h, "event")];
const bytes = (input: unknown) => Buffer.byteLength(JSON.stringify(input), "utf8");

/** Тело с посторонним полем, сериализующееся ровно в `size` байт. */
function sized<T extends object>(input: T, size: number): T & { pad: string } {
  const pad = "x".repeat(size - bytes({ ...input, pad: "" }));
  const body = { ...input, pad };
  expect(bytes(body)).toBe(size);
  return body;
}

type Owned = Awaited<ReturnType<typeof owned>>;

/** Подписанный вызов панели, собранный по частям: тело можно дополнить до отправки. */
function signedInput(t: Owned) {
  const body = t.command("task.create", { scope: { campaign: "c1" }, payload: { title: "Задача" } });
  const { command_id, scope, payload, correlation_id } = body;
  return { command_id, scope, payload, correlation_id, owner_proof: t.proofOf(body) };
}

describe("предел тела запроса — 1 МиБ в байтах UTF-8", () => {
  it("ровно предел проходит дальше, на байт больше — отказ с пределом и без записей", async () => {
    const t = await owned();
    expect(await t.h.callRpc("task.create", sized(signedInput(t), LIMIT))).toMatchObject({ status: "ok" });
    const before = written(t.h);
    const answer = await t.h.callRpc("task.create", sized(signedInput(t), LIMIT + 1));
    expect(answer).toEqual({ status: "rejected", entity_refs: [], event_id: null, error: { ...TOO_LARGE, i18n_key: "error.invalid_payload", retryable: false } });
    expect(written(t.h)).toEqual(before);
  });

  it("считаются байты, а не знаки: кириллица меньше миллиона знаков, но больше предела", async () => {
    const t = await owned();
    const input = { ...signedInput(t), pad: "я".repeat(600_000) };
    expect(JSON.stringify(input).length).toBeLessThan(LIMIT);
    expect(await t.h.callRpc("task.create", input)).toMatchObject({ status: "rejected", error: TOO_LARGE });
    expect(count(t.h, "task")).toBe(0);
  });

  it("длинный список коротких строк — тоже тело", async () => {
    const t = await owned();
    const input = t.command("launch.settings.set", { payload: { permissionMode: "accept-edits", allowedProjects: Array(220_000).fill("p1"), attestedProviders: [] } });
    const before = written(t.h);
    expect(await t.h.callRpc("launch.settings.set", input)).toMatchObject({ status: "rejected", error: TOO_LARGE });
    expect(written(t.h)).toEqual(before);
  });

  it.each(["view.workspace", "owner.session.context", "owner.confirm.set", "projects.list"])("вспомогательный %s отказывает тем же пределом", async (name) => {
    const t = await owned();
    const before = [...written(t.h), count(t.h, "owner_credential")];
    expect(await t.h.callRpc(name, sized({ projectId: "p1" }, LIMIT + 1))).toEqual({ ok: false, ...TOO_LARGE });
    expect([...written(t.h), count(t.h, "owner_credential")]).toEqual(before);
  });

  const report = { scope: { task: "t1" }, payload: { result: "pass" }, expected_rev: 1 };
  const reply = (result: any) => ({ ...JSON.parse(result.content[0].text), isError: result.isError });

  it("инструмент: ровно предел проходит дальше, на байт больше — отказ до чтения треда и записей", async () => {
    let reads = 0;
    const t = await owned({}, { getThread: (read) => ((reads += 1), read()) });
    const threadId = t.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "claude-code" });
    expect(reply(await t.h.callTool("imperium_result_report", sized(report, LIMIT), { threadId })).error).not.toMatchObject(TOO_LARGE);
    const [before, readsBefore] = [written(t.h), reads];
    expect(reply(await t.h.callTool("imperium_result_report", sized(report, LIMIT + 1), { threadId }))).toMatchObject({ isError: true, status: "rejected", error: TOO_LARGE });
    expect([written(t.h), reads]).toEqual([before, readsBefore]);
  });

  it("инструмент: большое тело отсекается раньше разбора схемой", async () => {
    const t = await owned();
    const answer = reply(await t.h.callTool("imperium_result_report", { scope: 5, pad: "x".repeat(LIMIT) }, { threadId: "th" }));
    expect(answer).toMatchObject({ error: TOO_LARGE });
  });

  it("инструмент: негодные аргументы отклоняет сам транспорт", async () => {
    const t = await owned();
    const threadId = t.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "claude-code" });
    expect(reply(await t.h.callTool("imperium_result_report", { scope: { task: "t1" }, payload: { result: "accepted" } }, { threadId })))
      .toMatchObject({ isError: true, status: "rejected", error: { code: "invalid_input", params: { field: "payload.result" } } });
  });

  it("регистрация со схемой, непереводимой в JSON Schema, отклоняется до вызова SDK", () => {
    let calls = 0;
    const agents = { registerTool: () => void (calls += 1) };
    const definition = { name: "x", description: "x", parameters: z.object({ at: z.date() }) };
    expect(() => registerImperiumTool(agents as never, definition, async () => "")).toThrow();
    expect(calls).toBe(0);
  });
});

describe("отмена и выгрузка во время чтения репозитория", () => {
  const bind = (t: Owned) => t.command("project.bind", { payload: { new_project_name: "web", node_id: meta(t.h, "node_id"), bb_project_id: "bb-web" }, expected_rev: 0 });
  const CANCELLED = { status: "rejected", error: { code: "repo_facts_unavailable", params: { reason: "host_no_answer" }, retryable: true } };

  async function held() {
    const t = await owned();
    let release!: () => void;
    let asked!: () => void;
    const waiting = new Promise<void>((resolve) => (asked = resolve));
    t.source.answer = (request) => new Promise((resolve) => {
      asked();
      release = () => resolve(facts({ bbProjectId: request.bbProjectId }));
    });
    const body = bind(t);
    const { command_id, scope, payload, correlation_id, expected_rev } = body;
    const input = { command_id, scope, payload, correlation_id, expected_rev, owner_proof: t.proofOf(body) };
    const cancel = new AbortController();
    const answer = t.h.callRpc("project.bind", input, undefined, cancel.signal);
    await waiting;
    return { t, cancel, answer, release: () => release() };
  }

  it.each(["collectRepoFacts", "readProjectInventory"])("знакомство передаёт отмену в %s и дальше не читает", async (stopAt) => {
    const seen: { method: string; signal?: AbortSignal }[] = [];
    let release!: () => void;
    let asked!: () => void;
    const waiting = new Promise<void>((resolve) => (asked = resolve));
    const repo = bbOfSource(fakeSource(), "node-fake");
    const client = repo.hosts.experimental_client;
    repo.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
      const transport = client(options);
      return { ...transport, call: async (method: string, input: unknown, call: { signal?: AbortSignal }) => {
        if (method !== "collectRepoFacts" && method !== "readProjectInventory") return Reflect.apply(transport.call, transport, [method, input, call]);
        seen.push({ method, signal: call.signal });
        if (method === stopAt) await new Promise<void>((resolve) => { release = resolve; asked(); });
        return method === "collectRepoFacts" ? Reflect.apply(transport.call, transport, [method, input, call])
          : { ok: true, value: { commit: "c".repeat(40), dirty: false, files: [] } };
      } };
    }) as typeof client;
    const projectSection = createProjects({ start: () => { throw new Error("после отмены запуск запрещён"); } });
    const participants = imperiumParts.participants.map((part) => part.section === "projects" ? projectSection.section : part);
    const connect = vi.spyOn(projects, "connect").mockImplementation(projectSection.connect);
    const t = await owned({ participants }, { repo }).finally(() => connect.mockRestore());
    const request = t.command("project.introduce", {
      payload: { binding: { new_project_name: "oko", node_id: meta(t.h, "node_id"), bb_project_id: "bb-web" }, wishes: [], map: true, review: false },
      expected_rev: 0,
    });
    // Рабочий порт подставляется в тот же зарегистрированный участок проектов.
    const { command_id, scope, payload, expected_rev, correlation_id } = request;
    const cancel = new AbortController();
    const result = t.h.callRpc(request.name, { command_id, scope, payload, expected_rev, correlation_id, owner_proof: t.proofOf(request) }, undefined, cancel.signal);
    await Promise.race([waiting, result.then(() => { throw new Error("чтение не началось"); })]);
    cancel.abort();
    release();
    expect(await result).toMatchObject({ status: "rejected", error: { code: "git_unavailable", retryable: true } });
    expect(seen).toEqual((stopAt === "collectRepoFacts" ? ["collectRepoFacts"] : ["collectRepoFacts", "readProjectInventory"])
      .map((method) => ({ method, signal: cancel.signal })));
    expect(count(t.h, "project_binding")).toBe(0);
  });

  it("без отмены привязка записана", async () => {
    const { t, answer, release } = await held();
    release();
    expect(await answer).toMatchObject({ status: "ok" });
    expect(count(t.h, "project_binding")).toBe(1);
  });

  it("вызывающий перестал ждать — записей нет", async () => {
    const { t, cancel, answer, release } = await held();
    const before = written(t.h);
    cancel.abort();
    release();
    expect(await answer).toMatchObject(CANCELLED);
    expect([count(t.h, "project_binding"), written(t.h)]).toEqual([0, before]);
  });

  it("плагин выгружен во время чтения — прежний запуск не записывает", async () => {
    const { t, answer, release } = await held();
    const before = written(t.h);
    await t.h.unload();
    release();
    expect(await answer).toMatchObject(CANCELLED);
    expect([count(t.h, "project_binding"), written(t.h)]).toEqual([0, before]);
  });
});

describe("сбой хранилища наружу не выходит текстом", () => {
  const SQL = /no such table|sqlite|SELECT|original_detail/i;

  it.each([
    ["view.workspace", { projectId: "p1" }, "campaign"],
    ["view.task", { taskId: "t1" }, "task"],
    ["view.launch_gate", { taskId: "t1" }, "task"],
    ["view.journal", { projectId: "p1" }, "event"],
    ["view.diagnostics", { nodeId: "n" }, "host_environment"],
    ["projects.list", {}, "project_binding"],
    ["projects.candidates", {}, "project_binding"],
  ])("%s при пропавшей таблице отвечает storage_unavailable", async (method, input, table) => {
    const t = await owned();
    sql(t.h).run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'З', 'work', 'runnable', 0, 1, 1, 'seed')");
    sql(t.h).run(`ALTER TABLE ${table} RENAME TO gone_${table}`);
    const answer = await t.h.callRpc(method, input);
    expect(answer).toEqual({ ok: false, code: "storage_unavailable" });
  });

  it("у команды нет original_detail и текста SQL", async () => {
    const t = await owned();
    sql(t.h).run("ALTER TABLE task RENAME TO gone_task");
    const answer = await t.signed("task.create", { scope: { campaign: "c1" }, payload: { title: "Задача" } });
    expect(answer.status).not.toBe("ok");
    expect(JSON.stringify(answer)).not.toMatch(SQL);
  });

  it("инструмент не отдаёт оригинал ошибки записи, хотя код отказа называет", async () => {
    const t = await owned();
    const threadId = seedExecutor(t);
    sql(t.h).run("CREATE TRIGGER boom BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'sqlite SELECT secret'); END");
    const result = await t.h.callTool("imperium_result_report", { scope: { task: "t1" }, payload: { result: "pass" } }, { threadId });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).error).toEqual({ code: "constraint_violation", i18n_key: "error.constraint_violation", params: {}, retryable: false });
    expect(result.content[0].text).not.toMatch(SQL);
  });
});

describe("вызывающий RPC — только client", () => {
  it.each([["неизвестный вид", { kind: "other" }], ["пустой вид", { kind: "" }], ["вида нет", {}], ["вызывающего нет", null]])(
    "%s — отказ без записей", async (_label, caller) => {
      const t = await owned();
      const before = written(t.h);
      await expect(t.h.callRpc("task.create", signedInput(t), caller as never)).rejects.toThrow("transport_not_allowed");
      await expect(t.h.callRpc("view.workspace", { projectId: "p1" }, caller as never)).rejects.toThrow("transport_not_allowed");
      expect(written(t.h)).toEqual(before);
    });
});

describe("непредвиденный сбой команды — исход неизвестен, а не отказ", () => {
  const UNKNOWN = {
    status: "unknown", entity_refs: [], event_id: null,
    error: { code: "outcome_unknown", i18n_key: "error.outcome_unknown", params: {}, retryable: true },
  };

  /** Приложение, которое по `arm` падает после фиксации; что оно успело ответить, остаётся в `committed`. */
  function failingAfterCommit() {
    const committed: Result[] = [];
    let armed = false;
    const compose: ImperiumParts["compose"] = (deps) => {
      const composed = composeApplication(deps);
      return {
        ...composed,
        application: {
          execute: (raw, evidence) => {
            const result = composed.application.execute(raw, evidence);
            if (!armed) return result;
            armed = false;
            committed.push(result);
            throw new Error("sqlite SELECT secret");
          },
        },
      };
    };
    return { compose, committed, arm: () => void (armed = true) };
  }

  it("текст этого ключа не называет команду невыполненной", () => {
    expect(APPLICATION_RU["error.outcome_unknown"]).toBe("Исход неизвестен: проверьте состояние и повторите");
  });

  it("панель: повтор с тем же command_id отдаёт сохранённый ответ и второй раз не выполняет", async () => {
    const fault = failingAfterCommit();
    const t = await owned({ compose: fault.compose });
    const body = t.command("task.create", { scope: { campaign: "c1" }, payload: { title: "Задача" } });
    const { command_id, scope, payload, correlation_id } = body;
    const send = () => t.h.callRpc("task.create", { command_id, scope, payload, correlation_id, owner_proof: t.proofOf(body) });
    fault.arm();
    expect(await send()).toEqual(UNKNOWN);
    expect(fault.committed).toMatchObject([{ status: "ok" }]);
    expect(await send()).toEqual(fault.committed[0]);
    expect(count(t.h, "task")).toBe(1);
  });

  it("инструмент: тот же ответ, помечен ошибкой и без текста сбоя", async () => {
    const fault = failingAfterCommit();
    const t = await owned({ compose: fault.compose });
    const threadId = seedExecutor(t);
    fault.arm();
    const result = await t.h.callTool("imperium_result_report", { scope: { task: "t1" }, payload: { result: "pass" } }, { threadId });
    expect(fault.committed).toMatchObject([{ status: "ok" }]);
    expect([result.isError, JSON.parse(result.content[0].text)]).toEqual([true, UNKNOWN]);
  });
});
