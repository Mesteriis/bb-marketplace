import { afterAll, afterEach, expect, it } from "vitest";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { owned, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { OPEN_LAYERS } from "./support/ops-kit.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

it("владелец задаёт и снимает шаблон запуска с {PORT} через зарегистрированный RPC", async () => {
  const { h } = await owned();
  const projectId = "p1";
  expect(await h.callRpc("project.passport.set", { projectId, run: { command: "npm run dev -- --port {PORT}", ready: "http://127.0.0.1:{PORT}/health", stop: null } })).toEqual({
    ok: true, value: { check: null, checkOff: false, run: { command: "npm run dev -- --port {PORT}", ready: "/health", stop: null, by: "owner" } },
  });
  expect(await h.callRpc("project.passport.set", { projectId, run: { command: "npm run dev", ready: "http://example.invalid/health", stop: null } })).toEqual({ ok: false, code: "invalid_input" });
  expect(await h.callRpc("project.passport.set", { projectId, run: null })).toEqual({
    ok: true, value: { check: null, checkOff: false, run: null },
  });
});

it("зарегистрированные RPC независимо правят и выключают команду владельца", async () => {
  const { h } = await owned();
  const projectId = "p1";
  expect(await h.callRpc("view.project.passport", { projectId })).toEqual({ ok: true, value: { check: null, run: null, checkOff: false } });
  expect(await h.callRpc("project.passport.set", { projectId, check: "make verify" })).toMatchObject({ ok: true });
  expect(await h.callRpc("view.project.passport", { projectId })).toEqual({
    ok: true, value: { check: { command: "make verify", source: "Владелец", by: "owner" }, run: null, checkOff: false },
  });
  expect(await h.callRpc("project.passport.set", { projectId, checkOff: true })).toMatchObject({ ok: true });
  expect(await h.callRpc("view.project.passport", { projectId })).toEqual({
    ok: true, value: { check: { command: "make verify", source: "Владелец", by: "owner" }, run: null, checkOff: true },
  });
});

it("клиент без прав на проект не читает и не меняет его паспорт", async () => {
  const { h } = await owned({ loadSnapshot: createSnapshotLoader({ profileLayers: () => ({
    layers: { ...OPEN_LAYERS, project: { allow: "all", deny: [
      { action: "campaign.view", scope: { project: "p1" } }, { action: "project.bind", scope: { project: "p1" } },
    ] } }, invariantClass: "ordinary",
  }) }) });
  expect(await h.callRpc("view.project.passport", { projectId: "p1" })).toEqual({ ok: false, code: "not_found" });
  expect(await h.callRpc("project.passport.set", { projectId: "p1", checkOff: true })).toEqual({ ok: false, code: "permission_denied" });
  expect(sql(h).all("SELECT project_id FROM project_passport")).toEqual([]);
});

it("владелец правит и выключает команду, паспорт переносится как данные заявки", async () => {
  const { h } = await owned();
  const projectId = "p1";
  expect(await h.callRpc("view.project.passport", { projectId })).toEqual({ ok: true, value: { check: null, run: null, checkOff: false } });
  expect(await h.callRpc("project.passport.set", { projectId, check: "make check", checkOff: true })).toEqual({
    ok: true, value: { check: { command: "make check", source: "Владелец", by: "owner" }, run: null, checkOff: true },
  });
  await expect(h.callRpc("project.passport.set", { projectId, check: "true" }, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");
  const exported = await h.callRpc("export.make", { scope: "request", id: "c1" });
  expect(exported).toMatchObject({ ok: true });
  const doc = JSON.parse(exported.value.content);
  expect(doc.requests[0].project.passport).toEqual({ check: { command: "make check", source: "Владелец", by: "owner" }, run: null, checkOff: true });
  const db = sql(h);
  db.run("DELETE FROM campaign WHERE id='c1'");
  expect(await h.callRpc("project.passport.set", { projectId, check: null, checkOff: false })).toMatchObject({ ok: true });
  const bytes = Buffer.from(exported.value.content);
  const started = await h.callRpc("import.begin", { bytes: bytes.length });
  const { token } = started.value;
  expect(await h.callRpc("import.chunk", { token, index: 0, content: bytes.toString("base64") })).toMatchObject({ ok: true });
  const preview = await h.callRpc("import.preview", { token });
  expect(preview).toMatchObject({ ok: true });
  expect(await h.callRpc("import.apply", { token, sha256: preview.value.sha256 })).toMatchObject({ ok: true });
  const archived = await h.callRpc("import.read", { id: "c1" });
  expect(archived.value.project.passport).toEqual({ check: { command: "make check", source: "Владелец", by: "owner" }, run: null, checkOff: true });
  expect(await h.callRpc("view.project.passport", { projectId })).toEqual({ ok: true, value: { check: null, run: null, checkOff: false } });
});

it("команда владельца помещается в одну карточку исправления", async () => {
  const { h } = await owned();
  expect(await h.callRpc("project.passport.set", { projectId: "p1", check: "x".repeat(1001) }))
    .toEqual({ ok: false, code: "invalid_input" });
  expect(await h.callRpc("project.passport.set", { projectId: "p1", check: "x".repeat(1000) })).toMatchObject({ ok: true });
});

it("архив сохраняет исход и причину недоступной команды проекта", async () => {
  const { h } = await owned();
  const db = sql(h);
  db.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by)
    VALUES ('c1','new-project',1,'imperium/c1','stopped',1,1,'seed')`);
  db.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('pipeline:whole-check:c1',?,1,1,'seed')", [
    JSON.stringify({ runId: "c1", candidateHead: "a".repeat(40), outcome: "pass", checks: [], projectCheck: {
      command: "make check", source: "Владелец", outcome: "unavailable",
      candidate: { head: "a".repeat(40), exitCode: null, summary: "", unavailable: "нет программы" },
    } }),
  ]);
  const exported = await h.callRpc("export.make", { scope: "request", id: "c1" });
  expect(exported).toMatchObject({ ok: true });
  const doc = JSON.parse(exported.value.content);
  expect(doc.requests[0].run.projectCheck).toBe("Команда проекта: make check (Владелец) — не проверено: нет программы.");
  const bytes = Buffer.from(exported.value.content);
  db.run("DELETE FROM campaign WHERE id='c1'");
  const { value: { token } } = await h.callRpc("import.begin", { bytes: bytes.length });
  expect(await h.callRpc("import.chunk", { token, index: 0, content: bytes.toString("base64") })).toMatchObject({ ok: true });
  const preview = await h.callRpc("import.preview", { token });
  expect(preview).toMatchObject({ ok: true });
  expect(await h.callRpc("import.apply", { token, sha256: preview.value.sha256 })).toMatchObject({ ok: true });
  expect((await h.callRpc("import.read", { id: "c1" })).value.run.projectCheck)
    .toBe("Команда проекта: make check (Владелец) — не проверено: нет программы.");
});
