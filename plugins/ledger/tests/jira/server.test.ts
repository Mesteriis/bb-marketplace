import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { capture, decode, initializeBackupProfile, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { setup } from "../server/fixture.ts";
import { fakeJira, fakeVault, type FakeSite } from "./fake.ts";

const ALPHA = "https://alpha.atlassian.net";
const BETA = "https://beta.atlassian.net";
const FILE = "https://file.atlassian.net";
const alphaBasic1 = "Basic YWxwaGFAZXhhbXBsZS50ZXN0OmFscGhhLWtleS0wMDAx";
const alphaBasic2 = "Basic YWxwaGFAZXhhbXBsZS50ZXN0OmFscGhhLWtleS0wMDAy";
const betaBasic = "Basic YmV0YUBleGFtcGxlLnRlc3Q6YmV0YS1rZXktMDAwMQ==";
const fileCredential = "ZmlsZUBleGFtcGxlLnRlc3Q6ZmlsZS1rZXk=";

const alphaConnection = { kind: "jiraConnection", id: "alpha-jira", clientId: "alpha", instance: "alpha-jira",
  origin: ALPHA, email: "alpha@example.test" };
const betaConnection = { kind: "jiraConnection", id: "beta-jira", clientId: "beta", instance: "beta-jira",
  origin: BETA, email: "beta@example.test" };

function alphaSite(overrides: Partial<FakeSite> = {}): FakeSite {
  return {
    authorization: alphaBasic1, accountId: "acc-alpha", displayName: "Синтетический Альфа",
    projects: { AAA: "Проект Альфа" },
    worklogs: [
      { issueKey: "AAA-1", id: "101", started: "2026-10-12T09:00:00.000+0000", seconds: 1800, accountId: "acc-alpha" },
      { issueKey: "BBB-7", id: "999", started: "2026-10-12T09:00:00.000+0000", seconds: 60, accountId: "acc-alpha" },
    ],
    ...overrides,
  };
}
function betaSite(overrides: Partial<FakeSite> = {}): FakeSite {
  return {
    authorization: betaBasic, accountId: "acc-beta", displayName: "Синтетический Бета",
    projects: { BBB: "Проект Бета" },
    worklogs: [{ issueKey: "BBB-1", id: "201", started: "2026-10-13T09:00:00.000+0000", seconds: 900, accountId: "acc-beta" }],
    ...overrides,
  };
}

async function world(t: TestContext, configPath?: string, dataDir?: string) {
  const host = await setup(t, dataDir, configPath);
  const vault = fakeVault(host.harness);
  const token = await host.unlock();
  const responses: unknown[] = [];
  const errors: string[] = [];
  const call = async (method: string, input: object = {}) => {
    try {
      const result = await host.rpc(method, { token, ...input });
      responses.push(result);
      return result as never;
    } catch (error) {
      errors.push(String((error as Error).message));
      throw error;
    }
  };
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетический предприниматель", timeZone: "UTC" });
  for (const [id, name] of [["alpha", "Клиент Альфа"], ["beta", "Клиент Бета"]]) {
    await call("registry.add", { kind: "client", id, businessId: "biz", name });
  }
  await call("registry.add", { kind: "project", id: "pa", clientId: "alpha", name: "Альфа", jiraInstance: "alpha-jira", jiraProjectKey: "AAA" });
  await call("registry.add", { kind: "project", id: "pb", clientId: "beta", name: "Бета", jiraInstance: "beta-jira", jiraProjectKey: "BBB" });
  const db = host.bb.storage.database();
  const importWorklog = (instance: string, id: string, issue: string, seconds: number) => db.prepare(`INSERT INTO imported_worklogs
    (instance, remote_id, source_connection, updated_at, deleted, issue_id, issue_key, space, day, seconds, started_at)
    VALUES (?, ?, 'synthetic', 1, 0, NULL, ?, NULL, '2026-10-12', ?, NULL)`).run(instance, id, issue, seconds);
  const calendar = () => call("time.calendar", { view: "month", anchor: "2026-10-12" }) as Promise<{
    entries: { origin: string; remoteId: string; seconds: number | null; jira: { instance: string } }[]; jiraComplete: boolean;
  }>;
  const rows = async () => (await calendar()).entries
    .map(row => [row.origin, row.jira.instance, row.remoteId, row.seconds]).sort((a, b) => String(a).localeCompare(String(b)));
  return { ...host, vault, token, call, responses, errors, db, importWorklog, calendar, rows };
}

test("два клиента со своими подключениями: календарь собирает обе Jira, каждая со своим ключом и проектами", async t => {
  const env = await world(t);
  const requests = fakeJira(t, { [ALPHA]: alphaSite(), [BETA]: betaSite() });
  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  await env.call("jira.connection.save", { connection: betaConnection, apiToken: "beta-key-0001" });
  assert.equal(requests.length, 0);

  assert.deepEqual(await env.rows(), [
    ["jira", "alpha-jira", "101", 1800],
    ["jira", "beta-jira", "201", 900],
  ]);
  await env.calendar();
  const byOrigin = (origin: string) => requests.filter(request => request.origin === origin);
  assert.deepEqual(byOrigin(ALPHA).filter(request => request.path === "/rest/api/3/myself").length, 1);
  assert.deepEqual(byOrigin(BETA).filter(request => request.path === "/rest/api/3/myself").length, 1);
  assert.deepEqual([...new Set(byOrigin(ALPHA).map(request => request.authorization))], [alphaBasic1]);
  assert.deepEqual([...new Set(byOrigin(BETA).map(request => request.authorization))], [betaBasic]);
  const jql = (origin: string) => [...new Set(byOrigin(origin).filter(request => request.path === "/rest/api/3/search/jql")
    .map(request => String((request.body as { jql: string }).jql).split(" AND ")[0]))];
  assert.deepEqual(jql(ALPHA), ["project in (AAA)"]);
  assert.deepEqual(jql(BETA), ["project in (BBB)"]);
  assert.deepEqual(requests.filter(request => !request.path.startsWith("/rest/api/3/")), []);
});

test("подключение во время работы, смена ключа, правка без ключа и отключение действуют без перезапуска", async t => {
  const env = await world(t);
  const sites = { [ALPHA]: alphaSite({ worklogs: [
    { issueKey: "AAA-9", id: "900", started: "2026-10-12T09:00:00.000+0000", seconds: 1200, accountId: "acc-alpha" },
  ] }) };
  const requests = fakeJira(t, sites);
  env.importWorklog("alpha-jira", "900", "AAA-9", 1200);

  assert.deepEqual(await env.rows(), [["mactower", "alpha-jira", "900", 1200]]);
  const before = await env.call("workspace.time", {}) as { jiraNotices: unknown[] };
  assert.deepEqual(before.jiraNotices, [
    { clientName: "Клиент Альфа", instance: "alpha-jira", kind: "disconnected", reason: "Jira не подключена" },
    { clientName: "Клиент Бета", instance: "beta-jira", kind: "disconnected", reason: "Jira не подключена" },
  ]);
  assert.equal(requests.length, 0);

  const created = await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" }) as {
    connection: object; status: { state: string; label: string };
  };
  assert.deepEqual(created, { connection: alphaConnection, status: { state: "unchecked", label: "не проверено" } });
  assert.deepEqual(await env.rows(), [["jira", "alpha-jira", "900", 1200]]);
  await env.calendar();
  const myself = () => requests.filter(request => request.path === "/rest/api/3/myself").map(request => request.authorization);
  assert.deepEqual(myself(), [alphaBasic1]);

  sites[ALPHA].authorization = alphaBasic2;
  await env.call("jira.connection.save", { connection: alphaConnection, expected: alphaConnection, apiToken: "alpha-key-0002" });
  await env.calendar();
  assert.deepEqual(myself(), [alphaBasic1, alphaBasic2]);

  await env.call("jira.connection.save", { connection: alphaConnection, expected: alphaConnection });
  assert.deepEqual([...env.vault.secrets.values()], ["alpha-key-0002"]);
  await env.calendar();
  assert.deepEqual(myself(), [alphaBasic1, alphaBasic2]);

  const disabled = await env.call("jira.connection.disable", { id: "alpha-jira", expected: alphaConnection }) as object;
  assert.deepEqual(disabled, { connection: { ...alphaConnection, disabled: true }, status: { state: "disabled", label: "отключено" } });
  assert.equal(env.vault.secrets.size, 0);
  const count = requests.length;
  assert.deepEqual(await env.rows(), [["mactower", "alpha-jira", "900", 1200]]);
  assert.equal(requests.length, count);
  const after = await env.call("workspace.time", {}) as { jiraNotices: unknown[] };
  assert.deepEqual(after.jiraNotices[0],
    { clientName: "Клиент Альфа", instance: "alpha-jira", kind: "disconnected", reason: "подключение отключено" });
  assert.deepEqual(await env.call("registry.list", { kind: "project" }).then(page => (page as { items: unknown[] }).items.length), 2);
});

