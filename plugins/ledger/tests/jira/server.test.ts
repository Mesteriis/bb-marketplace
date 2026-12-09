import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { capture, decode, initializeBackupProfile, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { createJiraGateway } from "../../src/adapters/bb/jira/gateway.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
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
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "alpha-jira", kind: "disconnected", reason: "Jira не подключена" },
    { clientId: "beta", clientName: "Клиент Бета", instance: "beta-jira", kind: "disconnected", reason: "Jira не подключена" },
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
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "alpha-jira", kind: "disconnected", reason: "подключение отключено" });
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
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "alpha-jira", kind: "failing", reason: "Jira не приняла почту и ключ" },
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
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "legacy", kind: "disconnected", reason: "Jira не подключена" });

  const storage = env.bb.storage.database();
  const source = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const snapshot = decode(capture(source, "2026-10-26T00:00:00Z", 5_000_000));
  preview(source, snapshot);
  const fresh = new DatabaseSync(":memory:");
  t.after(() => fresh.close());
  initializeBackupProfile(source, fresh);
  await restore(fresh, snapshot);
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
  await restore(target, old);
  assert.equal(target.prepare("SELECT count(*) AS total FROM ledger_registry_records WHERE kind='jiraConnection'").get()?.total, 0);
});

async function billingFor(env: Awaited<ReturnType<typeof world>>) {
  for (const row of [
    { kind: "contract", id: "ac", clientId: "alpha", reference: "A-1", conversion: { kind: "none" } },
    { kind: "contractVersion", id: "ac-v1", contractId: "ac", version: 1, startsOn: "2026-10-01", source: "Синтетические условия" },
    { kind: "project", id: "pl", clientId: "alpha", name: "Локальный" },
    { kind: "rate", id: "ac-pl", contractId: "ac", projectId: "pl", minor: "6000", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-10-01", endsBefore: null },
  ]) await env.call("registry.add", row);
  await env.call("registry.setSettlement", { contractId: "ac", clientId: "alpha", contour: "autonomo", currency: "EUR", accountId: "alpha-bank" });
  const storage = env.bb.storage.database();
  createTimeStore({
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  }).insert({
    id: "local-work", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "pl", contractId: "ac", taskId: "local-1", jira: null },
    startedAt: "2026-10-12T08:00:00Z", seconds: 3600, comment: "",
  });
  return { contractId: "ac", month: "2026-10", compensations: [] };
}

test("включённое подключение без ключа делает период неполным, расчёт и закрытие отказывают; отключённое — как до ветки", async t => {
  const env = await world(t);
  fakeJira(t, { [ALPHA]: alphaSite({ worklogs: [] }) });
  await env.call("registry.add", { kind: "project", id: "legacy", clientId: "alpha", name: "Без подключения", jiraInstance: "legacy", jiraProjectKey: "LEG" });
  const selection = await billingFor(env);
  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  env.vault.secrets.clear();

  assert.equal((await env.calendar()).jiraComplete, false);
  const blocked = "Jira клиента «Клиент Альфа» (подключение alpha-jira) не работает: ключ не задан. "
    + "Расчёт и закрытие месяца невозможны, пока подключение не заработает или не будет отключено.";
  await assert.rejects(env.call("billing.preview", selection), { code: "conflict", message: blocked });
  await assert.rejects(env.call("billing.close", { ...selection, expectedDigest: "0".repeat(64), expectedVersion: 0 }),
    { code: "conflict", message: blocked });
  assert.deepEqual(await env.call("jira.notices", { clientId: "alpha" }), { notices: [
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "alpha-jira", kind: "failing", reason: "ключ не задан" },
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "legacy", kind: "disconnected", reason: "Jira не подключена" },
  ] });

  await env.call("jira.connection.disable", { id: "alpha-jira", expected: alphaConnection });
  assert.equal((await env.calendar()).jiraComplete, true);
  const preview = await env.call("billing.preview", selection) as { digest: string; calculation: { servicesMinor?: string } };
  const closed = await env.call("billing.close", { ...selection, expectedDigest: preview.digest, expectedVersion: 0 }) as { version: number };
  assert.equal(closed.version, 1);
  assert.deepEqual((await env.call("jira.notices", { clientId: "alpha" }) as { notices: unknown[] }).notices[0],
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "alpha-jira", kind: "disconnected", reason: "подключение отключено" });
});

