import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorkScreenOperations, loadRegistry, taskChoices } from "../../src/adapters/bb/work-screen/rpc.ts";
import { setup } from "../server/fixture.ts";

test("loads later pages and reads signed files through the authorized Ledger routes", async t => {
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const request = (method: string, input: object) => rpc(method, { ...input, token });
  const calls: string[] = [];
  const controller = new AbortController();
  const operations = createWorkScreenOperations(async (method, input) => {
    calls.push(method);
    return request(method, input);
  }, { registry: true, registryEdit: true, signedFiles: true, time: true, timeEdit: true },
  () => controller.signal);
  await operations.registry.add({ kind: "business", id: "business", name: "Company" });
  for (let i = 0; i <= 100; i++) {
    await operations.registry.add({ kind: "client", id: `client-${i}`, businessId: "business", name: `Client ${i}` });
  }
  await operations.registry.add({ kind: "contract", id: "contract", clientId: "client-100", reference: "T-01" });
  await operations.registry.add({
    kind: "contractVersion", id: "version", contractId: "contract", version: 1, startsOn: "2026-01-01", source: "Contract",
  });
  await operations.registry.add({
    kind: "signedFile", id: "signed", versionId: "version", name: "signed.txt",
    contentType: "text/plain", signedOn: "2026-01-01", contentBase64: "YWJj",
  });

  await request("registry.add", { kind: "client", id: "settled-client", businessId: "business", name: "Settled" });
  await request("registry.add", { kind: "contract", id: "settled-contract", clientId: "settled-client", reference: "S-1",
    conversion: { kind: "none" } });
  await operations.registry.setSettlement!({ clientId: "settled-client", contractId: "settled-contract",
    contour: "autonomo", currency: "EUR", accountId: "settled-bank" });

  const list = await loadRegistry(operations, true, controller.signal);
  assert.deepEqual(list.filter(item => item.kind === "settlement"), [{ kind: "settlement", id: "settled-contract",
    clientId: "settled-client", contractId: "settled-contract", contour: "autonomo", currency: "EUR", accountId: "settled-bank" }]);
  assert.equal(list.filter(item => item.kind === "client").length, 102);
  assert.equal(list.find(item => item.kind === "signedFile")?.id, "signed");
  assert.deepEqual(await operations.registry.file({ id: "signed" }), { contentBase64: "YWJj" });

  const limited = createWorkScreenOperations(async (method, input) => {
    calls.push(method);
    return request(method, input);
  }, { registry: true, registryEdit: false, signedFiles: false, time: true, timeEdit: false },
  () => controller.signal);
  assert.equal((await loadRegistry(limited, false, controller.signal)).some(item => item.kind === "signedFile"), false);
  const before = calls.length;
  await assert.rejects(limited.registry.file({ id: "signed" }), { code: "forbidden" });
  await assert.rejects(limited.time.timerStop({ id: "timer" }), { code: "forbidden" });
  assert.equal(calls.length, before);
  const calendar = await limited.time.calendar({ view: "today", anchor: "2026-01-01" });
  assert.equal(calendar.from, "2026-01-01");
  assert.deepEqual(calendar.entries, []);
});

test("preserves complete Jira identity for the same issue key in different projects", () => {
  assert.deepEqual(taskChoices([
    { target: { taskId: "WORK-1", projectId: "first", contractId: "a", jira: { instance: "jira-a", issueKey: "WORK-1" } } },
    { target: { taskId: "WORK-1", projectId: "second", contractId: "b", jira: { instance: "jira-b", issueKey: "WORK-1" } },
      label: "Second issue" },
  ]), [
    { id: "WORK-1", projectId: "first", label: "WORK-1", jira: { instance: "jira-a", issueKey: "WORK-1" } },
    { id: "WORK-1", projectId: "second", label: "Second issue", jira: { instance: "jira-b", issueKey: "WORK-1" } },
  ]);
});

test("одна локальная задача предлагает оба договора", () => {
  const task = { projectId: "p", taskId: "local", jira: null };
  assert.deepEqual(taskChoices([{ target: { ...task, contractId: "a" } }, { target: { ...task, contractId: "b" } }]),
    [{ projectId: "p", id: "local", label: "local", jira: null, contractIds: ["a", "b"] }]);
});

test("settlement reads stay available without edit rights and writes never reach the transport", async t => {
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  await rpc("registry.add", { token, kind: "business", id: "business", name: "Company" });
  await rpc("registry.add", { token, kind: "client", id: "client", businessId: "business", name: "Client" });
  await rpc("registry.add", { token, kind: "contract", id: "contract", clientId: "client", reference: "T-01" });
  const saved = { clientId: "client", contractId: "contract", contour: "employment", currency: "EUR", accountId: "account" } as const;
  await rpc("registry.setSettlement", { ...saved, token });

  const calls: string[] = [];
  const session = new AbortController();
  const { registry } = createWorkScreenOperations((method, input) => {
    calls.push(method);
    return rpc(method, { ...input, token });
  }, { registry: true, registryEdit: false, signedFiles: false, time: false, timeEdit: false }, () => session.signal);
  const { settlementForContract, setSettlement } = registry;
  assert.ok(settlementForContract && setSettlement);
  const read = () => settlementForContract({ clientId: "client", contractId: "contract" });
  assert.deepEqual(await read(), saved);
  await assert.rejects(setSettlement({ ...saved, accountId: "different" }), { code: "forbidden" });
  session.abort();
  await assert.rejects(read(), { name: "AbortError" });
  assert.deepEqual(calls, ["registry.settlementForContract"]);
});

test("rejects an outstanding response when its session ends", async () => {
  const session = new AbortController();
  let resolve!: (value: unknown) => void;
  const response = new Promise(resolveResponse => { resolve = resolveResponse; });
  const operations = createWorkScreenOperations(() => response,
    { registry: true, registryEdit: true, signedFiles: true, time: true, timeEdit: true }, () => session.signal);
  const download = operations.registry.file({ id: "signed" });
  session.abort();
  resolve({ contentBase64: "YWJj" });
  await assert.rejects(download, { name: "AbortError" });
});

test("updates a complete registry record through RPC and reloads the business profile", async t => {
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const controller = new AbortController();
  const methods: string[] = [];
  let changes = 0;
  const operations = createWorkScreenOperations((method, input) => {
    methods.push(method);
    return rpc(method, { ...input, token });
  }, { registry: true, registryEdit: true, signedFiles: false, time: false, timeEdit: false },
  () => controller.signal, () => { changes++; });
  await operations.registry.add({ kind: "business", id: "business", name: "Company", timeZone: "Europe/Madrid" });
  assert.ok(operations.registry.update);
  await operations.registry.update({ kind: "business", id: "business", name: "Renamed", timeZone: "Europe/Madrid" },
    { kind: "business", id: "business", name: "Company", timeZone: "Europe/Madrid" });
  assert.deepEqual(methods, ["registry.add", "registry.update"]);
  assert.equal(changes, 2);
  assert.deepEqual((await loadRegistry(operations, false, controller.signal)).find(item => item.kind === "business"),
    { kind: "business", id: "business", name: "Renamed", timeZone: "Europe/Madrid" });
});
