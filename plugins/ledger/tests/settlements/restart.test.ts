import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../../server.ts";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { registerLedgerAccess } from "../../src/adapters/bb/access/index.ts";
import { createOwnerRpc } from "../../src/adapters/bb/composition/owner-rpc.ts";
import { openSettlements } from "../../src/adapters/bb/composition/settlements.ts";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { accountingContext } from "../../src/adapters/bb/reconciliation/accounting.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import { registerRegistryRoutes } from "../../src/adapters/bb/registry/routes.ts";
import { settlementSchemas } from "../../src/core/settlements/contract.ts";
import { settlementStand } from "./fixture.ts";
import { setup } from "../server/fixture.ts";
import { legacyArchive, seedLegacy } from "./legacy-seed.ts";

test("перезапуск на файле базы: сбой после записи, но до проведения — следующий старт дописывает, повторный — ничего", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const { call, bb, harness, account } = stand;
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const db = bb.storage.database();
  assert.equal(existsSync(db.name), true);
  // Committed documents whose posting failed: the register refuses every insert meanwhile.
  db.exec("CREATE TRIGGER broken_posting BEFORE INSERT ON ledger_settlement_moves BEGIN SELECT RAISE(ABORT, 'synthetic posting failure'); END");
  seedLegacy(db as unknown as ImportDatabase, "deal", account, "mactower");
  const warnings: string[] = [];
  const first = await harness.lifecycle.reload(async next => {
    next.log.warn = (message: string) => { warnings.push(message); };
    await plugin(next);
  });
  assert.ok(warnings.some(message => message.includes("synthetic posting failure")));
  const reopened = first.bb.storage.database();
  assert.equal((reopened.prepare("SELECT count(*) AS n FROM ledger_settlement_moves").get() as Record<string, number>).n, 0);
  reopened.exec("DROP TRIGGER broken_posting");
  // The plugin starts again on the same file: every document is posted once.
  const second = await first.harness.lifecycle.reload(next => plugin(next));
  const file = second.bb.storage.database();
  assert.equal((file.prepare("SELECT count(*) AS n FROM ledger_settlement_moves").get() as Record<string, number>).n, 13);
  const third = await second.harness.lifecycle.reload(next => plugin(next));
  const again = third.bb.storage.database();
  assert.equal((again.prepare("SELECT count(*) AS n, count(DISTINCT id) AS ids FROM ledger_settlement_moves").get() as Record<string, number>).n, 13);
  assert.equal((again.prepare("SELECT count(DISTINCT id) AS ids FROM ledger_settlement_moves").get() as Record<string, number>).ids, 13);
});

test("конфликт номеров: перенесённый № 6 (400,00) и выпущенный № 6 (1 200,00) одного года — до решения долг прежний и страж не сверен; три решения владельца", async t => {
  const { call, bb, account, issue, startSeries } = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const db = bb.storage.database() as unknown as ImportDatabase;
  seedLegacy(db, "deal", account, "mactower");
  assert.equal(postSettlements(db, "2026-12-05T10:00:00.000Z"), 13);
  await startSeries();
  await issue("2026-12-01", [{ description: "Работа", minor: "100" }]);
  // The export brings № 6 after the issue (K1c: no write goes through while a conflict of the client waits).
  db.exec(`INSERT INTO imported_invoices VALUES ('${legacyArchive}', 2026, 6, '2026-04', 'EUR', '40000', X'7B7D', 'x', X'25', 'y')`);
  const imported = `imported:${legacyArchive}:2026:6`;
  const balance = async () => (await call("settlements.balances")).map((row: any) => row.minor);
  // Until the owner decides: the debt as before the second invoice (5 100,00 + № 950 1,00), the guard names the conflict.
  assert.deepEqual(await balance(), ["510100"]);
  const waiting = await call("settlements.check");
  assert.deepEqual([waiting.ok, waiting.duplicates, waiting.conflicts], [false, [], [{ contractId: "deal", year: 2026, number: "6", choice: null,
    ledger: { id: "ledger:deal:2026-08:1", currency: "EUR", totalMinor: "120000" }, imported: { id: imported, currency: "EUR", totalMinor: "40000" } }]]);
  const decide = async (choice: string) => {
    const preview = await call("settlements.previewNumber", { contractId: "deal", year: 2026, number: "6", choice });
    await call("settlements.decideNumber", { requestId: randomUUID(), contractId: "deal", year: 2026, number: "6", choice, confirmation: preview.token });
    const check = await call("settlements.check");
    return [check.ok, check.conflicts[0].choice, preview.on, await balance()];
  };
  assert.deepEqual(await decide("ledger"), [true, "ledger", "2026-12-05", ["510100"]]);
  // 5 100,00 − № 6 Ledger 1 200,00 + № 6 MacTower 400,00 + 1,00.
  assert.deepEqual(await decide("imported"), [true, "imported", "2026-12-05", ["430100"]]);
  assert.deepEqual(await decide("both"), [true, "both", "2026-12-05", ["550100"]]);
  // The word stays: posting again changes nothing, the same word again posts nothing.
  assert.equal(postSettlements(db, "2026-12-05T12:00:00.000Z"), 0);
  assert.equal((await call("settlements.previewNumber", { contractId: "deal", year: 2026, number: "6", choice: "both" })).moves, 0);
  await assert.rejects(call("settlements.previewNumber", { contractId: "deal", year: 2026, number: "950", choice: "both" }), { code: "not_found" });
});

