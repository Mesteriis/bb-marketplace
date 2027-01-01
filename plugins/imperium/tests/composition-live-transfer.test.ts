import { createHash } from "node:crypto";
import { afterAll, afterEach, expect, it } from "vitest";
import { createLiveEvidence } from "../src/adapters/bb/live-evidence.ts";
import { saveLivePlan } from "../src/core/storage/live-plan.ts";
import { canonicalJson } from "../src/core/storage/hash-chain.ts";
import { bindLiveAttempt, recordLiveReport } from "../src/core/storage/live-store.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { host, meta, openLayers, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { createStorageHost, disposeStorageHosts } from "./support/fake-storage-host.ts";
import { makeTempDir, removeTempDirs } from "./support/backup-files.ts";
import { basis, head, png, seedLive, sha256 } from "./support/live-store.ts";

afterEach(async () => { await unloadAll(); removeTempDirs(); });
afterAll(disposeStorageHosts);

type Host = ReturnType<typeof host>;

function deliver(h: Host, runId: string, projectId = "p") {
  const port = sql(h);
  const { at, taskId } = seedLive(port, runId, projectId);
  const uow = createUnitOfWork(port, () => null);
  const machine = createLiveEvidence(uow);
  const shot = { id: `shot-${runId}`, attemptId: at.attemptId, sha256, png: Buffer.from(png, "base64") };
  expect(uow.run(tx => saveLivePlan(tx, taskId, { head: at.head, basis: at.basis, requirements: [{ id: "R1", level: "окно" }] }, 1)).ok).toBe(true);
  expect(uow.run(tx => bindLiveAttempt(tx, at, [{ id: "R1", level: "окно" }]))).toEqual({ ok: true, value: true });
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  expect(machine.act(at, "launch", "browser")).toBe(true);
  expect(machine.shot(at, "launch", shot)).toBe(true);
  expect(uow.run(tx => recordLiveReport(tx, taskId, at.attemptId,
    [{ id: "R1", state: "pass", did: "Нажал кнопку", saw: "Открылась форма", shot: shot.id }])))
    .toMatchObject({ ok: true, value: { ok: true } });
  port.run("UPDATE execution_attempt SET execution_state='finished' WHERE id=?", [at.attemptId]);
  port.run("UPDATE task SET phase='accepted' WHERE id=?", [taskId]);
  port.run("UPDATE pipeline_run SET state='done' WHERE campaign_id=?", [runId]);
}

async function upload(h: Host, text: string) {
  const bytes = Buffer.from(text);
  const begun = await h.callRpc("import.begin", { bytes: bytes.length });
  expect(begun).toMatchObject({ ok: true });
  const { token } = begun.value;
  for (let at = 0; at < bytes.length; at += 196_608) {
    expect(await h.callRpc("import.chunk", { token, index: at / 196_608, content: bytes.subarray(at, at + 196_608).toString("base64") }))
      .toMatchObject({ ok: true });
  }
  return { token, preview: await h.callRpc("import.preview", { token }) };
}