test("отказ /myself у одного подключения не мешает второму и не прячет перенесённые списания", async t => {
  const env = await world(t);
  fakeJira(t, { [ALPHA]: alphaSite({ authorization: "Basic другой" }), [BETA]: betaSite() });
  env.importWorklog("alpha-jira", "900", "AAA-9", 1200);
  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  await env.call("jira.connection.save", { connection: betaConnection, apiToken: "beta-key-0001" });

  const calendar = await env.calendar();
  assert.equal(calendar.jiraComplete, false);
  assert.deepEqual(await env.rows(), [["jira", "beta-jira", "201", 900], ["mactower", "alpha-jira", "900", null]]);
  const listed = await env.call("jira.connections", {}) as { items: { connection: { id: string }; status: object }[] };
  assert.deepEqual(listed.items.map(item => [item.connection.id, item.status]), [
    ["alpha-jira", { state: "rejected", label: "Jira не приняла почту и ключ" }],
    ["beta-jira", { state: "connected", label: "подключено" }],
  ]);
  const workspace = await env.call("workspace.time", {}) as { jiraNotices: unknown[]; jiraUnavailable: boolean };
  assert.deepEqual(workspace.jiraNotices, [
    { clientName: "Клиент Альфа", instance: "alpha-jira", kind: "failing", reason: "Jira не приняла почту и ключ" },
  ]);
  assert.equal(workspace.jiraUnavailable, false);
});

