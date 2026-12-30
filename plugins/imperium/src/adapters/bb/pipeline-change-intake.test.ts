import { afterEach, expect, it, vi } from "vitest";
import { startChangeIntake } from "./pipeline-change-intake.ts";
import { classifyThreadChange, nextPipelineChange, readPipelineChanges } from "../../core/storage/pipeline-changes.ts";
import { changeRoot, changeThreadBinding, readChangeIntakeIssue, rememberChangeRoot } from "../../core/storage/pipeline-change-cursor.ts";
import type { SqlParams } from "../../core/storage/sql-port.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import { booted, seed, unloadWorlds } from "../../../tests/support/root-world.ts";
import { disposeStorageHosts } from "../../../tests/support/fake-storage-host.ts";

afterEach(async () => {
  await unloadWorlds();
  disposeStorageHosts();
});

const row = (seq: number, text: string, extra = {}, threadId = "main") => ({
  threadId, seq, type: "client/turn/requested", createdAt: seq,
  data: { requestId: `request-${seq}`, source: "tell", initiator: "user", senderThreadId: null,
    input: [{ type: "text", text }], ...extra },
});

async function world() {
  const t = await booted();
  seed(t);
  const uow = t.storage().uow;
  t.port.run(`INSERT INTO pipeline_run
    (campaign_id,pipeline_id,version,branch,state,seq,created_at,updated_at,created_by)
    VALUES ('c1','development',1,'imperium/c1','paused',7,1,1,'seed')`);
  const bind = (thread: string | null, now: number) => uow.run((tx) => {
    changeThreadBinding(tx, "c1", thread, now);
    tx.run("UPDATE pipeline_run SET main_thread = ? WHERE campaign_id = 'c1'", [thread]);
  });
  const reader = (read: (thread: string, after?: number, before?: number) => ReturnType<typeof row>[],
    now = () => 400, writer = uow) => {
    const list = vi.fn(async (args: { threadId: string; afterSeq?: number; beforeSeq?: number }) => read(args.threadId, args.afterSeq, args.beforeSeq));
    const intake = startChangeIntake({ uow: writer, list, nodeId: t.nodeId, now, signal: new AbortController().signal });
    return { intake, list };
  };
  return { t, uow, bind, reader, changes: () => readPipelineChanges(t.port, "c1") };
}