it("снимок выдаётся только по заявке владельца и удаляется вместе с отчётом", async () => {
  const h = host();
  await start(h, { loadSnapshot: request => request.scope.project === "hidden" ? undefined : openLayers(request) });
  deliver(h, "r");
  deliver(h, "secret", "hidden");

  const shot = { runId: "r", shotId: "shot-r" };
  expect(await h.callRpc("view.live_shot", shot)).toEqual({ ok: true, value: { id: "shot-r", sha256, png } });
  expect(await h.callRpc("view.live_shot", { runId: "r", shotId: "shot-secret" })).toEqual({ ok: false, code: "not_found" });
  expect(await h.callRpc("view.live_shot", { runId: "secret", shotId: "shot-secret" })).toEqual({ ok: false, code: "not_found" });
  await expect(h.callRpc("view.live_shot", shot, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");

  const preview = await h.callRpc("request.delete.preview", { ids: ["r"] });
  const plans = () => sql(h).all("SELECT key FROM meta WHERE key LIKE 'pipeline:live-plan:%' ORDER BY key");
  expect(plans()).toEqual([{ key: "pipeline:live-plan:r-acceptor" }, { key: "pipeline:live-plan:secret-acceptor" }]);
  expect(preview).toMatchObject({ ok: true });
  expect(await h.callRpc("request.delete.apply", { ids: ["r"], fingerprint: preview.value.fingerprint }))
    .toEqual({ ok: true, value: { deleted: 1 } });
  expect(sql(h).all("SELECT campaign_id FROM live_run")).toEqual([{ campaign_id: "secret" }]);
  expect(sql(h).all("SELECT id FROM live_shot")).toEqual([{ id: "shot-secret" }]);
  expect(sql(h).all("SELECT key FROM meta WHERE key LIKE 'pipeline:live-launch:%'")).toEqual([{ key: "pipeline:live-launch:secret-attempt" }]);
  expect(plans()).toEqual([{ key: "pipeline:live-plan:secret-acceptor" }]);
  expect(await h.callRpc("view.live_shot", shot)).toEqual({ ok: false, code: "not_found" });
});

it("переносит отчёт и снимок в историю, отдельно проверяет SHA PNG и выдаёт байты только через чтение снимка", async () => {
  const source = host();
  await start(source);
  deliver(source, "r");
  const file = await source.callRpc("export.make", { scope: "request", id: "r" });
  expect(file).toMatchObject({ ok: true });
  const { sha256: _old, ...document } = JSON.parse(file.value.content);
  expect(document.requests[0]).toMatchObject({
    liveReport: { head, basisHash: basis, round: 1, attemptId: "r-attempt",
      rows: [{ id: "R1", state: "pass", did: "Нажал кнопку", saw: "Открылась форма", shot: "shot-r" }] },
    liveShots: [{ id: "shot-r", sha256, png }],
  });
  await source.unload();
  const target = host();
  await start(target);
  const { token, preview } = await upload(target, file.value.content);
  expect(preview).toMatchObject({ ok: true, value: { totals: { new: 1, present: 0, conflict: 0 } } });
  expect(await target.callRpc("import.apply", { token, sha256: preview.value.sha256 })).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  expect(sql(target).all("SELECT id FROM live_shot")).toEqual([]);
  const history = await target.callRpc("import.read", { id: "r" });
  expect(history).toMatchObject({ ok: true, value: { liveReport: { head, basisHash: basis } } });
  expect(JSON.stringify(history)).not.toContain(png);
  expect(await target.callRpc("view.live_shot", { runId: "r", shotId: "shot-r", imported: true }))
    .toEqual({ ok: true, value: { id: "shot-r", sha256, png } });

  document.requests[0].liveShots[0].sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const hash = createHash("sha256").update(canonicalJson(document)).digest("hex");
  const damaged = await upload(target, canonicalJson({ ...document, sha256: hash }));
  expect(damaged.preview).toMatchObject({ ok: false, error: { code: "invalid_export" } });
});

it("result.report принимает live от текущего подтверждённого треда приёмщика", async () => {
  const h = host();
  await start(h);
  const port = sql(h);
  const { at, taskId } = seedLive(port, "r");
  const thread = h.fake.controls.seedForeignThread({ projectId: "p", originPluginId: "imperium", providerId: "claude-code" });
  const node = meta(h, "node_id");
  port.run(`INSERT INTO assignment(id,task_id,profile_revision_id,assignee_node_id,authority_json,state,created_at,updated_at,created_by)
    VALUES ('assignment',?,'rev-1',?,'{}','active',1,1,'seed')`, [taskId, node]);
  port.run("UPDATE task SET current_assignment_id='assignment' WHERE id=?", [taskId]);
  port.run("UPDATE execution_attempt SET node_id=?,thread_node_id=?,thread_id=? WHERE id=?", [node, node, thread, at.attemptId]);
  port.run(`INSERT OR REPLACE INTO meta(key,value,created_at,updated_at,created_by) VALUES ('launch.attested_providers','["claude-code"]',1,1,'seed')`);
  const uow = createUnitOfWork(port, () => null);
  expect(uow.run(tx => bindLiveAttempt(tx, at, [{ id: "R1", level: "окно" }]))).toEqual({ ok: true, value: true });
  const send = async (reason = "Нет браузера") => JSON.parse((await h.callTool("imperium_result_report", {
    scope: { task: taskId }, payload: { result: "pass", live: [{ id: "R1", state: "unchecked", reason }] },
  }, { threadId: thread })).content[0]!.text);
  port.run("UPDATE pipeline_card SET step=0 WHERE task_id=?", [taskId]);
  expect(await send()).toMatchObject({ status: "rejected", error: { code: "attempt_mismatch" } });
  port.run("UPDATE pipeline_card SET step=-2 WHERE task_id=?", [taskId]);
  const machine = createLiveEvidence(uow);
  expect(machine.begin(at, "launch")).toBe(true);
  expect(machine.ready(at, "launch")).toBe(true);
  const unobserved = JSON.parse((await h.callTool("imperium_result_report", {
    scope: { task: taskId }, payload: { result: "fail", live: [{ id: "R1", state: "fail", did: "Открыл", saw: "Ошибка" }] },
  }, { threadId: thread })).content[0]!.text);
  expect(unobserved).toMatchObject({ status: "rejected", error: { code: "invalid_payload", params: {
    field: "live", requirement: "R1", reason: "browser_action_required",
    hint: "Выполните действие в браузере через imperium_live act и приложите снимок этого запуска либо укажите unchecked с причиной.",
  } } });
  expect(await send()).toMatchObject({ status: "ok" });
  expect(await send()).toMatchObject({ status: "ok" });
  expect(await send("Другая причина")).toMatchObject({ status: "rejected", error: {
    code: "invalid_payload", params: { field: "live", reason: "report_recorded" },
  } });
  expect(port.get(`SELECT json_extract(payload_json,'$.result') AS result FROM event
    WHERE action='result.report' AND result='ok' ORDER BY rowid DESC LIMIT 1`)).toEqual({ result: "inconclusive" });
  expect(port.all("SELECT report_json FROM live_run")).toEqual([{ report_json: '[{"id":"R1","reason":"Нет браузера","state":"unchecked"}]' }]);
});

it("проверенная резервная копия восстанавливает отчёт и байты снимка", async () => {
  const h = host(createStorageHost({ settings: { backupPath: makeTempDir() } }));
  await start(h, { presence: { available: async () => ({ available: true }), confirm: async () => "confirmed" } });
  deliver(h, "r");
  sql(h).run("UPDATE campaign SET state='completed' WHERE id='r'");
  sql(h).run("UPDATE task SET phase='accepted' WHERE campaign_id='r'");
  expect(await h.callRpc("backup.make", {})).toEqual({ ok: true });
  const list = await h.callRpc("backup.list", {});
  expect(list).toMatchObject({ ok: true, value: { copies: [{ compatible: true }] } });
  sql(h).run("DELETE FROM live_shot WHERE id='shot-r'");
  expect(await h.callRpc("view.live_shot", { runId: "r", shotId: "shot-r" })).toEqual({ ok: false, code: "not_found" });
  expect(await h.callRpc("backup.restore", { name: list.value.copies[0].name })).toEqual({ ok: true });
  expect(await h.callRpc("view.live_shot", { runId: "r", shotId: "shot-r" })).toEqual({ ok: true, value: { id: "shot-r", sha256, png } });
});