test("проверка подключения называет учётную запись и недоступный проект; список проектов Jira читается постранично", async t => {
  const env = await world(t);
  const sites = { [ALPHA]: alphaSite({ projects: { AAA: "Проект Альфа", AAB: "Второй", AAC: "Скрытый", AAD: "Четвёртый" }, hidden: ["AAC"] }) };
  const requests = fakeJira(t, sites);
  await env.call("registry.add", { kind: "project", id: "pc", clientId: "alpha", name: "Скрытый", jiraInstance: "alpha-jira", jiraProjectKey: "AAC" });
  assert.deepEqual(await env.call("jira.connection.check", { id: "alpha-jira" }).catch(() => "нет подключения"), "нет подключения");
  await env.call("jira.connection.save", { connection: alphaConnection });
  assert.deepEqual(await env.call("jira.connection.check", { id: "alpha-jira" }), {
    status: { state: "missing_key", label: "ключ не задан" }, account: null, projects: [],
  });
  await assert.rejects(env.call("jira.projects", { clientId: "alpha", instance: "alpha-jira" }), { message: "Ключ API не задан." });
  assert.equal(requests.length, 0);

  await env.call("jira.connection.save", { connection: alphaConnection, expected: alphaConnection, apiToken: "alpha-key-0001" });
  assert.deepEqual(await env.call("jira.connection.check", { id: "alpha-jira" }), {
    status: { state: "project_denied", label: "нет доступа к проекту AAC" }, account: "Синтетический Альфа",
    projects: [{ key: "AAA", available: true }, { key: "AAC", available: false }],
  });
  assert.deepEqual(await env.call("jira.projects", { clientId: "alpha", instance: "alpha-jira" }), { projects: [
    { key: "AAA", name: "Проект Альфа" }, { key: "AAB", name: "Второй" }, { key: "AAD", name: "Четвёртый" },
  ] });
  assert.deepEqual(requests.filter(request => request.path.startsWith("/rest/api/3/project/search")).map(request => request.path), [
    "/rest/api/3/project/search?startAt=0&maxResults=50&orderBy=key",
    "/rest/api/3/project/search?startAt=2&maxResults=50&orderBy=key",
  ]);
  await assert.rejects(env.call("jira.projects", { clientId: "beta", instance: "alpha-jira" }), { message: "Подключение Jira не найдено у клиента." });
  sites[ALPHA].status = 503;
  await assert.rejects(env.call("jira.projects", { clientId: "alpha", instance: "alpha-jira" }), { message: "Jira не отвечает." });
});