test("экран времени не ходит в сеть, отказ /myself запоминается на срок памяти", async t => {
  const env = await world(t);
  const SLOW = "https://slow.atlassian.net";
  const requests = fakeJira(t, { [ALPHA]: alphaSite({ authorization: "Basic другой" }), [SLOW]: alphaSite({ hang: true }) });
  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  await env.call("jira.connection.save", { connection: { ...betaConnection, origin: SLOW }, apiToken: "beta-key-0001" });

  const started = Date.now();
  const screen = await env.call("workspace.time", {}) as { jiraNotices: unknown[] };
  assert.ok(Date.now() - started < 2000);
  assert.equal(requests.length, 0);
  assert.deepEqual(screen.jiraNotices, []);

  const myself = () => requests.filter(request => request.origin === ALPHA && request.path === "/rest/api/3/myself").length;
  const storage = env.bb.storage.database();
  storage.exec("DELETE FROM ledger_registry_records WHERE kind='jiraConnection' AND id='beta-jira'");
  await env.calendar();
  await env.calendar();
  assert.equal(myself(), 1);
  const after = await env.call("workspace.time", {}) as { jiraNotices: unknown[] };
  assert.deepEqual(after.jiraNotices, [
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "alpha-jira", kind: "failing", reason: "Jira не приняла почту и ключ" },
    { clientId: "beta", clientName: "Клиент Бета", instance: "beta-jira", kind: "disconnected", reason: "Jira не подключена" },
  ]);
  assert.equal(myself(), 1);
});

test("подключения опрашиваются параллельно, зависшее не задерживает остальные, одновременные /myself объединяются", async t => {
  const SLOW = "https://slow.atlassian.net";
  const requests = fakeJira(t, { [ALPHA]: alphaSite(), [SLOW]: alphaSite({ hang: true }) });
  const connections = [alphaConnection, { ...betaConnection, origin: SLOW }].map(item => ({ ...item, kind: "jiraConnection" as const }));
  const gateway = createJiraGateway({
    registry: {
      connections: () => connections,
      projects: () => [{ clientId: "alpha", jiraInstance: "alpha-jira", jiraProjectKey: "AAA" },
        { clientId: "beta", jiraInstance: "beta-jira", jiraProjectKey: "BBB" }],
      clientName: id => id,
    },
    keys: { get: async id => id === "alpha-jira" ? "alpha-key-0001" : "beta-key-0001", put: async () => {}, remove: async () => {} },
    file: [], timeZone: "UTC", warn: () => {}, timeoutMs: 200,
  });
  const window = { from: "2026-10-01", through: "2026-10-31" };
  const started = Date.now();
  const [first, second] = await Promise.all([gateway.time.listPartial!(window), gateway.time.listPartial!(window)]);
  assert.ok(Date.now() - started < 1500);
  assert.deepEqual(first.unavailable, ["beta-jira"]);
  assert.deepEqual(first.worklogs.map(row => row.remoteId), ["101"]);
  assert.deepEqual(second.worklogs.map(row => row.remoteId), ["101"]);
  assert.equal(requests.filter(request => request.origin === ALPHA && request.path === "/rest/api/3/myself").length, 1);
  assert.equal(requests.filter(request => request.origin === SLOW && request.path === "/rest/api/3/myself").length, 1);
});

test("мелочи проверки: чужой старый ключ не подхватывается, клиент не меняется, id уникален в профиле, сбой Vault не теряет запись", async t => {
  const env = await world(t);
  fakeJira(t, {});
  env.vault.secrets.set("ledger-jira:v1:alpha-jira", "stale-key-0001");
  const created = await env.call("jira.connection.save", { connection: alphaConnection }) as { status: { state: string } };
  assert.equal(created.status.state, "missing_key");
  assert.equal(env.vault.secrets.size, 0);

  await assert.rejects(env.call("jira.connection.save", { connection: { ...alphaConnection, clientId: "beta" }, expected: alphaConnection }),
    { message: "Нельзя менять родительскую запись реестра." });

  const clash = await env.call("jira.connection.save", { connection: { ...betaConnection, id: "alpha-jira" }, apiToken: "beta-key-0001" }) as {
    connection: { id: string };
  };
  assert.equal(clash.connection.id, "alpha-jira-2");

  env.vault.state.available = false;
  const third = { ...betaConnection, id: "beta-third", instance: "beta-third", origin: "https://beta3.atlassian.net" };
  await assert.rejects(env.call("jira.connection.save", { connection: third, apiToken: "beta-key-0003" }),
    { message: "Хранилище ключей недоступно: подключение не сохранено." });
  const beta = { ...betaConnection, id: "alpha-jira-2" };
  assert.deepEqual(await env.call("jira.connection.save", { connection: beta, expected: beta, apiToken: "beta-key-0003" }), {
    connection: beta, status: { state: "vault_unavailable", label: "хранилище ключей недоступно" },
    warning: "Подключение сохранено, но ключ не записан: хранилище ключей недоступно. Откройте «Изменить» и введите ключ ещё раз.",
  });
  env.vault.state.available = true;
  assert.equal(Object.hasOwn(await env.call("workspace.registry", {}) as object, "jiraUnavailable"), false);
});