test("решение по номеру ждёт, пока по тому же клиенту не исправлено другое расхождение: сначала исправление, потом решение — без отрицательных остатков", async t => {
  const { call, bb, account, issue, startSeries } = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const db = bb.storage.database() as unknown as ImportDatabase;
  seedLegacy(db, "deal", account, "mactower");
  assert.equal(postSettlements(db, "2026-12-05T10:00:00.000Z"), 13);
  await startSeries();
  await issue("2026-12-01", [{ description: "Работа", minor: "100" }]);
  // The export brings № 6 after the issue (K1c: no write goes through while a conflict of the client waits).
  db.exec(`INSERT INTO imported_invoices VALUES ('${legacyArchive}', 2026, 6, '2026-04', 'EUR', '40000', X'7B7D', 'x', X'25', 'y')`);
  // A damaged copy brought № 5 back with a wrong sum: a discrepancy of the same client waits for the owner.
  db.exec(`UPDATE ledger_settlement_moves SET minor='100000' WHERE id='["invoice","ledger:deal:2026-07:1"]'`);
  const word = { contractId: "deal", year: 2026, number: "6", choice: "both" };
  await assert.rejects(call("settlements.previewNumber", word), { code: "conflict",
    message: "По этому клиенту ждёт исправления расхождение: сначала проведите исправление («Счета» → «Документы и взаиморасчёты»)." });
  const preview = await call("settlements.previewRepair", { on: "2026-12-05" });
  await call("settlements.repair", { requestId: randomUUID(), on: "2026-12-05", confirmation: preview.token });
  const decision = await call("settlements.previewNumber", word);
  await call("settlements.decideNumber", { requestId: randomUUID(), ...word, confirmation: decision.token });
  const check = await call("settlements.check");
  assert.deepEqual([check.ok, check.negative], [true, []]);
  // 5 100,00 + 1,00 + the carried-over № 6 400,00 (both stand).
  assert.deepEqual((await call("settlements.balances")).map((row: any) => row.minor), ["550100"]);
});

test("копия с повреждённым регистром: битое движение не восстанавливается; неверная сумма — страж показывает, исправление по подтверждению", async t => {
  const source = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "300.00" }]);
  const invoice = await source.issue("2026-12-04", [{ description: "Работы", minor: "100000" }]);
  await source.pay("r1", [{ invoiceId: invoice.id, minor: "30000" }]);
  const snapshot = decode(capture(source.bb.storage.database() as unknown as ImportDatabase, "2026-12-21T12:00:00.000Z", 10_000_000));
  const moves = snapshot.tables.ledger_settlement_moves;
  const wrong = structuredClone(snapshot);
  wrong.tables.ledger_settlement_moves = moves.map(row => row[5] === "invoice" ? row.map((cell, index) => index === 8 ? "90000" : cell) : row);
  const broken = structuredClone(snapshot);
  broken.tables.ledger_settlement_moves = moves.map(row => row.map((cell, index) => index === 5 ? "bogus" : cell));

  const empty = await setup(t);
  const token = await empty.unlock();
  const target = { call: (method: string, input: object = {}) => empty.rpc(method, { token, ...input }) as Promise<any> };
  const db = empty.bb.storage.database() as unknown as ImportDatabase;
  await assert.rejects(restore(db, broken), /целостность/u);
  await restore(db, wrong);
  const check = await target.call("settlements.check");
  assert.deepEqual([check.ok, check.changed], [false, [`["invoice","${invoice.id}"]`]]);
  // A correction is dated today (the stand's clock: 21.12.2026); a later day is refused.
  await assert.rejects(target.call("settlements.previewRepair", { on: "2026-12-22" }), { code: "invalid" });
  const preview = await target.call("settlements.previewRepair", { on: "2026-12-21" });
  assert.deepEqual(preview.steps.map((step: any) => [step.action, step.before.minor, step.after.minor]), [["replace", "90000", "100000"]]);
  await target.call("settlements.repair", { requestId: randomUUID(), on: "2026-12-21", confirmation: preview.token });
  assert.equal((await target.call("settlements.check")).ok, true);
  assert.equal((await target.call("invoices.get", { id: invoice.id })).restMinor, "70000");
});