it("принимает только слова владельца из журнала, повтор связывает с исходным запросом", async () => {
  const w = await world();
  w.bind("main", 1);
  const rows = [
    row(1, "Старт", { source: "spawn" }),
    row(2, "Как дела?"),
    row(3, "Добавь Android", { inputGroups: [[{ type: "text", text: "Добавь Android" }]] }),
    row(4, "Добавь Android", { retryOfRequestId: "request-3" }),
    row(5, "Добавь Android", { retryOfRequestId: "request-4" }),
    row(6, "Чужая просьба", { initiator: "agent", senderThreadId: "sub" }),
    row(7, "Скрытый текст", { input: [{ type: "text", text: "Скрытый текст", visibility: "agent-only" }] }),
    row(8, "Сигнал", { systemMessageKind: "child-completed" }),
    row(9, "Плагин", { originPluginId: "imperium" }),
  ];
  const { intake } = w.reader(() => rows);
  await intake();
  await intake();
  const [, request] = w.changes();
  expect(w.uow.run((tx) => classifyThreadChange(tx, "c1", "main", request!.id, "proposal", 401))).toEqual({ ok: true, value: true });
  expect(w.changes().map((c) => [c.impact.text, c.kind, c.state, c.decisionId])).toEqual([
    ["Как дела?", "discussion", "received", null], ["Добавь Android", "proposal", "received", null],
  ]);
  expect(w.t.port.all("SELECT kind FROM outbox WHERE kind = 'thread.stop'")).toEqual([]);
  expect(w.t.port.get("SELECT state FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "paused" });
});

it("сохраняет первую страницу при сбое и дочитывает №101 ровно один раз", async () => {
  const w = await world();
  w.bind("main", 1);
  let broken = true;
  let now = 400;
  const { intake, list } = w.reader((_thread, after) => {
    if (after === 0) return Array.from({ length: 100 }, (_, i) => row(i + 1, " "));
    if (after === 100 && broken) throw new Error("нет связи");
    return [row(101, "Запрос №101")];
  }, () => now);
  await intake();
  expect(readChangeIntakeIssue(w.t.port, "c1")).toEqual({ code: "thread_history_unavailable", threadId: "main" });
  broken = false;
  await intake();
  expect(list.mock.calls.map(([args]) => args.afterSeq)).toEqual([0, 100]);
  now = 5400;
  await intake();
  await intake();
  expect(list.mock.calls.map(([args]) => args.afterSeq)).toEqual([0, 100, 100, 101]);
  expect(w.changes().map(({ impact }) => impact.text)).toEqual(["Запрос №101"]);
  expect(nextPipelineChange(w.t.port, "c1")?.impact.text).toBe("Запрос №101");
  expect(readChangeIntakeIssue(w.t.port, "c1")).toBeNull();
});

it("при первом чтении старого треда ставит верхнюю границу, при смене дочитывает до неё", async () => {
  const w = await world();
  w.t.port.run("UPDATE pipeline_run SET main_thread = 'main' WHERE campaign_id = 'c1'");
  const { intake, list } = w.reader((thread, after) => {
    if (thread === "new") return [row(1, "Новый главный", {}, "new")];
    if (after === undefined) return [row(5, "Старая переписка")];
    return [row(6, "До смены"), row(7, "После смены"), row(8, "Подтред", {}, "sub")];
  });
  await intake();
  expect(w.changes()).toEqual([]);
  expect(list.mock.calls[0]?.[0]).toMatchObject({ order: "desc", limit: 1 });
  w.bind("new", 6);
  await intake();
  expect(w.changes().map(({ impact }) => impact.text)).toEqual(["До смены", "Новый главный"]);
});

it("просьба после первой попытки чтения старого главного переживает сбой и перезапуск", async () => {
  const w = await world();
  w.t.port.run("UPDATE pipeline_run SET main_thread = 'main' WHERE campaign_id = 'c1'");
  await w.reader(() => { throw new Error("нет связи"); }, () => 400).intake();
  const old = { ...row(5, "Раньше"), createdAt: 300 };
  const fresh = { ...row(6, "Добавь Android"), createdAt: 420 };
  await w.reader((_thread, after, before) => after !== undefined ? [fresh] : before === undefined ? [fresh] : [old], () => 5400).intake();
  expect(w.changes().map(({ impact }) => impact.text)).toEqual(["Добавь Android"]);
});

it("даёт старому главному до десяти минут, сохраняя видимый сбой", async () => {
  const w = await world();
  w.bind("main", 1);
  w.bind("new", 10_000);
  let now = 609_999;
  const { intake, list } = w.reader((thread) => {
    if (thread === "main") throw new Error("нет связи");
    return [row(1, "Новый главный", {}, "new")];
  }, () => now);
  await intake();
  expect(list.mock.calls.map(([args]) => args.threadId)).toEqual(["main"]);
  expect(w.changes()).toEqual([]);
  now = 610_000;
  await intake();
  expect(w.changes().map(({ impact }) => impact.text)).toEqual(["Новый главный"]);
  expect(readChangeIntakeIssue(w.t.port, "c1")).toEqual({ code: "thread_history_unavailable", threadId: "main" });
});

it("очищает целый текст до обрезки", async () => {
  const w = await world();
  w.bind("main", 1);
  const example = "ghp_" + "A1b2C3d4".repeat(5);
  const prefix = "до ".padEnd(19_980, "а") + " ";
  await w.reader(() => [row(1, prefix + example)]).intake();
  expect(w.changes()[0]!.impact.text.slice(-10)).toBe("[redacted]");
});

it("неподдающееся очистке сообщение оставляет пометку и не удерживает следующее", async () => {
  const w = await world();
  w.bind("main", 1);
  const writer = createUnitOfWork(w.t.port, () => null, {
    text: (value) => value === "Закрытый текст" ? null : value,
    record: (value) => value, dirty: () => false, holds: () => false,
  });
  await w.reader(() => [row(1, "Закрытый текст"), row(2, "Добавь Android")], () => 400, writer).intake();
  expect(w.changes().map(({ impact }) => [impact.text, impact.classification])).toEqual([
    ["Сообщение содержит секрет, повторите без него", "discussion"], ["Добавь Android", "pending"],
  ]);
});

it("senderUserId другого пользователя не принимается", async () => {
  const w = await world();
  w.bind("main", 1);
  await w.reader(() => [row(1, "Чужая просьба", { senderUserId: "other-user" }), row(2, "Слова владельца")]).intake();
  expect(w.changes().map(({ impact }) => impact.text)).toEqual(["Слова владельца"]);
});

it("читает журнал по ключам заявки и держит 200 связей повтора", async () => {
  const w = await world();
  w.bind("main", 1);
  await w.reader(() => [row(1, "Добавь Android")]).intake();
  const queries: [string, SqlParams | undefined][] = [];
  const all = <T>(sql: string, params?: SqlParams) => {
    queries.push([sql, params]);
    return w.t.port.all<T>(sql, params);
  };
  expect(readPipelineChanges({ ...w.t.port, all }, "c1").map(({ impact }) => impact.text)).toEqual(["Добавь Android"]);
  const select = queries.find(([sql]) => sql.includes("change_request"))!;
  const plan = w.t.port.all<{ detail: string }>("EXPLAIN QUERY PLAN " + select[0], select[1]);
  expect(plan.some(({ detail }) => /SEARCH .*INDEX/.test(detail))).toBe(true);
  expect(plan.some(({ detail }) => /^SCAN (change_request|c)\b/.test(detail))).toBe(false);
  w.uow.run((tx) => {
    for (let i = 0; i <= 200; i++) rememberChangeRoot(tx, "c1", "main", `retry-${i}`, "root", 400);
  });
  expect(changeRoot(w.t.port, "c1", "main", "retry-0")).toBeUndefined();
  expect(changeRoot(w.t.port, "c1", "main", "retry-1")).toBe("root");
  expect(changeRoot(w.t.port, "c1", "main", "retry-200")).toBe("root");
});
