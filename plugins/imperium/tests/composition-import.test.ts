import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { canonicalJson } from "../src/core/storage/hash-chain.ts";
import { host, openLayers, settle, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { createStorageHost, disposeStorageHosts } from "./support/fake-storage-host.ts";
import { makeTempDir, removeTempDirs } from "./support/backup-files.ts";

afterEach(async () => { await unloadAll(); removeTempDirs(); });
afterAll(disposeStorageHosts);

type Host = ReturnType<typeof host>;
const exportPresence = { available: async () => ({ available: true as const }), confirm: async () => "confirmed" as const };

function seed(h: Host, id: string, title: string) {
  sql(h).run("INSERT INTO campaign (id,title,goal,state,created_at,updated_at,created_by) VALUES (?,?,?,'active',1,1,'seed')",
    [id, title, "<img src=x onerror=alert(1)> https://example.invalid"]);
}

async function file(h: Host, id: string): Promise<string> {
  const reply = await h.callRpc("export.make", { scope: "request", id });
  if (!reply.ok) throw new Error(JSON.stringify(reply));
  return reply.value.content;
}

async function upload(h: Host, text: string) {
  const content = Buffer.from(text);
  const started = await h.callRpc("import.begin", { bytes: content.length });
  expect(started).toMatchObject({ ok: true, value: { token: expect.any(String) } });
  const token: string = started.value.token;
  for (let at = 0; at < content.length; at += 196_608) {
    const bytes = content.subarray(at, at + 196_608);
    expect(await h.callRpc("import.chunk", { token, index: at / 196_608, content: bytes.toString("base64") })).toMatchObject({ ok: true });
  }
  return { token, preview: await h.callRpc("import.preview", { token }) };
}

function remake(text: string, change: (data: any) => void): string {
  const { sha256: _old, ...data } = JSON.parse(text);
  change(data);
  return canonicalJson({ ...data, sha256: createHash("sha256").update(canonicalJson(data)).digest("hex") });
}

async function apply(h: Host, token: string, preview: any) {
  return h.callRpc("import.apply", { token, sha256: preview.value.sha256 });
}

const saved = (h: Host) => sql(h).get("SELECT count(*) AS n FROM meta WHERE key LIKE 'imported-request:%'");

it("предпросмотр без записи, импорт переживает запуск, повтор и удаление требуют нужное действие", async () => {
  const source = host();
  await start(source, { presence: exportPresence });
  seed(source, "source-run", "Исследование №1");
  const content = await file(source, "source-run");
  await source.unload();

  const h = host();
  const confirm = vi.fn(async () => "declined" as const);
  const available = vi.fn(async () => ({ available: true as const }));
  const parts = { presence: { available, confirm } };
  await start(h, parts);
  sql(h).run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('owner.confirm_mode','touchid',1,1,'seed')");
  const upload1 = await upload(h, content);
  expect(upload1.preview).toMatchObject({ ok: true, value: {
    rows: [{ id: "source-run", title: "Исследование №1", status: "new" }], totals: { new: 1, present: 0, conflict: 0 },
  } });
  expect(saved(h)).toEqual({ n: 0 });
  expect(await apply(h, upload1.token, upload1.preview)).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  expect(saved(h)).toEqual({ n: 1 });
  expect(sql(h).get("SELECT id FROM campaign WHERE id='source-run'")).toBeUndefined();
  expect(sql(h).get("SELECT COUNT(*) AS n FROM pipeline_run")).toEqual({ n: 0 });
  expect(sql(h).get("SELECT COUNT(*) AS n FROM outbox")).toEqual({ n: 0 });
  await h.unload();

  const restarted = host(h.storageHost);
  await start(restarted, parts);
  await settle();
  expect(await restarted.callRpc("import.list", {})).toEqual({ ok: true, value: {
    requests: [{ id: "source-run", title: "Исследование №1" }], next: null,
  } });
  expect(await restarted.callRpc("import.read", { id: "source-run" })).toMatchObject({
    ok: true, value: { request: { id: "source-run", goal: "<img src=x onerror=alert(1)> https://example.invalid" } },
  });
  const upload2 = await upload(restarted, content);
  expect(upload2.preview).toMatchObject({ ok: true, value: { totals: { new: 0, present: 1, conflict: 0 } } });
  expect(await apply(restarted, upload2.token, upload2.preview)).toEqual({ ok: true, value: { imported: 0, skipped: 1 } });
  expect(saved(restarted)).toEqual({ n: 1 });
  expect(restarted.fake.calls.filter(({ method }) => ["threads.spawn", "threads.send", "threads.archive", "threads.stop"].includes(method))).toEqual([]);
  expect(await restarted.callRpc("import.delete", { id: "source-run" })).toEqual({ ok: true, value: null });
  expect(confirm).not.toHaveBeenCalled();
  expect(available).not.toHaveBeenCalled();
  expect(saved(restarted)).toEqual({ n: 0 });
});

it("переносит сводку проверки в историческую заявку", async () => {
  const h = host();
  await start(h, { presence: exportPresence });
  seed(h, "checked", "Проверенная заявка");
  sql(h).run("INSERT INTO project(id,name,created_at,updated_at,created_by) VALUES ('p','Стенд',1,1,'seed')");
  sql(h).run("UPDATE campaign SET project_id='p' WHERE id='checked'");
  sql(h).run("INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('card','checked','p','Карточка','review','runnable',1,1,'seed')");
  sql(h).run("INSERT INTO check_run(run_id,task_id,attempt_id,run_no,command_id,simulated,complete,version_sources_json,created_at,updated_at,created_by) VALUES ('check','card','attempt',1,'cmd',0,0,'{}',1,1,'seed')");
  sql(h).run("INSERT INTO check_result(run_id,criterion_id,criterion_version,criterion_text,result,created_at,updated_at,created_by) VALUES ('check','k1',1,'Тесты','fail',1,1,'seed')");
  const digest = { tool: "vitest", unit: "tests", passed: 5, failed: 1, skipped: 0, warnings: null,
    failures: [{ name: "Пустой ответ", text: "Ожидался объект, получен null" }], more: [], hidden: 0, lines: 30 };
  sql(h).run("INSERT INTO check_command_output(run_id,criterion_id,command,exit_code,timed_out,tail,duration_ms,digest_json,created_at,updated_at,created_by) VALUES ('check','k1','npm test',1,0,'Подробный хвост',40,?,1,1,'seed')", [JSON.stringify(digest)]);
  const content = await file(h, "checked");
  expect(JSON.parse(content).requests[0].checkResults).toMatchObject([{ digest: {
    tool: "vitest", passed: 5, failed: 1, failures: [{ name: "Пустой ответ", text: "Ожидался объект, получен null" }],
  } }]);
  await h.unload();
  const archive = host();
  await start(archive, { presence: exportPresence });
  const { token, preview } = await upload(archive, content);
  expect(await apply(archive, token, preview)).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  expect(await archive.callRpc("import.read", { id: "checked" })).toMatchObject({ ok: true, value: {
    checkResults: [{ digest: { passed: 5, failed: 1, failures: [{ name: "Пустой ответ", text: "Ожидался объект, получен null" }] } }],
  } });
});

it("переносит снимок правил и их проверки только в историю", async () => {
  const source = host();
  await start(source, { presence: exportPresence });
  seed(source, "rule-run", "Проверки правил");
  const db = sql(source);
  const head = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  db.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,branch,state,rules_json,created_at,updated_at,created_by)
    VALUES ('rule-run','p0','fixture','stopped',?,1,1,'seed')`, ['[{"id":"rule-a","text":"Проверять зависимости","command":"make lint"}]']);
  db.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('pipeline:whole-check:rule-run',?,1,1,'seed')", [JSON.stringify({
    runId: "rule-run", candidateHead: head, outcome: "pass", checks: [], ruleChecks: [{
      command: "make lint", ids: ["rule-a"], outcome: "preexisting",
      candidate: { head, exitCode: 1, summary: "Ошибка зависимости" },
      baseline: { head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", exitCode: 1, summary: "Ошибка до заявки" },
    }],
  })]);
  const content = await file(source, "rule-run");
  const expected = {
    rules: [{ id: "rule-a", text: "Проверять зависимости", command: "make lint" }],
    ruleChecks: [{ ids: ["rule-a"], command: "make lint", outcome: "preexisting",
      candidate: { head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", exitCode: 1, summary: "Ошибка зависимости" },
      baseline: { head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", exitCode: 1, summary: "Ошибка до заявки" } }],
  };
  expect(JSON.parse(content).requests[0]).toMatchObject(expected);
  await source.unload();

  const archive = host();
  await start(archive, { presence: exportPresence });
  const { token, preview } = await upload(archive, content);
  expect(await apply(archive, token, preview)).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  expect(await archive.callRpc("import.read", { id: "rule-run" })).toMatchObject({ ok: true, value: expected });
  expect(sql(archive).get("SELECT count(*) AS n FROM project_rule")).toEqual({ n: 0 });
  expect(sql(archive).get("SELECT count(*) AS n FROM pipeline_run")).toEqual({ n: 0 });
});

it("без действующего допущенного свидетельства интерфейса импорт после предпросмотра не пишет", async () => {
  const source = host();
  await start(source, { presence: exportPresence });
  seed(source, "source-run", "Исследование");
  const content = await file(source, "source-run");
  await source.unload();
  const h = host();
  await start(h, { subject: (ctx) => {
    const parts = imperiumParts.subject!(ctx);
    return { ...parts, boundary: { ...parts.boundary, establish: (rd, evidence, scope) => {
      const current = parts.boundary.establish(rd, evidence, scope);
      if (scope !== undefined || !current.ok) return current;
      const { unsigned: _unsigned, ...subject } = current.subject;
      return { ok: true, subject };
    } } };
  } });
  const { token, preview } = await upload(h, content);
  expect(preview).toMatchObject({ ok: true });
  expect(await apply(h, token, preview)).toMatchObject({ ok: false, error: { code: "confirmation_required" } });
  expect(saved(h)).toEqual({ n: 0 });
});

it("живую заявку из собственного файла пропускает даже после правки", async () => {
  const h = host();
  await start(h, { presence: exportPresence });
  seed(h, "existing", "Как была");
  const content = await file(h, "existing");
  sql(h).run("UPDATE campaign SET title='Как стала' WHERE id='existing'");
  const { token, preview } = await upload(h, content);
  expect(preview).toMatchObject({ ok: true, value: { rows: [{ id: "existing", status: "live" }], totals: { new: 0, present: 1, conflict: 0 } } });
  expect(await apply(h, token, preview)).toEqual({ ok: true, value: { imported: 0, skipped: 1 } });
  expect(saved(h)).toEqual({ n: 0 });
  expect(sql(h).get("SELECT title FROM campaign WHERE id='existing'")).toEqual({ title: "Как стала" });
});

it("отклоняет чужую версию, неверный хеш, лишнее поле и конфликт с архивом без частичной записи", async () => {
  const source = host();
  await start(source, { presence: exportPresence });
  seed(source, "original", "Исходная");
  const original = await file(source, "original");
  await source.unload();

  const h = host();
  await start(h, { presence: exportPresence });
  for (const [content, code] of [
    [original.replace("Исходная", "Исправленная"), "integrity_failed"],
    [remake(original, (doc) => { doc.format = "imperium-export-v99"; }), "unsupported_export_version"],
    [remake(original, (doc) => { doc.requests[0].launch = true; }), "invalid_export"],
  ]) {
    expect((await upload(h, content!)).preview).toMatchObject({ ok: false, error: { code } });
    expect(saved(h)).toEqual({ n: 0 });
  }
  expect(await h.callRpc("import.begin", { bytes: 67_108_865 })).toMatchObject({ ok: false, error: { code: "export_too_large" } });
  const valid = await upload(h, original);
  expect(await apply(h, valid.token, valid.preview)).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  const conflict = remake(original, (doc) => {
    doc.scope = { scope: "project", id: "shared" };
    doc.requests[0].request.title = "Подмена";
    doc.requests[0].project = { id: "shared", title: "Общий", repository: null };
    doc.requests.push({ ...doc.requests[0], request: { ...doc.requests[0].request, id: "new", title: "Новая" } });
  });
  const mixed = await upload(h, conflict);
  expect(mixed.preview).toMatchObject({ ok: true, value: { totals: { new: 1, present: 0, conflict: 1 } } });
  expect(await apply(h, mixed.token, mixed.preview)).toMatchObject({ ok: false, error: { code: "import_conflict" } });
  expect(saved(h)).toEqual({ n: 1 });
  expect(await h.callRpc("import.read", { id: "new" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  await expect(h.callRpc("import.begin", { bytes: 11 }, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");
});

it("отказ второй записи откатывает первую; большая история остаётся в проверенной резервной копии", async () => {
  const source = host();
  await start(source, { presence: exportPresence });
  seed(source, "large", "Заявка с длинной историей");
  const content = remake(await file(source, "large"), (document) => {
    const own = document.requests[0];
    const project = { id: "shared", title: "Общий", repository: null };
    document.scope = { scope: "project", id: "shared" };
    own.project = project;
    own.requirementHistory = Array.from({ length: 5 }, (_, i) => ({ key: `edition-${i}`, body: [{ path: [], name: "text", value: "а".repeat(115_000) }] }));
    document.requests.push({ ...own, request: { ...own.request, id: "second", title: "Запасная заявка" }, requirementHistory: [] });
  });
  await source.unload();

  const path = makeTempDir();
  let block = true;
  const h = host(createStorageHost({ settings: { backupPath: path }, beforeWrite(query, args) {
    if (block && query.startsWith("INSERT INTO meta ") && String(args.flat()[0]).startsWith("imported-request:second:")) throw new Error("Сбой второй записи");
  } }));
  await start(h, { presence: exportPresence });
  const db = sql(h);
  const like = "SELECT key,value FROM meta WHERE key LIKE 'backup_last_%' ORDER BY key";
  const listPlan = "EXPLAIN QUERY PLAN SELECT key FROM meta WHERE key>=? AND key<? ORDER BY key LIMIT ?";
  expect(db.all<{ detail: string }>(listPlan, ["imported-request:", "imported-request;", 51]).map(({ detail }) => detail)).toEqual([
    "SEARCH meta USING COVERING INDEX sqlite_autoindex_meta_1 (key>? AND key<?)",
  ]);
  const before = db.all("EXPLAIN QUERY PLAN " + like);
  const timings = async () => {
    const write = performance.now();
    expect(await h.callRpc("backup.make", {})).toEqual({ ok: true });
    const copied = performance.now() - write;
    const read = performance.now();
    for (let i = 0; i < 500; i += 1) db.all(like);
    return { backupMs: Math.round(copied), meta500Ms: Math.round(performance.now() - read) };
  };
  db.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('comparison:payload',?,1,1,'seed')", [content]);
  const initial = await timings();
  db.run("DELETE FROM meta WHERE key='comparison:payload'");
  const first = await upload(h, content);
  expect(await apply(h, first.token, first.preview)).toMatchObject({ ok: false, error: { code: "import_unavailable" } });
  expect(saved(h)).toEqual({ n: 0 });
  block = false;
  expect(await apply(h, first.token, first.preview)).toEqual({ ok: true, value: { imported: 2, skipped: 0 } });
  expect(saved(h)).toEqual({ n: 2 });
  const result = await timings();
  const report = process.env.IMPERIUM_IMPORT_PROFILE;
  if (report) writeFileSync(report, JSON.stringify({ initial, result, bytes: Buffer.byteLength(content) }));
  expect(db.all("EXPLAIN QUERY PLAN " + like)).toEqual(before);
  expect(await h.callRpc("backup.list", {})).toMatchObject({ ok: true, value: { copies: [{ compatible: true }, { compatible: true }] } });
  const unparsed = db.get<{ key: string }>("SELECT key FROM meta WHERE key LIKE 'imported-request:large:%'")!;
  db.run("UPDATE meta SET value='не JSON' WHERE key=?", [unparsed.key]);
  expect(await h.callRpc("import.list", {})).toEqual({ ok: true, value: {
    requests: [{ id: "large", title: "Заявка с длинной историей" }, { id: "second", title: "Запасная заявка" }], next: null,
  } });
});

it("отказывает заявке больше восьми МиБ даже внутри допустимого файла", async () => {
  const source = host();
  await start(source, { presence: exportPresence });
  seed(source, "big", "Слишком большая");
  const content = remake(await file(source, "big"), (doc) => {
    doc.requests[0].requirementHistory = Array.from({ length: 33 }, (_, i) => ({ key: `edition-${i}`, body: [{ path: [], name: "text", value: "a".repeat(262_144) }] }));
  });
  const result = await upload(source, content);
  expect(result.preview).toMatchObject({ ok: false, error: { code: "export_too_large" } });
  expect(saved(source)).toEqual({ n: 0 });
});

it("схема не пропускает повторы ключей, вложенный JSON строкой и оборванные связи", async () => {
  const h = host();
  await start(h, { presence: exportPresence });
  seed(h, "review", "Название");
  const valid = await file(h, "review");
  const duplicate = valid.replace('"title":"Название"', '"title":"подмена","title":"Название"');
  expect((await upload(h, duplicate)).preview).toMatchObject({ ok: false, error: { code: "invalid_export" } });
  const absent = remake(valid, (file) => {
    file.requests[0].requirements = [{ id: "r", code: "R1", text: "Условие", status: "active", contractId: null, revision: 1 }];
    file.requests[0].requirementLinks = [{ id: "link", requirementId: "r", taskId: null, evidenceId: "missing", kind: "covers" }];
  });
  const nested = remake(valid, (file) => {
    file.requests[0].profiles = [{ id: "p", version: 1, body: '{"public_key":"pubMarker","messages":["chatMarker"]}' }];
  });
  for (const content of [absent, nested]) {
    expect((await upload(h, content)).preview).toMatchObject({ ok: false, error: { code: "invalid_export" } });
  }
  expect(saved(h)).toEqual({ n: 0 });
});

it("под запретом проекта предпросмотр, применение, чтение и удаление архива отвечают not_found", async () => {
  const source = host();
  await start(source, { presence: exportPresence });
  seed(source, "transfer", "Заявка");
  const content = remake(await file(source, "transfer"), (doc) => {
    doc.requests[0].project = { id: "p", title: "Проект", repository: null };
  });
  await source.unload();
  let denied = false;
  const h = host();
  await start(h, { loadSnapshot: (request) => denied && request.scope.project === "p" ? undefined : openLayers(request) });
  const permitted = await upload(h, content);
  denied = true;
  expect(await apply(h, permitted.token, permitted.preview)).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect((await upload(h, content)).preview).toMatchObject({ ok: false, error: { code: "not_found" } });
  const concealed = remake(content, (doc) => { doc.requests[0].project = null; });
  seed(h, "transfer", "Живая");
  sql(h).run("UPDATE campaign SET project_id='p' WHERE id='transfer'");
  expect((await upload(h, concealed)).preview).toMatchObject({ ok: false, error: { code: "not_found" } });
  sql(h).run("DELETE FROM campaign WHERE id='transfer'");
  denied = false;
  const again = await upload(h, content);
  expect(await apply(h, again.token, again.preview)).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  denied = true;
  expect(await h.callRpc("import.list", {})).toEqual({ ok: true, value: { requests: [], next: null } });
  for (const name of ["import.read", "import.delete"]) {
    expect(await h.callRpc(name, { id: "transfer" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  }
});


it("карта в прежнем проектном экспорте не меняет тождество заявки и не блокирует остальные", async () => {
  const source = host();
  await start(source, { presence: exportPresence });
  const db = sql(source);
  db.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Склад',1,1,'seed')");
  seed(source, "same", "Первая");
  seed(source, "next", "Вторая");
  db.run("UPDATE campaign SET project_id='p'");
  const alone = await file(source, "same");
  const other = JSON.parse(await file(source, "next")).requests[0];
  const legacy = remake(alone, doc => {
    doc.scope = { scope: "project", id: "p" };
    doc.requests[0].project.map = {
      commit: "1111111111111111111111111111111111111111", createdAt: 10, stale: [], incomplete: false,
      map: { overview: "Карта", parts: [], howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] },
    };
    doc.requests.push(other);
  });
  await source.unload();
  const target = host();
  await start(target, { presence: exportPresence });
  const first = await upload(target, alone);
  expect(await apply(target, first.token, first.preview)).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  const second = await upload(target, legacy);
  expect(second.preview).toMatchObject({ ok: true, value: { totals: { new: 1, present: 1, conflict: 0 } } });
  expect(await apply(target, second.token, second.preview)).toEqual({ ok: true, value: { imported: 1, skipped: 1 } });
});


it("экспортирует режим заявки в исторический снимок, импорт не создаёт исполнение", async () => {
  const h = host();
  await start(h, { presence: exportPresence });
  const db = sql(h);
  seed(h, "invoice-history", "История изменений счетов");
  db.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,finish_started,created_at,updated_at,created_by)
    VALUES ('invoice-history','fixture',1,'imperium/invoice-history','running',1,1,1,'seed')`);
  const content = await file(h, "invoice-history");
  expect(JSON.parse(content).requests[0].run).toMatchObject({ state: "running", finishStarted: true });
  await h.unload();
  const other = host();
  await start(other, { presence: exportPresence });
  const { token, preview } = await upload(other, content);
  expect(await apply(other, token, preview)).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  expect(await other.callRpc("import.read", { id: "invoice-history" }))
    .toMatchObject({ ok: true, value: { run: { state: "running", finishStarted: true } } });
  expect(sql(other).get("SELECT count(*) AS n FROM pipeline_run")).toEqual({ n: 0 });
  expect(sql(other).get("SELECT count(*) AS n FROM outbox")).toEqual({ n: 0 });
});