const methods = Object.keys(settlementSchemas);
const reads = ["invoices.list", "invoices.get", "invoices.previewIssue", "invoices.previewVoid", "invoices.file", "settlements.balances",
  "settlements.moves", "settlements.openInvoices", "settlements.proposeAllocation", "settlements.previewPayment", "settlements.previewUnlink",
  "settlements.previewOffset", "settlements.check", "settlements.previewRepair", "settlements.previewBankUnlink", "settlements.previewNumber", "settlements.status", "invoices.series", "invoices.previewSeries", "invoices.documents",
  "invoices.previewDocument", "invoices.previewRectify"];

test("право archive: сеанс без него получает отказ на каждом методе invoices.* и settlements.*", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const storage = bb.storage.database();
  const db: ImportDatabase = { exec: sql => storage.exec(sql), prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const credential = "A".repeat(43);
  const access = registerLedgerAccess(bb, { sha256: sha256(credential), scopes: ["time", "registry"] });
  const owner = createOwnerRpc(bb, access);
  const { registry } = registerRegistryRoutes(owner.scoped("registry"), () => ({ id: "owner", role: "owner" }));
  createReconciliation(db);
  const actor = { id: "owner", role: "owner" as const };
  openSettlements(owner.scoped("archive"), { db, accounting: accountingContext(db, registry, actor), resolveActor: () => actor, warn: () => {} });
  const response = await harness.behavior.fetchHttp("POST", "/owner/unlock", { headers: { authorization: `Bearer ${credential}`,
    "content-type": "application/json" }, body: "{}" });
  const { token } = await response.json() as { token: string };
  assert.deepEqual(methods.length, 41);
  for (const method of methods) {
    await assert.rejects(harness.behavior.callRpc(method, { token }), { code: "forbidden" }, method);
  }
});

test("чтения не пишут: все методы чтения invoices.* и settlements.* не меняют базу", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-08", amount: "10.00" }, { id: "r2", date: "2026-12-09", amount: "5.00" }]);
  const { call, issue, pay, account, bb } = stand;
  const invoice = await issue("2026-12-04", [{ description: "Работы", minor: "1000" }]);
  const id = invoice.id.slice("manual:".length);
  await call("invoices.attachFile", { id, name: "71.pdf", contentBase64: Buffer.from("%PDF-1.4\n").toString("base64") });
  const { payment } = await pay("r1", [{ invoiceId: invoice.id, minor: "800" }]);
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", 
    issuedOn: "2026-12-05", period: null, currency: "EUR", note: "", lines: [{ description: "Черновик", minor: "100", vat: "client" }] } });
  const db = bb.storage.database();
  const changes = () => (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
  const before = changes();
  const inputs: Record<string, object> = {
    "invoices.list": {}, "invoices.get": { id: invoice.id }, "invoices.previewIssue": { id: draft.id.slice(7) },
    "invoices.previewVoid": { id, on: "2026-12-10", reason: "Проба" }, "invoices.file": { id, revision: 1 },
    "settlements.balances": {}, "settlements.moves": { clientId: "client" }, "settlements.openInvoices": { clientId: "client", contractId: "deal" },
    "settlements.proposeAllocation": { operation: { account, id: "r2" }, clientId: "client", contractId: "deal", feeMinor: "0" },
    "settlements.previewPayment": { operation: { account, id: "r2" }, clientId: "client", contractId: "deal", feeMinor: "0", allocations: [] },
    "settlements.previewUnlink": { paymentId: payment.id, on: "2026-12-10", reason: "Проба" },
    "settlements.previewOffset": { clientId: "client", contractId: "deal", invoiceId: invoice.id, minor: "1", on: "2026-12-10" },
    "settlements.check": {}, "settlements.previewRepair": { on: "2026-12-10" },
    "settlements.previewBankUnlink": { account, operationId: "r1", on: "2026-12-10", reason: "Проба" },
    "settlements.previewNumber": { contractId: "deal", year: 2026, number: "71", choice: "both" }, "settlements.status": {},
    "invoices.series": { contractId: "deal" }, "invoices.previewSeries": { contractId: "deal", code: "DEAL2" },
    "invoices.documents": { invoiceId: invoice.id }, "invoices.previewDocument": { invoiceId: invoice.id, kind: "act", on: "2026-12-10" },
    "invoices.previewRectify": { id, on: "2026-12-21", reason: "Проба", lines: [{ index: 0, minor: "-100" }] },
  };
  assert.deepEqual(Object.keys(inputs).sort(), [...reads].sort());
  for (const method of reads) await call(method, inputs[method]).catch(() => undefined);
  assert.equal(changes(), before);
});
