// P3B-04: context.request и result.report. Запрос контекста — предложение без эффекта (A0); отчёт — запись `claimed`,
// которая не меняет задачу; попытку засвидетельствованного исполнителя отмечает работающей (D1047, `permissions.md` §5а).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import { OperationError } from "../errors.ts";
import { resultReport } from "./report.ts";
import { agent, ANON, createOpsKit, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t1", { phase: "work" });
  k.seedAttempt("t1", "att-dev", "running");
});
afterEach(() => k.close());

const taskSnapshot = () => JSON.stringify(k.rows("SELECT * FROM task ORDER BY id"));
const code = (r: { error?: { code: string } }) => r.error?.code;
const ctxReq = (payload: unknown, actor: CommandActor = ANON, scope: Record<string, string> = { task: "t1" }) => k.execute("context.request", { scope, payload, actor });
/** Исполнитель уровня claimed с постоянным идентификатором: в отчёте остаётся его имя. */
const claimed = { ...agent("dev", "A1claimed"), id_permanent: true };
const report = (payload: unknown, actor: CommandActor = claimed, scope: Record<string, string> = { task: "t1" }) => k.execute("result.report", { scope, payload, actor });

// Проверка (6) карточки P7-01 (ruling T1131, поправка 1): перечень недостающего обязателен; нарушение — invalid_payload.
const lastContextEvent = () =>
  JSON.parse((k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'context.request' ORDER BY rowid DESC LIMIT 1") as { payload_json: string }).payload_json);

describe("context.request: перечень недостающего (проверка 6, R14-03)", () => {
  it("с перечнем записывает событие с отсортированным перечнем; состояние задачи не меняется", () => {
    const before = taskSnapshot();
    const r = ctxReq({ missing: ["brief", "contract"], question: "Нужно описание формата выгрузки" });
    expect(r.status).toBe("ok");
    expect(r.entity_refs).toEqual([{ type: "task", id: "t1", rev: 1 }]);
    expect(taskSnapshot()).toBe(before);
    expect(lastContextEvent()).toEqual({ missing: ["brief", "contract"], question: "Нужно описание формата выгрузки" });
  });

  it("без question событие несёт question=null", () => {
    expect(ctxReq({ missing: ["brief"] }).status).toBe("ok");
    expect(lastContextEvent()).toEqual({ missing: ["brief"], question: null });
  });

  it("повторы в перечне не пишутся: событие несёт уникальный отсортированный перечень", () => {
    expect(ctxReq({ missing: ["b", "a", "b"] }).status).toBe("ok");
    expect(lastContextEvent()).toEqual({ missing: ["a", "b"], question: null });
  });

  it("без поля missing — invalid_payload", () => {
    expect(code(ctxReq({ question: "x" }))).toBe("invalid_payload");
  });

  it("лишнее поле transcript отклоняется invalid_payload, и отказ называет поле", () => {
    const r = ctxReq({ missing: ["a"], transcript: "переписка" });
    expect(code(r)).toBe("invalid_payload");
    expect(JSON.stringify(r.error)).toContain("transcript");
    expect(k.rows("SELECT * FROM event WHERE action = 'context.request'")).toHaveLength(0);
  });

  it("отсутствие missing отклоняется invalid_payload, и отказ называет поле missing", () => {
    const r = ctxReq({ question: "x" });
    expect(code(r)).toBe("invalid_payload");
    expect(JSON.stringify(r.error)).toContain("missing");
  });

  it("пустой список missing — invalid_payload", () => {
    expect(code(ctxReq({ missing: [] }))).toBe("invalid_payload");
  });

  it("пустая или из пробелов строка в списке — invalid_payload", () => {
    expect(code(ctxReq({ missing: ["a", ""] }))).toBe("invalid_payload");
    expect(code(ctxReq({ missing: ["a", "   "] }))).toBe("invalid_payload");
  });

  it("не строка в списке — invalid_payload", () => {
    expect(code(ctxReq({ missing: ["a", 3] }))).toBe("invalid_payload");
  });

  it("пустой question при заданном missing — invalid_payload", () => {
    expect(code(ctxReq({ missing: ["a"], question: " " }))).toBe("invalid_payload");
  });

  it("отказы области и задачи сохраняются: нет области, нет задачи, чужой проект", () => {
    expect(code(ctxReq({ missing: ["a"] }, ANON, {}))).toBe("scope_required");
    expect(code(ctxReq({ missing: ["a"] }, ANON, { task: "zz" }))).toBe("task_not_found");
    expect(code(ctxReq({ missing: ["a"] }, ANON, { task: "t1", project: "p2" }))).toBe("scope_mismatch");
  });
});

it("не принимает предложение изменения от обычной работы", () => {
  const proposal = { requirements: [], positions: [], interfaces: [], scenarios: [] };
  expect(code(report({ result: "pass", proposal }))).toBe("attempt_mismatch");
  expect(k.rows("SELECT id FROM evidence")).toEqual([]);
});

it("принимает предложение только из текущей попытки служебной работы", () => {
  const proposal = { requirements: [{ kind: "add", title: "Android", check: "Открыть", expected: "Открывается" }],
    positions: [], interfaces: [], scenarios: [] };
  const write = k.uow.run(tx => {
    tx.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by) VALUES ('c1','pipe',1,'imperium/c1','running',1,1,'seed')");
    tx.run("INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,plan_key,round,created_at,updated_at,created_by) VALUES ('t1','c1','plan','work','change:ch1',1,1,1,'seed')");
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:change-task:ch1','t1',1,1,'seed')");
    const impact = { v: 1, text: "Добавь Android", source: { kind: "panel", actorId: "owner" }, sourceTs: 1,
      classification: "proposal", basis: { contractRevisionId: null, requirements: null, plan: null } };
    tx.run("INSERT INTO change_request (id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by) VALUES ('ch1','c1','proposal','analyzing',?,1,1,'seed')",
      [JSON.stringify(impact)]);
  });
  expect(write.ok).toBe(true);
  k.seedAttempt("t1", "att-new", "running", { no: 2, fenceAttempt: 2 });
  const actor = { ...agent("dev"), id_permanent: true };
  expect(code(report({ result: "pass", proposal }, { ...actor, attempt_id: "att-dev" }))).toBe("permission_denied");
  const current = { ...actor, attempt_id: "att-new" };
  expect(report({ result: "pass", proposal }, current).status).toBe("ok");
  expect(report({ result: "pass", proposal }, current).status).toBe("ok");
  expect(k.row("SELECT rev, json_extract(impact_json,'$.proposal.attemptId') AS attempt FROM change_request"))
    .toEqual({ rev: 2, attempt: "att-new" });
  expect(k.row(`SELECT json_extract(payload_json,'$.author.attempt_id') AS attempt,
    json_extract(entity_refs_json,'$[1].type') AS ref, json_extract(entity_refs_json,'$[1].id') AS id
    FROM event WHERE action='result.report' ORDER BY seq DESC LIMIT 1`))
    .toEqual({ attempt: "att-new", ref: "change_request", id: "ch1" });
  expect(k.rows("SELECT id FROM evidence")).toEqual([]);
});

describe("result.report: уровень события и попытка (T558-05, T557-04)", () => {
  it("сохраняет обоснование архитектурной связи в отчёте своей попытки", () => {
    expect(report({ result: "pass", architectureReason: "  Нужен общий расчёт  " }).status).toBe("ok");
    expect(k.row("SELECT json_extract(payload_json,'$.architectureReason') AS reason FROM event WHERE action='result.report'"))
      .toEqual({ reason: "Нужен общий расчёт" });
  });
  it("событие отчёта имеет confidence=reported, остальные операции — observed", () => {
    report({ result: "pass", summary: "готово" });
    k.execute("task.update", { scope: { task: "t1" }, payload: { title: "x" }, actor: OWNER });
    expect(k.row("SELECT confidence FROM event WHERE action = 'result.report'")).toEqual({ confidence: "reported" });
    expect(k.row("SELECT confidence FROM event WHERE action = 'task.update'")).toEqual({ confidence: "observed" });
  });
  it("попытка автора сверяется с задачей и сохраняется в журнале", () => {
    report({ result: "pass" });
    const payload = JSON.parse((k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'result.report'") as { payload_json: string }).payload_json);
    expect(payload).toMatchObject({ task_id: "t1", attempt_id: "att-dev", result: "pass" });
  });
  it("попытка чужой задачи — attempt_mismatch, записи нет", () => {
    k.seedTask("t2", { phase: "work" });
    k.seedAttempt("t2", "att-other", "running");
    const foreign = { ...agent("dev", "A1claimed"), attempt_id: "att-other" };
    expect(code(report({ result: "pass" }, foreign))).toBe("attempt_mismatch");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")?.n).toBe(0);
  });
  // Несуществующая попытка через `execute` непредставима: защита обработчика проверяется прямым вызовом.
  it("несуществующая попытка — прямой вызов обработчика: attempt_mismatch, записи нет", () => {
    const actor = { ...agent("dev", "A1claimed"), attempt_id: "ghost" };
    const envelope = { name: "result.report", scope: { task: "t1" }, payload: { result: "pass" }, actor, issued_at: 1, command_id: "c", correlation_id: "r" };
    const refusal = k.uow.run((tx) => {
      const ctx = { tx, actor, now: 1, checkRev() {}, newId: () => "new", attemptId: "ghost", allowsTarget: () => true, envelope };
      try {
        resultReport()(ctx);
      } catch (error) {
        if (error instanceof OperationError) return error.body;
        throw error;
      }
      return undefined;
    });
    expect(refusal).toMatchObject({ ok: true, value: { code: "attempt_mismatch" } });
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")?.n).toBe(0);
  });
});

describe("result.report и состояние попытки (D1047, permissions.md §5а)", () => {
  const state = () => k.row<{ execution_state: string }>("SELECT execution_state FROM execution_attempt WHERE id = 'att-t2'")!.execution_state;
  const sent = (assurance: "A1attested" | "A1claimed") => {
    k.seedTask("t2", { phase: "work" });
    k.seedAttempt("t2", "att-t2", "dispatching");
    return report({ result: "pass" }, { ...agent("dev", assurance), id_permanent: true, attempt_id: "att-t2" }, { task: "t2" });
  };

  it("засвидетельствованный исполнитель: dispatching → running", () => {
    expect(sent("A1attested").status).toBe("ok");
    expect(state()).toBe("running");
  });

  it("claimed: отчёт записан, состояние попытки не меняется", () => {
    expect(sent("A1claimed").status).toBe("ok");
    expect(state()).toBe("dispatching");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")?.n).toBe(1);
  });
});

describe("result.report и expected_rev (T595-04, ADR-0006 §1 F-03)", () => {
  it("ревизия задачи сверяется: совпала — ok, нет — conflict без записи", () => {
    const send = (expected_rev: number) => k.execute("result.report", { scope: { task: "t1" }, payload: { result: "pass" }, actor: agent("dev", "A1claimed"), expected_rev });
    const stale = send(5);
    expect([stale.status, stale.error?.code]).toEqual(["conflict", "rev_conflict"]);
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")?.n).toBe(0);
    expect(send(1).status).toBe("ok");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")?.n).toBe(1);
  });
});

describe("result.report", () => {
  it("агент claimed пишет отчёт уровня claimed; задача и попытки не меняются", () => {
    const before = taskSnapshot();
    const r = report({ result: "pass", summary: "Тесты зелёные", command: "npm test" });
    expect(r.status).toBe("ok");
    const ev = k.row<{ id: string; task_id: string; level: string; applicability: string; result: string; command: string; executor: string; rev: number }>(
      "SELECT id, task_id, level, applicability, result, command, executor, rev FROM evidence",
    ) as { id: string };
    expect(ev).toMatchObject({ task_id: "t1", level: "claimed", applicability: "current", result: "pass", command: "npm test", executor: "dev", rev: 1 });
    expect(r.entity_refs).toEqual([{ type: "evidence", id: ev.id, rev: 1 }, { type: "task", id: "t1", rev: 1 }]);
    expect(taskSnapshot()).toBe(before);
    expect(k.rows("SELECT id, execution_state FROM execution_attempt")).toEqual([{ id: "att-dev", execution_state: "running" }]);
  });
  it("тред агента записывается как источник отчёта", () => {
    report({ result: "not_run" }, agent("dev", "A1claimed", "th-5"));
    expect(k.row("SELECT thread_node_id, thread_id FROM evidence")).toEqual({ thread_node_id: "node-1", thread_id: "th-5" });
  });
  it("отчёт доступен только агенту: владелец и CLI не получают это действие", () => {
    expect(report({ result: "pass" }, OWNER)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "unknown_action_for_subject" } } });
    expect(report({ result: "pass" }, ANON).error?.params.reason).toBe("unknown_action_for_subject");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")?.n).toBe(0);
  });
  it("агент без активной попытки теряет уровень A1 и отчёт не пишет", () => {
    const { attempt_id: _drop, ...noAttempt } = agent("dev", "A1claimed");
    expect(report({ result: "pass" }, { ...noAttempt, assurance: "A0" } as CommandActor).error?.params.reason).toBe("assurance_too_low");
  });
  it("отказы: результат вне словаря, нет задачи, чужой проект", () => {
    expect(code(report({ result: "done" }))).toBe("invalid_payload");
    expect(code(report({}))).toBe("invalid_payload");
    expect(code(report({ result: "pass" }, agent("dev", "A1claimed"), { task: "zz" }))).toBe("task_not_found");
    expect(code(report({ result: "pass" }, agent("dev", "A1claimed"), { task: "t1", project: "p2" }))).toBe("scope_mismatch");
  });
});