test("ключ не попадает в ответы, журналы, тексты ошибок и снимок базы", async t => {
  const env = await world(t);
  const sites = { [ALPHA]: alphaSite() };
  fakeJira(t, sites);
  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  await env.calendar();
  await env.call("jira.connections", {});
  await env.call("jira.connection.check", { id: "alpha-jira" });
  await env.call("jira.connection.save", { connection: alphaConnection, expected: alphaConnection });
  await env.call("workspace.time", {});
  await env.call("registry.journal", {});
  await env.call("registry.list", { kind: "jiraConnection" });
  sites[ALPHA].status = 500;
  await env.calendar().catch(() => undefined);
  await env.call("jira.connection.check", { id: "alpha-jira" });
  await env.call("jira.projects", { clientId: "alpha", instance: "alpha-jira" }).catch(() => undefined);
  sites[ALPHA].status = 401;
  await env.call("jira.connection.check", { id: "alpha-jira" });
  await env.call("jira.connection.save", { connection: alphaConnection, expected: alphaConnection, apiToken: "bad key alpha-key-0001" })
    .catch(() => undefined);
  await env.call("jira.connection.save", { connection: { ...alphaConnection, origin: "https://evil.example" }, expected: alphaConnection,
    apiToken: "alpha-key-0001" }).catch(() => undefined);

  const storage = env.bb.storage.database();
  const source = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const snapshot = capture(source, "2026-10-26T00:00:00Z", 5_000_000);
  const tables = storage.prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type='table'").all()
    .map(row => storage.prepare(`SELECT * FROM "${String(row.name)}"`).all());
  const logs = env.harness.inspection.logEntries;
  assert.ok(env.errors.length >= 3);
  for (const [label, text] of [
    ["ответы", JSON.stringify(env.responses)], ["ошибки", JSON.stringify(env.errors)], ["журнал плагина", JSON.stringify(logs)],
    ["таблицы", JSON.stringify(tables)], ["снимок", Buffer.from(snapshot).toString("latin1")],
  ] as const) {
    assert.equal(text.includes("alpha-key-0001"), false, label);
    assert.equal(text.includes("YWxwaGFAZXhhbXBsZS50ZXN0OmFscGhhLWtleS0wMDAx"), false, label);
  }
});

test("реестр: уникальный инстанс, проекты только своего клиента, адрес Atlassian без пути", async t => {
  const env = await world(t);
  fakeJira(t, {});
  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  const second = { ...alphaConnection, id: "alpha-second", instance: "alpha-second", origin: "https://alpha2.atlassian.net" };
  await env.call("jira.connection.save", { connection: second });
  await assert.rejects(env.call("jira.connection.save", { connection: { ...betaConnection, instance: "alpha-second" } }),
    { message: "Имя инстанса уже занято другим подключением Jira." });
  await assert.rejects(env.call("jira.connection.save", { connection: { ...betaConnection, instance: "orphan" } }).then(() =>
    env.call("registry.add", { kind: "project", id: "px", clientId: "alpha", name: "Чужой", jiraInstance: "orphan", jiraProjectKey: "XXX" })),
  { message: "Проект может ссылаться только на подключение Jira своего клиента." });
  const project = { kind: "project", id: "pa", clientId: "alpha", name: "Альфа", jiraInstance: "alpha-jira", jiraProjectKey: "AAA" };
  await assert.rejects(env.call("registry.update", { record: { ...project, jiraInstance: "orphan" }, expected: project }),
    { message: "Проект может ссылаться только на подключение Jira своего клиента." });
  await env.call("registry.add", { kind: "project", id: "free", clientId: "alpha", name: "Без подключения", jiraInstance: "legacy", jiraProjectKey: "LEG" });
  await assert.rejects(env.call("jira.connection.save", { connection: { ...betaConnection, id: "takes-alpha", instance: "pa-takeover" } })
    .then(() => env.call("jira.connection.save", { connection: { ...betaConnection, id: "legacy", instance: "legacy" } })),
  { message: "Инстанс уже используется проектами другого клиента." });
  await assert.rejects(env.call("jira.connection.save", { connection: { ...alphaConnection, instance: "renamed" }, expected: alphaConnection }),
    { message: "Имя инстанса подключения не меняется." });
  for (const origin of ["https://alpha.example.com", "https://alpha.atlassian.net/jira", "http://alpha.atlassian.net",
    "https://alpha.atlassian.net:8443", "https://alpha.atlassian.net/"]) {
    await assert.rejects(env.call("jira.connection.save", { connection: { ...alphaConnection, id: "bad", instance: "bad", origin } }),
      (error: Error) => !error.message.includes("alpha-key"), origin);
  }
  assert.deepEqual((await env.call("registry.list", { kind: "jiraConnection" }) as { items: { id: string }[] }).items.map(item => item.id),
    ["alpha-jira", "alpha-second", "beta-jira", "takes-alpha"]);
  const workspace = await env.call("workspace.time", {}) as { jiraNotices: { instance: string; reason: string }[] };
  assert.deepEqual(workspace.jiraNotices.find(notice => notice.instance === "legacy"),
    { clientName: "Клиент Альфа", instance: "legacy", kind: "disconnected", reason: "Jira не подключена" });

  const storage = env.bb.storage.database();
  const source = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const snapshot = decode(capture(source, "2026-10-26T00:00:00Z", 5_000_000));
  preview(source, snapshot);
  const fresh = new DatabaseSync(":memory:");
  t.after(() => fresh.close());
  initializeBackupProfile(source, fresh);
  restore(fresh, snapshot);
  assert.equal(fresh.prepare("SELECT count(*) AS total FROM ledger_registry_records WHERE kind='jiraConnection'").get()?.total, 4);
});

