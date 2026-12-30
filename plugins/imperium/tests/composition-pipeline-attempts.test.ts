import { afterAll, afterEach, expect, it, vi } from "vitest";
import { imperiumParts } from "../src/composition/root.ts";
import { meta, owned, seedExecutor, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { publishedRevision, seedProfile, seedRevision } from "./support/profile-kit.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

async function fixture(denied?: "task.view" | "result.report") {
  const { h } = await owned({ loadSnapshot: imperiumParts.loadSnapshot });
  const a1 = seedExecutor({ h });
  const a2 = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "claude-code" });
  const foreign = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "other", providerId: "claude-code" });
  const port = sql(h);
  const node = meta(h, "node_id");
  seedProfile(port, "profile");
  const rights = ["task.view", "result.report"];
  seedRevision(port, publishedRevision("rev-1", "profile", rights.filter((right) => right !== denied)));
  seedRevision(port, publishedRevision("rev-2", "profile", rights));
  const body = JSON.stringify({ stages: [{ key: "work", title: "Работа", kind: "fanout", roles: [], verify: [] }], limits: { cards: 9, runHours: 9 } });
  port.run("INSERT INTO pipeline (id, name, state, head_version, created_at, updated_at, created_by) VALUES ('pipe', 'К', 'active', 1, 1, 1, 'seed')");
  port.run("INSERT INTO pipeline_version (pipeline_id, version, body_json, created_at, updated_at, created_by) VALUES ('pipe', 1, ?, 1, 1, 'seed')", [body]);
  port.run("INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, seq, rev, created_at, updated_at, created_by) VALUES ('c1', 'pipe', 1, 'imperium/c1', 'paused', 10, 7, 1, 1, 'seed')");
  port.run("INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, round, no, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'work', 'work', 2, 5, 1, 1, 'seed')");
  port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b1', 'p1', ?, 'p1', 'active', 1, 1, 'seed')", [node]);
  port.run("INSERT INTO agent_profile_revision_source (revision_id, role_id, tools_json, host_id, provider_id, model_id, created_at, updated_at, created_by) VALUES ('rev-1', 'author', '[]', 'host', 'claude-code', 'sonnet', 1, 1, 'seed')");
  const report = async (threadId: string, result: string, summary: string, task = "t1") => {
    const reply = await h.callTool("imperium_result_report", { scope: { task }, payload: { result, summary, command: "служебная команда" } }, { threadId });
    return { ...JSON.parse(reply.content[0]!.text), isError: reply.isError };
  };
  const replace = () => {
    port.run("UPDATE execution_attempt SET execution_state = 'stopped' WHERE id = 'a1'");
    port.run("UPDATE assignment SET state = 'superseded' WHERE id = 'as1'");
    port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as2', 't1', 'rev-2', ?, '{}', 'active', 5, 5, 'seed')", [node]);
    attempt("a2", "t1", "as2", 2, "running", a2, 5);
    port.run("UPDATE task SET current_attempt_id = 'a2', current_assignment_id = 'as2' WHERE id = 't1'");
  };
  function attempt(id: string, task: string, assignment: string, no: number, state: string, thread: string | null, at: number) {
    port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, 4, ?, ?, ?, ?, ?, ?, 'seed')",
      [id, task, assignment, no, node, no, state, thread === null ? null : node, thread, at, at]);
  }
  function verify(id: string, step: number, thread: string | null, at: number) {
    port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', 'Проверка', 'work', 'runnable', ?, ?, 'seed')", [id, at, at]);
    port.run("INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, subject_task_id, step, round, created_at, updated_at, created_by) VALUES (?, 'c1', 'work', 'verify', 't1', ?, 1, ?, ?, 'seed')", [id, step, at, at]);
    port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES (?, ?, 'rev-review', ?, '{}', 'active', ?, ?, 'seed')",
      [id, id, node, at, at]);
    attempt(id, id, id, 1, thread === null ? "queued" : "finished", thread, at);
  }
  const history = () => h.callRpc("view.run", { runId: "c1" });
  return { h, port, node, a1, a2, foreign, report, replace, verify, history };
}

it("открытая заявка показывает файлы, пропущенные при частичной сверке", async () => {
  const w = await fixture();
  const check = { round: 2, head: null, basis: "scheme", outcome: { kind: "passed", unchecked: { count: 2, paths: ["mixed/new.go", "root.go"] } } };
  w.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:scheme-check:t1',?,1,1,'seed')", [JSON.stringify(check)]);
  expect(await w.history()).toMatchObject({ ok: true, value: { cards: [{ cardId: "t1", schemeUnchecked: "Не проверены файлы (2): mixed/new.go, root.go" }] } });
});