async function twoContracts(env: Awaited<ReturnType<typeof world>>) {
  const storage = env.bb.storage.database();
  const times = createTimeStore({
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  });
  const selections: Record<string, { contractId: string; month: string; compensations: never[] }> = {};
  for (const [client, contract, project, account, minor] of [
    ["alpha", "ac", "pl", "alpha-bank", "6000"], ["beta", "bc", "plb", "beta-bank", "9000"],
  ] as const) {
    for (const row of [
      { kind: "contract", id: contract, clientId: client, reference: contract.toUpperCase(), conversion: { kind: "none" } },
      { kind: "contractVersion", id: `${contract}-v1`, contractId: contract, version: 1, startsOn: "2026-10-01", source: "Синтетические условия" },
      { kind: "project", id: project, clientId: client, name: `Локальный ${client}` },
      { kind: "rate", id: `${contract}-${project}`, contractId: contract, projectId: project, minor, currency: "EUR", unit: "hour",
        source: "Синтетическая ставка", startsOn: "2026-10-01", endsBefore: null },
    ]) await env.call("registry.add", row);
    await env.call("registry.setSettlement", { contractId: contract, clientId: client, contour: "autonomo", currency: "EUR", accountId: account });
    times.insert({
      id: `local-${client}`, source: "manual", sourceId: null, state: "submitted", remoteId: null,
      target: { projectId: project, contractId: contract, taskId: `local-${client}`, jira: null },
      startedAt: "2026-10-12T08:00:00Z", seconds: 3600, comment: "",
    });
    selections[client] = { contractId: contract, month: "2026-10", compensations: [] };
  }
  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  await env.call("jira.connection.save", { connection: betaConnection, apiToken: "beta-key-0001" });
  return selections;
}

const refusedBy = (client: string, instance: string) => `Jira клиента «${client}» (подключение ${instance}) не работает: `
  + "Jira не приняла почту и ключ. Расчёт и закрытие месяца невозможны, пока подключение не заработает или не будет отключено.";

async function closes(env: Awaited<ReturnType<typeof world>>, selection: object, servicesMinor: string) {
  const preview = await env.call("billing.preview", selection) as { digest: string; calculation: { servicesMinor: string } };
  assert.equal(preview.calculation.servicesMinor, servicesMinor);
  const closed = await env.call("billing.close", { ...selection, expectedDigest: preview.digest, expectedVersion: 0 }) as { version: number };
  assert.equal(closed.version, 1);
}

async function refuses(env: Awaited<ReturnType<typeof world>>, selection: object, message: string) {
  await assert.rejects(env.call("billing.preview", selection), { code: "conflict", message });
  await assert.rejects(env.call("billing.close", { ...selection, expectedDigest: "0".repeat(64), expectedVersion: 0 }),
    { code: "conflict", message });
}

for (const [label, broken] of [
  ["у клиента А Jira отказывает: договор Б закрывается, договор А — нет", ["alpha"]],
  ["у клиента Б Jira отказывает: договор А закрывается, договор Б — нет", ["beta"]],
  ["обе Jira отказывают: оба договора не закрываются", ["alpha", "beta"]],
] as const) {
  test(`полнота периода по клиенту: ${label}`, async t => {
    const failing: readonly string[] = broken;
    const env = await world(t);
    fakeJira(t, {
      [ALPHA]: alphaSite({ worklogs: [], authorization: failing.includes("alpha") ? "Basic другой" : alphaBasic1 }),
      [BETA]: betaSite({ worklogs: [], authorization: failing.includes("beta") ? "Basic другой" : betaBasic }),
    });
    const selections = await twoContracts(env);
    assert.equal((await env.calendar()).jiraComplete, false);
    for (const [client, name, instance, minor] of [
      ["alpha", "Клиент Альфа", "alpha-jira", "6000"], ["beta", "Клиент Бета", "beta-jira", "9000"],
    ] as const) {
      if (failing.includes(client)) await refuses(env, selections[client]!, refusedBy(name, instance));
      else await closes(env, selections[client]!, minor);
    }
  });
}

