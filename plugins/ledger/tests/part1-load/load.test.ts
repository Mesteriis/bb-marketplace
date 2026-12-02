import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../../server.ts";

const loader = fileURLToPath(new URL("../../tools/part1-load/run.ts", import.meta.url));
const execute = promisify(execFile);
const writes = /^(registry\.(add|update|setSettlement)|expense_create|expense_save|expense_original_upload|documents\.add)$/;
const pdf = "%PDF-1.4\n% synthetic\n";
const pdfHash = "3cf7d2f974726b8cf563019d202e41ac808b2db80e654dadc7d62722b04e6665";

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ledger-part1-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const documents = join(root, "docs");
  await mkdir(documents);
  await writeFile(join(documents, "sample.pdf"), pdf);
  const inputPath = join(root, "input.json");
  const input = {
    business: { id: "business", iban: "SYNTHETIC-IBAN-1234", taxId: "SYNTHETIC-TAX-5678" },
    client: { name: "Synthetic client", legalName: "Synthetic client Ltd" },
    projects: [
      { id: "edgr", name: "Проект A", jiraInstance: "itq", jiraProjectKey: "EDGR" },
      { id: "bus", name: "Проект B", jiraInstance: "itq", jiraProjectKey: "BUS" },
    ],
    contract: { reference: "T-1", importedArchive: "mactower",
      conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Тест" } },
    contractVersion: { id: "version-1", version: 1, startsOn: "2026-09-01", source: "Тест" },
    rates: [
      { id: "rate-edgr", projectId: "edgr", minor: "320000", currency: "RUB",
        source: "Тест", startsOn: "2026-09-01", endsBefore: null },
      { id: "rate-bus", projectId: "bus", minor: "290000", currency: "RUB",
        source: "Тест", startsOn: "2026-09-01", endsBefore: null },
    ],
    settlement: { currency: "EUR", accountId: "synthetic-bank" },
    expenses: ["25410", "8470"].map((minor, index) => ({
      id: `expense-${index}`, supplier: "Учебный поставщик", category: "accountant", date: "2026-09-03",
      minor, currency: "EUR", basis: "Учебный счёт",
      vat: { baseMinor: index ? "7000" : "21000", rate: "21", vatMinor: index ? "1470" : "4410" },
      original: { path: "sample.pdf", kind: "invoice" },
    })),
    documents: ["reminder", "reminder", "letter"].map((type, index) => ({
      id: `doc-${index}`, title: `Учебный документ ${index}`, type, date: "2026-09-03", path: "sample.pdf",
    })),
  };
  const saveInput = () => writeFile(inputPath, JSON.stringify(input));
  await saveInput();

  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger", dataDir: root });
  t.after(() => harness.lifecycle.dispose());
  const previous = process.env.LEDGER_TRUST_LOCAL_BB;
  process.env.LEDGER_TRUST_LOCAL_BB = "1";
  try {
    await plugin({
      ...bb, http: { ...bb.http, route(method, path, handler, options) {
        bb.http.route(method, path, context => {
          Object.assign(context, { get: (key: string) => key === "bbTrustedRemoteAddress" ? "127.0.0.1" : undefined });
          return handler(context);
        }, options);
      } },
    });
  } finally {
    if (previous === undefined) delete process.env.LEDGER_TRUST_LOCAL_BB;
    else process.env.LEDGER_TRUST_LOCAL_BB = previous;
  }

  const calls: string[] = [];
  let failMethod = "";
  let issuedToken = "";
  const conflicts: string[] = [];
  let beforeWrite: ((method: string) => Promise<void>) | undefined;
  const server = createServer(async (req, res) => {
    try {
      const prefix = "/api/v1/plugins/makosh-ledger/";
      assert.equal(req.method, "POST");
      assert.ok(req.url && req.url.startsWith(prefix));
      const endpoint = req.url.slice(prefix.length);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      calls.push(endpoint.replace(/^rpc\//, ""));
      res.setHeader("content-type", "application/json");
      if (endpoint.startsWith("http/")) {
        const response = await harness.behavior.fetchHttp("POST", origin + endpoint.slice(4), {
          headers: new Headers(Object.entries(req.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
          body,
        });
        res.statusCode = response.status;
        const value = await response.text();
        if (endpoint.endsWith("/enter") && response.ok) issuedToken = JSON.parse(value).token;
        res.end(value);
      } else {
        const method = endpoint.slice(4);
        if (method === failMethod) throw new Error("Синтетический сбой");
        if (writes.test(method)) await beforeWrite?.(method);
        const result = await harness.behavior.callRpc(method, JSON.parse(body));
        res.end(JSON.stringify({ ok: true, result }));
      }
    } catch (error) {
      const conflict = error instanceof Error && "code" in error && error.code === "conflict";
      if (conflict) conflicts.push(error.message);
      res.statusCode = conflict ? 409 : 400;
      res.end(JSON.stringify({ ok: false, error: { message: "SYNTHETIC-IBAN-1234" } }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const grant = async () => {
    const response = await harness.behavior.fetchHttp("POST", origin + "/owner/enter", { headers: { origin }, body: "{}" });
    assert.equal(response.status, 200);
    return (await response.json() as { token: string }).token;
  };
  const seedToken = await grant();
  const rpc = (method: string, value: object = {}) => harness.behavior.callRpc(method, { ...value, token: seedToken });
  await rpc("registry.add", { kind: "business", id: "business", name: "Синтетический ИП", bankName: "Учебный банк" });
  await rpc("registry.add", { kind: "client", id: "existing-client", name: "Synthetic client", businessId: "business", country: "CA" });
  await rpc("registry.add", { kind: "contract", id: "existing-contract", reference: "T-1", clientId: "existing-client", paymentTermDays: 30 });
  const run = (apply = false, address = origin, environmentServer?: string) => {
    const env = { ...process.env };
    if (environmentServer === undefined) delete env.BB_SERVER_URL;
    else env.BB_SERVER_URL = environmentServer;
    return execute(process.execPath, ["--disable-warning=ExperimentalWarning", loader,
      "--server", address, "--input", inputPath, "--documents", documents, ...(apply ? ["--apply"] : [])],
    { env, timeout: 15_000 });
  };
  return { root, documents, input, saveInput, calls, conflicts, rpc, run,
    onWrite(callback: typeof beforeWrite) { beforeWrite = callback; },
    failOn(method: string) { failMethod = method; },
    async assertRevoked() {
      assert.ok(issuedToken);
      await assert.rejects(harness.behavior.callRpc("workspace.registry", { token: issuedToken }), { code: "forbidden" });
    },
  };
}

test("сухой прогон, наполнение и повтор на синтетическом хосте", async t => {
  const { calls, rpc, run, assertRevoked } = await setup(t);
  const { stdout } = await run();
  assert.match(stdout, /Изменить business.*taxId=…5678.*iban=…1234/u);
  assert.doesNotMatch(stdout, /SYNTHETIC-IBAN|SYNTHETIC-TAX|%PDF/u);
  assert.equal(calls.filter(method => writes.test(method)).length, 0);
  assert.equal(calls.at(-1), "http/owner/revoke");
  await assertRevoked();

  calls.length = 0;
  await run(true);
  for (const [kind, ids] of [["project", ["edgr", "bus"]], ["rate", ["rate-edgr", "rate-bus"]]] as const) {
    const page = await rpc("registry.list", { kind }) as { items: { id: string }[] };
    assert.deepEqual(page.items.map(item => item.id), ids);
  }
  const registry = await rpc("workspace.registry") as {
    clients: { id: string; country: string }[]; contracts: { id: string; paymentTermDays: number }[];
  };
  assert.deepEqual(registry.clients.map(({ id, country }) => ({ id, country })), [{ id: "existing-client", country: "CA" }]);
  assert.deepEqual(registry.contracts.map(({ id, paymentTermDays }) => ({ id, paymentTermDays })),
    [{ id: "existing-contract", paymentTermDays: 30 }]);
  const expenses = await rpc("expense_list", { projectId: "_general" }) as { id: string; vat: { vatMinor: string } }[];
  assert.deepEqual(expenses.map(({ vat }) => vat.vatMinor), ["4410", "1470"]);
  for (const { id } of expenses) {
    const originals = await rpc("expense_original_list", { projectId: "_general", expenseId: id }) as { sha256: string }[];
    assert.deepEqual(originals.map(file => file.sha256), [pdfHash]);
  }
  const archive = await rpc("documents.list") as { items: { id: string; sha256: string }[] };
  assert.deepEqual(archive.items.map(item => item.id), ["doc-0", "doc-1", "doc-2"]);
  assert.deepEqual(archive.items.map(item => item.sha256), [pdfHash, pdfHash, pdfHash]);
  await assertRevoked();

  calls.length = 0;
  assert.match((await run(true)).stdout, /Уже есть/u);
  assert.deepEqual(calls.filter(method => writes.test(method)), []);
  await assertRevoked();
});

test("адрес и пути проверяются до открытия сессии", async t => {
  const { root, documents, input, saveInput, calls, run } = await setup(t);
  await assert.rejects(run(false, "http://example.org"), { stderr: /127\.0\.0\.1/ });
  await writeFile(join(root, "outside.pdf"), pdf);
  await symlink(join(root, "outside.pdf"), join(documents, "link.pdf"));
  for (const path of ["../outside.pdf", join(root, "outside.pdf"), "link.pdf"]) {
    input.documents[0].path = path;
    await saveInput();
    await assert.rejects(run(true), { stderr: /путь/iu });
  }
  assert.deepEqual(calls, []);
});

test("сбой загрузки оригинала допускает продолжение, изменение файла и неоднозначность отклоняются", async t => {
  const { calls, rpc, run, assertRevoked, failOn, documents, input, saveInput } = await setup(t);
  failOn("expense_original_upload");
  await assert.rejects(run(true), (error: Error & { stdout?: string; stderr?: string }) => {
    assert.match(error.stderr ?? "", /expense_original_upload/);
    assert.doesNotMatch(error.stderr ?? "", /SYNTHETIC-IBAN/);
    assert.match(error.stdout ?? "", /Записано.*expense.*expense-0/u);
    assert.doesNotMatch(error.stdout ?? "", /Записано.*expense-1/u);
    return true;
  });
  assert.equal(calls.at(-1), "http/owner/revoke");
  await assertRevoked();

  failOn("");
  calls.length = 0;
  await run(true);
  assert.equal(calls.filter(method => method === "expense_create").length, 1);
  assert.equal(calls.filter(method => method === "expense_original_upload").length, 2);

  calls.length = 0;
  await writeFile(join(documents, "sample.pdf"), pdf + "% changed");
  await assert.rejects(run(true), { stderr: /SHA-256/ });
  assert.deepEqual(calls.filter(method => writes.test(method)), []);
  await assertRevoked();

  await writeFile(join(documents, "sample.pdf"), pdf);
  await writeFile(join(documents, "changed.pdf"), pdf + "% changed");
  input.documents[0].path = "changed.pdf";
  await saveInput();
  await assert.rejects(run(true), { stderr: /SHA-256 документа/u });
  assert.deepEqual(calls.filter(method => writes.test(method)), []);
  await assertRevoked();

  await rpc("registry.add", { kind: "client", id: "ambiguous", businessId: "business", name: "Synthetic client" });
  calls.length = 0;
  await assert.rejects(run(true), { stderr: /Несколько совпадений/u });
  assert.deepEqual(calls.filter(method => writes.test(method)), []);
  await assertRevoked();
});

test("правка IBAN после чтения сохраняется при конфликте устаревшего плана", async t => {
  const { input, saveInput, rpc, run, onWrite, conflicts, assertRevoked } = await setup(t);
  const business = { kind: "business", id: "business", name: "Синтетический ИП", bankName: "Учебный банк" };
  await rpc("registry.update", { ...business, iban: "SYNTHETIC-OLD-1111" });
  Reflect.deleteProperty(input.business, "iban");
  Object.assign(input.business, { address: "Учебный адрес" });
  await saveInput();
  onWrite(async () => {
    onWrite(undefined);
    await rpc("registry.update", { ...business, iban: "SYNTHETIC-NEW-2222" });
  });
  await assert.rejects(run(true), { code: 1, stderr: /registry\.update.*409/ });
  assert.deepEqual(conflicts, ["Запись изменилась. Обновите данные и повторите."]);
  const { businesses } = await rpc("workspace.registry") as { businesses: { iban: string; address?: string }[] };
  assert.deepEqual(businesses.map(({ iban, address }) => [iban, address]), [["SYNTHETIC-NEW-2222", undefined]]);
  await assertRevoked();
});

test("создание не заменяет расход, записанный после чтения", async t => {
  const { rpc, run, onWrite, calls, assertRevoked } = await setup(t);
  onWrite(async method => {
    if (method !== "expense_create" && method !== "expense_save") return;
    onWrite(undefined);
    await rpc("expense_save", {
      projectId: "_general", id: "expense-0", supplier: "Учебный поставщик", category: "accountant",
      date: "2026-09-03", minor: "12100", currency: "EUR", basis: "Другой учебный счёт",
      vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" },
    });
  });
  await assert.rejects(run(true), { code: 1, stderr: /expense_create.*409/ });
  const result = await rpc("expense_list", { projectId: "_general" }) as { minor: string; vat: { vatMinor: string } }[];
  assert.deepEqual(result.map(({ minor, vat }) => [minor, vat.vatMinor]), [["12100", "2100"]]);
  assert.equal(calls.includes("expense_original_upload"), false);
  await assertRevoked();
});

type Fixture = Awaited<ReturnType<typeof setup>>;
const conflictCases: { name: string; expected: RegExp; arrange: (fixture: Fixture) => void | Promise<void> }[] = [
  { name: "повтор пары Jira во входе", expected: /Jira/u, arrange({ input }) {
    input.projects[1].jiraProjectKey = "EDGR";
  } },
  { name: "пара Jira занята в реестре", expected: /Jira/u, async arrange({ rpc }) {
    await rpc("registry.add", { kind: "project", id: "other-project", clientId: "existing-client",
      name: "Другой проект", jiraInstance: "itq", jiraProjectKey: "EDGR" });
  } },
  { name: "архив связан с другим договором", expected: /архив.*договор/iu, async arrange({ rpc }) {
    await rpc("registry.add", { kind: "contract", id: "other-contract", clientId: "existing-client",
      reference: "T-2", importedArchive: "mactower" });
  } },
  { name: "пересекаются ставки во входе", expected: /периоды ставок.*пересекаются/iu, arrange({ input }) {
    input.rates[1].projectId = "edgr";
  } },
  { name: "пересекаются ставка из реестра и новая", expected: /периоды ставок.*пересекаются/iu, async arrange({ rpc }) {
    await rpc("registry.add", { kind: "project", id: "edgr", clientId: "existing-client", name: "Проект A" });
    await rpc("registry.add", { kind: "rate", id: "older-rate", contractId: "existing-contract", projectId: "edgr",
      unit: "hour", minor: "310000", currency: "RUB", source: "Тест", startsOn: "2026-08-01", endsBefore: "2026-10-01" });
  } },
  { name: "проект относится к другому клиенту", expected: /проект.*другому клиенту/iu, async arrange({ rpc }) {
    await rpc("registry.add", { kind: "client", id: "other-client", businessId: "business", name: "Другой клиент" });
    await rpc("registry.add", { kind: "project", id: "edgr", clientId: "other-client", name: "Проект A" });
  } },
  { name: "расчётный счёт занят", expected: /счёт.*другим договором/iu, async arrange({ rpc }) {
    await rpc("registry.add", { kind: "contract", id: "other-contract", clientId: "existing-client", reference: "T-2" });
    await rpc("registry.setSettlement", { clientId: "existing-client", contractId: "other-contract",
      contour: "autonomo", currency: "EUR", accountId: "synthetic-bank" });
  } },
  { name: "номер версии договора уже занят", expected: /следующая версия/iu, async arrange({ rpc }) {
    await rpc("registry.add", { kind: "contractVersion", id: "other-version", contractId: "existing-contract",
      version: 1, startsOn: "2026-09-01", source: "Тест" });
  } },
  { name: "сумма расхода расходится с IVA", expected: /некорректные данные \(expenses\)/iu, arrange({ input }) {
    input.expenses[0].vat.vatMinor = "4400";
  } },
];

for (const { name, expected, arrange } of conflictCases) {
  test(`предварительная проверка отклоняет конфликт — ${name}`, async t => {
    const fixture = await setup(t);
    await arrange(fixture);
    await fixture.saveInput();
    for (const apply of [false, true]) {
      await assert.rejects(fixture.run(apply), { code: 1, stdout: "", stderr: expected });
      assert.deepEqual(fixture.calls.filter(method => writes.test(method)), []);
    }
  });
}

test("BB_SERVER_URL не подменяет явный --server", async t => {
  const { run, calls } = await setup(t);
  let otherRequests = 0;
  const other = createServer((_req, res) => {
    otherRequests++;
    res.writeHead(500).end();
  });
  await new Promise<void>(resolve => other.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => other.close(error => error ? reject(error) : resolve())));
  await run(false, undefined, `http://127.0.0.1:${(other.address() as AddressInfo).port}`);
  assert.equal(otherRequests, 0);
  assert.equal(calls[0], "http/owner/enter");
  assert.ok(calls.includes("workspace.registry"));
  assert.equal(calls.at(-1), "http/owner/revoke");
});

test("план освобождает пару Jira до её назначения другому проекту", async t => {
  const { rpc, run } = await setup(t);
  await rpc("registry.add", { kind: "project", id: "bus", name: "Проект B", clientId: "existing-client",
    jiraInstance: "itq", jiraProjectKey: "EDGR" });
  await run(true);
  const { projects } = await rpc("workspace.registry") as { projects: { id: string; jiraProjectKey: string }[] };
  assert.deepEqual(projects.map(({ id, jiraProjectKey }) => [id, jiraProjectKey]), [["bus", "BUS"], ["edgr", "EDGR"]]);
});
