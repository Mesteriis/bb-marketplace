// P7-08b (D941): значение короче восьми знаков в базу не попадает. В тексте оно заменяется везде, в записях диагностики
// (ошибки хоста, журнал хоста, прочие записи) — только целым словом: коды ошибок и идентификаторы не портятся.
// Значения выдуманы.
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { cleanLog } from "../../src/adapters/bb/events.ts";
import { createSanitizer } from "../../src/core/context/sanitizer.ts";
import { adapterError, type ThreadsPort } from "../../src/core/ports/index.ts";
import { spawnPayloadHash } from "../../src/core/orchestration/dispatch/payload-hash.ts";
import { registerDispatch, type DispatchDeps } from "../../src/core/orchestration/dispatch/registry.ts";
import { createSpawnOutcomeHandler, runSpawn } from "../../src/core/orchestration/dispatch/spawn-flow.ts";
import { createDispatcher } from "../../src/core/orchestration/dispatcher/dispatcher.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { recordRefusal } from "../../src/core/orchestration/stop/refusals.ts";
import { createOutboxRepository } from "../../src/core/storage/outbox.ts";
import { isClosedStopEvent } from "../../src/core/storage/stop-intent.ts";
import { createUnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { agent, createOpsKit, type Kit } from "../support/ops-kit.ts";
import { createTestStorage, type TestStorage } from "../support/sqlite-port.ts";

const SHORT = "kQ9-z7a"; // семь знаков
const REF = "credential_ref:mcp_token";
const sanitizer = (...values: string[]) => createSanitizer(() => values.map((value, at) => ({ ref: at === 0 ? "mcp_token" : "node_transport_token", value })));

describe("границы слова в записи диагностики", () => {
  const record = (text: string): string => sanitizer(SHORT).record(text);

  it.each([
    ["всё значение", SHORT, REF],
    ["начало строки", `${SHORT} далее`, `${REF} далее`],
    ["конец строки", `ключ ${SHORT}`, `ключ ${REF}`],
    ["кавычки", `"${SHORT}" '${SHORT}' «${SHORT}»`, `"${REF}" '${REF}' «${REF}»`],
    ["знак равенства", `x=${SHORT};y`, `x=${REF};y`],
    ["точка в конце предложения", `отказ ${SHORT}.`, `отказ ${REF}.`],
    ["двоеточие после", `${SHORT}: отказ`, `${REF}: отказ`],
    ["косая черта и скобки", `/tmp/${SHORT}/a (${SHORT})`, `/tmp/${REF}/a (${REF})`],
    ["перевод строки", `a\n${SHORT}\nb`, `a\n${REF}\nb`],
  ])("%s — заменяется", (_name, text, out) => {
    expect(record(text)).toBe(out);
  });

  it.each([
    ["латиница вплотную", `x${SHORT}`], ["латиница после", `${SHORT}y`], ["кириллица вплотную", `ж${SHORT}`], ["кириллица после", `${SHORT}ж`],
    ["цифра вплотную", `1${SHORT}`], ["цифра после", `${SHORT}2`], ["подчёркивание", `code_${SHORT}`], ["дефис внутри идентификатора", `th-${SHORT}`],
    ["точка внутри имени", `${SHORT}.stop`], ["двоеточие внутри ссылки", `n1:${SHORT}`],
  ])("%s — часть другого слова, не меняется", (_name, text) => {
    expect(record(text)).toBe(text);
  });

  it("имена полей и числа не меняются, значения во вложенных записях заменяются; длинное значение — везде", () => {
    expect(sanitizer("th", "1").record({ th: "th-1 и th", thread_id: "th-1", n: 1, list: ["th"] }))
      .toEqual({ th: "th-1 и credential_ref:mcp_token", thread_id: "th-1", n: 1, list: [REF] });
    expect(sanitizer("abcdefgh").record("xabcdefghy")).toBe(`x${REF}y`);
  });
});

describe("журнал хоста: текст исключения с коротким значением", () => {
  it("значение целым словом заменено, коды и идентификаторы на месте", () => {
    const lines: string[] = [];
    const host = { error: (line: string) => void lines.push(line), warn: (line: string) => void lines.push(line) };
    cleanLog(host, sanitizer(SHORT, "thread").record).warn(`dispatch hook failed, proceeding: thread_not_found thr_fake_1 значение=${SHORT}`);
    expect(lines).toEqual([`dispatch hook failed, proceeding: thread_not_found thr_fake_1 значение=${REF}`]);
  });
});

describe("тексты агента: context.request, result.report, view.search", () => {
  let kit: Kit;
  afterEach(() => kit.close());
  const everything = (): string => kit.rows<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .map(({ name }) => JSON.stringify(kit.rows(`SELECT * FROM ${name}`))).join("\n");

  it("значение внутри слова тоже не попадает в базу: missing, question, summary, query", () => {
    kit = createOpsKit({ sanitizer: sanitizer(SHORT) });
    kit.seedCampaign("c1");
    kit.seedTask("t1", { phase: "work" });
    kit.seedAttempt("t1", "att-dev", "running");
    const claimed = { ...agent("dev", "A1claimed"), id_permanent: true };
    const glued = `ключx${SHORT}y`;
    expect(kit.execute("context.request", { scope: { task: "t1" }, actor: claimed, expected_rev: 1, payload: { missing: [glued], question: `где ${glued}?` } }).status).toBe("ok");
    expect(kit.execute("result.report", { scope: { task: "t1" }, actor: claimed, payload: { result: "pass", summary: glued } }).status).toBe("ok");
    expect(kit.execute("view.search", { scope: { project: "p1" }, payload: { query: glued } }).status).toBe("ok");
    expect(everything()).not.toContain(SHORT);
    expect(everything()).toContain(`ключx${REF}y`);
  });
});

describe("ошибка хоста: outbox.last_error и remote_dispatch.last_error_code", () => {
  let st: TestStorage;
  afterEach(() => st.close());

  it("значение целым словом заменено; код ошибки и идентификатор треда не тронуты", async () => {
    st = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    let known: string[] = [];
    const uow = createUnitOfWork(st.port, () => null, createSanitizer(() => known.map((value, at) => ({ ref: at === 0 ? "mcp_token" : "node_transport_token", value }))));
    st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'p1', 'т', 'work', 'runnable', 'as1', 'at1', 1, 1, 'x')");
    st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as1', 't1', 'pr1', 'n1', '{}', 'active', 3, 1, 1, 'x')");
    st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at1', 't1', 'as1', 1, 'n1', 3, 1, 'dispatching', 1, 1, 'x')");
    let seq = 0;
    const deps: DispatchDeps = { uow, clock: { now: () => 10_000 }, nodeId: "n1", newId: () => `id-${++seq}`, createdBy: "orchestration" };
    const request = { projectId: "p1", prompt: "работа", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };
    const hash = spawnPayloadHash(request);
    expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "c1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr1", payloadHash: hash, side: "executor" }).ok).toBe(true);
    expect(runSpawn(deps, "d1", { ...request, metadata: { clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: hash } }).ok).toBe(true);
    known = [SHORT, "thread"];
    const threads = { spawnThread: async () => ({ ok: false, error: adapterError("AdapterRejected", `thread_not_found thr-1: значение=${SHORT}`) }) } as unknown as ThreadsPort;
    const live = createDispatcher({ recoverStops: () => undefined, uow, outbox: createOutboxRepository(uow), clock: deps.clock, threads,
      federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) }, isReady: () => true, safeMode: () => null, onOutcome: createSpawnOutcomeHandler(deps) });
    live.start();
    await live.tick();
    live.stop();
    const clean = `AdapterRejected: thread_not_found thr-1: значение=${REF}`;
    expect(st.port.get("SELECT last_error FROM outbox")).toEqual({ last_error: clean });
    expect(st.port.get("SELECT last_error_code FROM remote_dispatch")).toEqual({ last_error_code: clean });
  });
});