test("строка, неоднозначная между договорами разных клиентов, требует разбора у обоих", async t => {
  const env = await world(t);
  fakeJira(t, { [ALPHA]: alphaSite({ worklogs: [] }), [BETA]: betaSite({ worklogs: [] }) });
  const selections = await twoContracts(env);
  const storage = env.bb.storage.database();
  createTimeStore({
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  }).insert({
    id: "ambiguous", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "pl", contractId: "bc", taskId: "ambiguous", jira: null },
    startedAt: "2026-10-13T08:00:00Z", seconds: 600, comment: "",
  });
  for (const client of ["alpha", "beta"]) {
    await assert.rejects(env.call("billing.preview", selections[client]!), { code: "conflict", message: "Календарь месяца не готов к закрытию." });
  }
});

test("имя инстанса: новые значения в формате идентификатора, сохранённые читаются", async t => {
  const env = await world(t);
  fakeJira(t, {});
  await assert.rejects(env.call("jira.connection.save", { connection: { ...alphaConnection, id: "itq-space", instance: "ITQ Jira" },
    apiToken: "alpha-key-0001" }), { code: "invalid" });
  await assert.rejects(env.call("registry.add", { kind: "project", id: "spaced", clientId: "alpha", name: "С пробелом",
    jiraInstance: "ITQ Jira", jiraProjectKey: "ITQ" }), { message: "Имя инстанса Jira: латинские буквы, цифры и знаки _ . : -, без пробелов, до 128 символов." });
  const storage = env.bb.storage.database();
  const stored = { kind: "project", id: "spaced", clientId: "alpha", name: "С пробелом", jiraInstance: "ITQ Jira", jiraProjectKey: "ITQ" };
  storage.prepare("INSERT INTO ledger_registry_records (kind, id, body) VALUES ('project', 'spaced', ?)").run(JSON.stringify(stored));
  const renamed = await env.call("registry.update", { record: { ...stored, name: "Переименован" }, expected: stored });
  assert.deepEqual(renamed, { ...stored, name: "Переименован" });
});

test("неподходящее имя инстанса, подложенное в базу, не роняет календарь и расчёт другого клиента", async t => {
  const env = await world(t);
  const requests = fakeJira(t, { [ALPHA]: alphaSite({ worklogs: [] }), [BETA]: betaSite({ worklogs: [] }) });
  const selections = await twoContracts(env);
  const storage = env.bb.storage.database();
  const long = "x".repeat(300);
  storage.prepare("UPDATE ledger_registry_records SET body=? WHERE kind='jiraConnection' AND id='alpha-jira'")
    .run(JSON.stringify({ ...alphaConnection, instance: long }));
  storage.prepare("UPDATE ledger_registry_records SET body=? WHERE kind='project' AND id='pa'")
    .run(JSON.stringify({ kind: "project", id: "pa", clientId: "alpha", name: "Альфа", jiraInstance: long, jiraProjectKey: "AAA" }));

  const calendar = await env.calendar();
  assert.equal(calendar.jiraComplete, false);
  assert.equal(requests.some(request => request.origin === ALPHA), false);
  await closes(env, selections.beta!, "9000");
  await assert.rejects(env.call("billing.preview", selections.alpha!), { code: "conflict",
    message: `Jira клиента «Клиент Альфа» (подключение ${long}) не работает: недопустимое имя инстанса. `
      + "Расчёт и закрытие месяца невозможны, пока подключение не заработает или не будет отключено." });
  const screen = await env.call("workspace.time", {}) as { jiraNotices: { clientId: string; reason: string }[] };
  assert.deepEqual(screen.jiraNotices.map(notice => [notice.clientId, notice.reason]), [["alpha", "недопустимое имя инстанса"]]);
});

test("общий /myself не зависит от отмены одного из ожидающих", async t => {
  const requests = fakeJira(t, { [ALPHA]: alphaSite({ delayMs: 100 }) });
  const gateway = createJiraGateway({
    registry: { connections: () => [{ ...alphaConnection, kind: "jiraConnection" as const }],
      projects: () => [{ clientId: "alpha", jiraInstance: "alpha-jira", jiraProjectKey: "AAA" }], clientName: id => id },
    keys: { get: async () => "alpha-key-0001", put: async () => {}, remove: async () => {} },
    file: [], timeZone: "UTC", warn: () => {},
  });
  const window = { from: "2026-10-01", through: "2026-10-31" };
  const first = new AbortController();
  const cancelled = gateway.time.listPartial!(window, first.signal);
  const second = gateway.time.listPartial!(window);
  setTimeout(() => first.abort(), 20);
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.deepEqual((await second).worklogs.map(row => row.remoteId), ["101"]);
  assert.equal(requests.filter(request => request.path === "/rest/api/3/myself").length, 1);
});