it("открытая заявка отдаёт пять попыток с собственными ссылками и шестую без треда", async () => {
  const w = await fixture();
  w.replace();
  const thread = () => w.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "claude-code" });
  const v1 = thread(), v2 = thread(), v3 = thread();
  w.verify("v3", 3, v3, 8);
  w.verify("v2", 2, v2, 7);
  w.verify("v1", 1, v1, 3);
  w.verify("v4", 4, null, 9);
  const ref = (threadId: string) => ({ nodeId: w.node, threadId });
  expect(await w.history()).toMatchObject({ ok: true, value: { attempts: [
    { attemptId: "a1", taskId: "t1", cardId: "t1", kind: "work", stageKey: "work", step: null, round: null, attemptNo: 1, state: "stopped", startedAt: 1, roleId: "author", provider: "claude-code", model: "sonnet", threadRef: ref(w.a1), report: null, lateReports: [] },
    { attemptId: "v1", cardId: "t1", taskId: "v1", kind: "verify", step: 1, round: 1, roleId: null, threadRef: ref(v1) },
    { attemptId: "a2", cardId: "t1", threadRef: ref(w.a2) },
    { attemptId: "v2", cardId: "t1", threadRef: ref(v2) },
    { attemptId: "v3", cardId: "t1", threadRef: ref(v3) },
    { attemptId: "v4", cardId: "t1", startedAt: null, threadRef: null },
  ] } });
});

it("заменённый автор оставляет один поздний отчёт без новых доказательств, чужой тред ничего не пишет", async () => {
  const w = await fixture();
  expect(await w.report(w.a1, "pass", "Первый отчёт")).toMatchObject({ status: "ok" });
  w.replace();
  expect(await w.report(w.a2, "pass", "Принятый отчёт")).toMatchObject({ status: "ok" });
  w.port.run("UPDATE pipeline_run SET seq = 100 WHERE campaign_id = 'c1'");
  for (const id of [w.foreign, w.a1, w.a1]) {
    expect(await w.report(id, "fail", "Запоздалый отчёт")).toMatchObject({ status: "rejected", isError: true });
  }
  expect(w.port.all("SELECT result FROM evidence ORDER BY rowid")).toEqual([{ result: "pass" }, { result: "pass" }]);
  const events = w.port.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'attempt.late_report'");
  expect(events.map(({ payload_json }) => JSON.parse(payload_json))).toMatchObject([
    { attempt_id: "a1", task_id: "t1", result: "fail", summary: "Запоздалый отчёт" },
  ]);
  expect(JSON.stringify(events)).not.toContain("служебная команда");
  const updated = w.port.get<{ rev: number; seq: number }>("SELECT rev, seq FROM pipeline_run WHERE campaign_id = 'c1'")!;
  expect(updated.rev).toBe(7);
  expect(updated.seq).toBeGreaterThan(100);
  expect(await w.history()).toMatchObject({ ok: true, value: { attempts: [
    { attemptId: "a1", report: { result: "pass", summary: "Первый отчёт", late: false }, lateReports: [{ result: "fail", summary: "Запоздалый отчёт", late: true }] },
    { attemptId: "a2", report: { result: "pass", summary: "Принятый отчёт", late: false }, lateReports: [] },
  ] } });
});

it("после замены отчёт сохраняется до подтверждения остановки прежнего треда", async () => {
  const w = await fixture();
  w.replace();
  w.port.run("UPDATE execution_attempt SET execution_state = 'stop_requested' WHERE id = 'a1'");
  w.port.run("UPDATE execution_attempt SET execution_state = 'queued', thread_id = NULL, thread_node_id = NULL WHERE id = 'a2'");
  expect(await w.report(w.a1, "fail", "Отчёт перед остановкой")).toMatchObject({ status: "rejected", isError: true });
  expect(w.port.all("SELECT 1 FROM evidence")).toEqual([]);
  expect(await w.history()).toMatchObject({ ok: true, value: { attempts: [
    { attemptId: "a1", state: "stop_requested", lateReports: [{ result: "fail", summary: "Отчёт перед остановкой", late: true }] },
    { attemptId: "a2", state: "queued", threadRef: null, report: null, lateReports: [] },
  ] } });
});

it("поздние отчёты с общим началом различаются по полному очищенному тексту", async () => {
  const w = await fixture();
  w.replace();
  const prefix = "я".repeat(500);
  for (const tail of ["Первое окончание", "Второе окончание", "Первое окончание", "Второе окончание"]) {
    expect(await w.report(w.a1, "fail", prefix + tail)).toMatchObject({ status: "rejected", isError: true });
  }
  const stored = w.port.all<{ summary: string; fingerprint: string }>(
    "SELECT json_extract(payload_json, '$.summary') AS summary, json_extract(payload_json, '$.fingerprint') AS fingerprint FROM event WHERE action = 'attempt.late_report'",
  );
  expect(stored.map(({ summary }) => summary)).toEqual([prefix, prefix]);
  expect(new Set(stored.map(({ fingerprint }) => fingerprint)).size).toBe(2);
});