describe("событие остановки пишется дословно только по закрытой схеме", () => {
  const binding = { attempt_id: "at1", assignment_id: "as1", task_id: "t1", epoch: 0, fence_epoch: 0, fence_attempt: 1, node_id: "n1", thread_id: null };
  const key = `attempt.stop:${JSON.stringify(binding).slice(0, -5)}`;

  it("корреляция — идентификатор либо ключ требования из того же тела", () => {
    expect([isClosedStopEvent(key, binding), isClosedStopEvent("c-1", { ...binding, thread_id: "th-1", attempts: 1, status: "idle" }), isClosedStopEvent("c-1", { delivery: "o-1" })])
      .toEqual([true, true, true]);
  });

  it.each([
    ["поле сверх схемы", "c-1", { ...binding, note: "x" }],
    ["свободный текст на месте идентификатора", "c-1", { ...binding, task_id: "два слова" }],
    ["ключ не из этого тела", key, { ...binding, task_id: "t2" }],
    ["за ключом дописан текст", `${key} и ещё`, binding],
    ["корреляция — свободный текст", "два слова", { delivery: "o-1" }],
    ["тела нет", "c-1", undefined],
    ["присоединение с полем сверх схемы", "c-1", { delivery: "o-1", note: "x" }],
    ["отказ хоста с полем сверх схемы", "o-1", { attempt_id: "at1", outbox_id: "o-1", code: "thread_busy", message: "x" }],
  ])("%s — обычное событие", (_name, correlationId, payload) => {
    expect(isClosedStopEvent(correlationId, payload)).toBe(false);
  });

  it("отказ хоста на остановку пишется дословно, даже если значение настройки — идентификатор попытки", () => {
    const st = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    const attempt = "attempt-stop-000001";
    const uow = createUnitOfWork(st.port, () => null, sanitizer(attempt));
    expect(uow.run((tx) => recordRefusal(tx, { attempt_id: attempt, rev: 1 } as never, "n1", 5, "o-1", "thread_busy")).ok).toBe(true);
    expect(st.port.get("SELECT payload_json FROM event WHERE action = 'stop.refused'")).toEqual({ payload_json: `{"attempt_id":"${attempt}","code":"thread_busy","outbox_id":"o-1"}` });
    st.close();
  });

  it("зовёт дословную запись только код остановки: перечень мест литералом", () => {
    const root = new URL("../../src/", import.meta.url);
    const callers = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== "core/storage/journal.ts")
      .filter((file) => readFileSync(new URL(file, root), "utf8").includes("appendStopEvent("));
    expect(callers.sort()).toEqual(["core/orchestration/stop/delivery.ts", "core/orchestration/stop/request-stop.ts"]);
  });
});