test("файл LEDGER_AUTONAME_CONFIG — запасной путь; подключение реестра для того же инстанса главнее", async t => {
  const directory = mkdtempSync(join(tmpdir(), "ledger-jira-file-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  writeFileSync(path, JSON.stringify({ archive: "legacy", contractId: "legacy", tax: [], jira: [
    { instance: "alpha-jira", projects: ["AAA"], accountId: "acc-file", origin: FILE, credentialEnv: "LEDGER_JIRA_SYNTHETIC" },
  ] }), { mode: 0o600 });
  const previous = process.env.LEDGER_JIRA_SYNTHETIC;
  process.env.LEDGER_JIRA_SYNTHETIC = fileCredential;
  t.after(() => {
    if (previous === undefined) delete process.env.LEDGER_JIRA_SYNTHETIC;
    else process.env.LEDGER_JIRA_SYNTHETIC = previous;
  });
  const env = await world(t, path, directory);
  const requests = fakeJira(t, {
    [FILE]: alphaSite({ authorization: `Basic ${fileCredential}`, accountId: "acc-file", worklogs: [
      { issueKey: "AAA-3", id: "303", started: "2026-10-12T09:00:00.000+0000", seconds: 300, accountId: "acc-file" },
    ] }),
    [ALPHA]: alphaSite(),
  });
  assert.deepEqual(await env.rows(), [["jira", "alpha-jira", "303", 300]]);
  assert.deepEqual([...new Set(requests.map(request => request.origin))], [FILE]);
  assert.equal(requests.some(request => request.path === "/rest/api/3/myself"), false);
  const listed = await env.call("jira.connections", {}) as { file: unknown[] };
  assert.deepEqual(listed.file, [{ instance: "alpha-jira", origin: FILE, projects: ["AAA"], overridden: false }]);

  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  requests.length = 0;
  assert.deepEqual(await env.rows(), [["jira", "alpha-jira", "101", 1800]]);
  assert.deepEqual([...new Set(requests.map(request => request.origin))], [ALPHA]);
  assert.deepEqual((await env.call("jira.connections", {}) as { file: unknown[] }).file,
    [{ instance: "alpha-jira", origin: FILE, projects: ["AAA"], overridden: true }]);
});

test("старая база без подключений открывается, а старый снимок восстанавливается", async t => {
  const env = await world(t);
  fakeJira(t, {});
  assert.deepEqual(await env.call("jira.connections", {}), { items: [], file: [] });
  const { readFileSync } = await import("node:fs");
  const old = decode(readFileSync(new URL("../accounting-context/snapshot-before-non-invoice.json", import.meta.url)));
  const storage = env.bb.storage.database();
  const source = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  preview(source, old);
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  initializeBackupProfile(source, target);
  restore(target, old);
  assert.equal(target.prepare("SELECT count(*) AS total FROM ledger_registry_records WHERE kind='jiraConnection'").get()?.total, 0);
});