it.each(["task.view", "result.report"] as const)("отказ прежней ревизии в %s не даёт сохранить отчёт", async (denied) => {
  const w = await fixture(denied);
  w.replace();
  expect(await w.report(w.a1, "fail", "Отчёт без права")).toMatchObject({ status: "rejected", isError: true });
  expect(w.port.all("SELECT 1 FROM event WHERE action = 'attempt.late_report'")).toEqual([]);
});

it("даже привязанный в базе тред чужого плагина не оставляет позднего отчёта", async () => {
  const w = await fixture();
  w.replace();
  w.port.run("UPDATE execution_attempt SET thread_id = ? WHERE id = 'a1'", [w.foreign]);
  expect(await w.report(w.foreign, "fail", "Чужой отчёт")).toMatchObject({ status: "rejected", isError: true });
  expect(w.port.all("SELECT 1 FROM event WHERE action = 'attempt.late_report'")).toEqual([]);
});

it("чужая задача, негодный текст и отменённая карточка не дают записать поздний отчёт", async () => {
  const w = await fixture();
  w.replace();
  expect(await w.report(w.a1, "fail", "Чужая задача", "missing")).toMatchObject({ status: "rejected" });
  expect(await w.report(w.a1, "fail", "   ")).toMatchObject({ status: "rejected" });
  w.port.run("UPDATE task SET phase = 'cancelled' WHERE id = 't1'");
  expect(await w.report(w.a1, "fail", "Отменённая задача")).toMatchObject({ status: "rejected" });
  expect(w.port.all("SELECT 1 FROM event WHERE action = 'attempt.late_report'")).toEqual([]);
});

it("ошибка записи видна в диагностике, исполнитель получает первоначальный отказ", async () => {
  const w = await fixture();
  w.replace();
  const warn = vi.spyOn(w.h.bb.log, "warn");
  w.port.run(`CREATE TRIGGER fail_late_report BEFORE INSERT ON event
    WHEN NEW.action = 'attempt.late_report' BEGIN SELECT RAISE(ABORT, 'сбой записи'); END`);
  expect(await w.report(w.a1, "fail", "Отчёт")).toMatchObject({
    status: "rejected", error: { code: "permission_denied", params: { reason: "assurance_too_low" } }, isError: true,
  });
  expect(warn).toHaveBeenCalledWith("Не удалось сохранить запоздалый отчёт попытки.");
  expect(w.port.all("SELECT 1 FROM event WHERE action = 'attempt.late_report'")).toEqual([]);
});

it("view.run берёт показания только своей заявки и даёт хронологию с суммой карточки", async () => {
  const w = await fixture();
  expect(await w.h.callRpc("view.run", { runId: "other-run" })).toEqual({ ok: false, code: "not_found" });
  w.replace();
  const actual = (id: string, threadId: string, total: number, cacheRead: number) => {
    const snapshot = {
      v: 1, threadId, cursor: 9, at: 20, tokens: {
        seq: 9, at: 20, session: "session", turn: "turn", last: null,
        total: { total, input: total - cacheRead, cacheWrite: 0, cacheRead, output: 0 },
      }, window: null, model: null, active: null, boundary: null, turns: [], gaps: [],
    };
    w.port.run("INSERT INTO context_measure (id,attempt_id,usage_json,at,created_at,updated_at,created_by) VALUES (?,?,?,20,20,20,'seed')",
      [`usage:v1:${id}`, id, JSON.stringify({ v: 1, round: 2, unavailable: false, promptBytes: null, snapshot })]);
  };
  actual("a1", w.a1, 100, 30);
  actual("a2", w.a2, 60, 10);
  expect(await w.history()).toMatchObject({ ok: true, value: {
    usage: { attempts: { knownTokens: 160, newTokens: 120, cacheRead: 40, measured: 2, sources: 2 }, total: { incomplete: true } },
    cards: [{ cardId: "t1", usage: { newTokens: 120 }, attempts: [
      { attemptId: "a1", threadRef: { threadId: w.a1 }, reading: { newTokens: 70 }, round: 2 },
      { attemptId: "a2", threadRef: { threadId: w.a2 }, reading: { newTokens: 50 } },
    ] }],
  } });
  w.port.run("UPDATE execution_attempt SET thread_id = ? WHERE id = 'a2'", [w.a1]);
  expect(await w.history()).toMatchObject({ ok: true, value: { usage: { attempts: { knownTokens: null, measured: 0, reasons: ["shared_thread"] } },
    attempts: [
      { attemptId: "a1", threadRef: { threadId: w.a1 } }, { attemptId: "a2", threadRef: { threadId: w.a1 } },
    ],
  } });
});