test("подсказки экрана времени берут задачи из последнего прочитанного календаря без запросов", async t => {
  const env = await world(t);
  const requests = fakeJira(t, { [ALPHA]: alphaSite(), [BETA]: betaSite({ worklogs: [] }) });
  await twoContracts(env);
  await env.call("registry.add", { kind: "rate", id: "ac-pa", contractId: "ac", projectId: "pa", minor: "6000", currency: "EUR",
    unit: "hour", source: "Синтетическая ставка", startsOn: "2026-10-01", endsBefore: null });
  const tasks = async () => ((await env.call("workspace.time", { on: "2026-10-12" })) as { targets: { target: { taskId: string } }[] })
    .targets.map(row => row.target.taskId).sort();
  assert.deepEqual(await tasks(), ["local-alpha", "local-beta"]);
  assert.equal(requests.length, 0);
  await env.calendar();
  const count = requests.length;
  assert.deepEqual(await tasks(), ["AAA-1", "local-alpha", "local-beta"]);
  assert.equal(requests.length, count);
});

test("закрытие месяца видит неопрошенное подключение как «не проверено», экран времени — нет", async t => {
  const env = await world(t);
  fakeJira(t, {});
  await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
  assert.deepEqual(await env.call("jira.notices", { clientId: "alpha" }), { notices: [
    { clientId: "alpha", clientName: "Клиент Альфа", instance: "alpha-jira", kind: "unchecked", reason: "не проверено" },
  ] });
  const screen = await env.call("workspace.time", {}) as { jiraNotices: { instance: string }[] };
  assert.deepEqual(screen.jiraNotices.map(notice => notice.instance), ["beta-jira"]);
});

for (const [label, prepare] of [
  ["пустой кэш", async () => {}],
  ["кэш того же окна", async (env: Awaited<ReturnType<typeof world>>) => { await env.calendar(); }],
  ["кэш другого окна", async (env: Awaited<ReturnType<typeof world>>) => {
    await env.call("time.calendar", { view: "month", anchor: "2026-09-15" });
  }],
  ["недавний отказ", async (env: Awaited<ReturnType<typeof world>>, sites: Record<string, FakeSite>) => {
    sites[ALPHA]!.status = 503;
    await env.calendar();
  }],
] as const) {
  test(`загрузка экрана времени не ходит в Jira: ${label}`, async t => {
    const env = await world(t);
    const sites: Record<string, FakeSite> = { [ALPHA]: alphaSite(), [BETA]: betaSite() };
    const requests = fakeJira(t, sites);
    await env.call("jira.connection.save", { connection: alphaConnection, apiToken: "alpha-key-0001" });
    await env.call("jira.connection.save", { connection: betaConnection, apiToken: "beta-key-0001" });
    env.importWorklog("alpha-jira", "900", "AAA-9", 1200);
    env.importWorklog("beta-jira", "901", "BBB-9", 600);
    const storage = env.bb.storage.database();
    createTimeStore({
      exec: sql => storage.exec(sql),
      prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
    }).insert({
      id: "linked", source: "manual", sourceId: null, state: "submitted", remoteId: "777",
      target: { projectId: "pa", contractId: "none", taskId: "AAA-7", jira: { instance: "alpha-jira", issueKey: "AAA-7" } },
      startedAt: "2026-10-14T08:00:00Z", seconds: 900, comment: "",
    });
    await prepare(env, sites);
    const vaultCalls = () => env.harness.sdk.callsTo("plugins.callRpc")
      .filter(([input]) => (input as { pluginId: string }).pluginId === "makosh-credential-vault").length;
    const before = requests.length;
    const vaultBefore = vaultCalls();
    const started = Date.now();
    await env.call("workspace.time", { on: "2026-10-12" });
    await env.call("jira.notices", {});
    assert.ok(Date.now() - started < 2000);
    assert.equal(requests.length - before, 0);
    assert.equal(vaultCalls() - vaultBefore, 0);
  });
}
