// Review 7 of the K1 audit, 5: an invoice of an operation in a filed quarter must be issued (RD 1619/2012) but Ledger does
// not issue it into a filed period — the refusal says so and what to do: issue it in MacTower and bring it in with
// «Перенос MacTower»; it then goes to the rectificativa of that period. The path end to end: refused → issued in MacTower →
// the real import → the rectificativa's obligation → «подана». Synthetic data.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

const refusal = "IV квартал 2026 подан (303): дата операции 30.11.2026 в поданном периоде. Счёт за неё выставить нужно (RD 1619/2012), но Ledger "
  + "не выпускает его в поданный период: выставьте его в MacTower и внесите через «Перенос MacTower» — он пойдёт в autoliquidación rectificativa "
  + "за IV квартал 2026 (обязательство в бюджете; «Налоги Испании» → «Исправление поданных деклараций», запись «подана»).";

test("проверка 7, 5: счёт за операцию 30.11.2026 после записанной подачи 303 IV — отказ с путём; выставлен в MacTower, перенесён — rectificativa, запись «подана»", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-25T10:00:00Z") });
  const directory = mkdtempSync(join(tmpdir(), "ledger-external-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const { rpc, unlock } = await setup(t, directory);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "client", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxId: "B00000000", taxKind: "es_business", address: "Calle Ficticia 2, 46002 València" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, importedArchive: "test-archive" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "bank" });
  const series = { contractId: "deal", code: "DEAL", lastBefore: { year: 2027, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  const filing = { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-20" };
  await call("spainTax.recordFiling", { ...filing, choices: {}, confirmation: (await call("spainTax.previewFiling", filing)).token });
  // Ledger refuses, saying what to do.
  await assert.rejects(call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", issuedOn: "2027-01-25", period: null,
    operationOn: "2026-11-30", currency: "EUR", note: "", lines: [{ description: "Consultoría", minor: "25000", vat: "domestic" }] } })
    .then(draft => call("invoices.previewIssue", { id: draft.id.slice("manual:".length) })), { message: refusal });
  // Issued in MacTower (№ 7 of 11.2026, 250,00 €), brought in with «Перенос MacTower».
  const source = join(directory, "plugins", "makosh-ledger", "mactower-import");
  mkdirSync(source, { recursive: true });
  const invoices = new DatabaseSync(join(source, "invoices.sqlite"));
  invoices.exec("CREATE TABLE invoices(year INTEGER, number INTEGER, record BLOB, PRIMARY KEY(year, number))");
  invoices.prepare("INSERT INTO invoices VALUES (2026, 7, ?)").run(Buffer.from(JSON.stringify({ connectionID: "test-connection", createdAt: 1_801_440_000,
    draft: { number: "7", date: 1_801_440_000, month: "2026-11", currency: "EUR", amount: "250,00" }, seller: {}, payer: {},
    pdf: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64") })));
  invoices.close();
  const work = new DatabaseSync(join(source, "work.sqlite"));
  work.exec(`CREATE TABLE worklogs(connection_id TEXT, remote_id TEXT, issue_id TEXT, issue_key TEXT, space_id TEXT, work_day TEXT, seconds INTEGER,
      updated_at REAL, deleted INTEGER, PRIMARY KEY(connection_id, remote_id));
    CREATE TABLE worklog_tombstones(connection_id TEXT, remote_id TEXT, deleted_at REAL, PRIMARY KEY(connection_id, remote_id));
    CREATE TABLE worklog_starts(connection_id TEXT, remote_id TEXT, started_at REAL, PRIMARY KEY(connection_id, remote_id));`);
  work.close();
  writeFileSync(join(source, "mapping.json"), JSON.stringify({ archive: "test-archive", connections: { "test-connection": "test-jira" } }));
  await call("import.apply", { confirmation: (await call("import.preview")).token });
  // The rectificativa of IV: its obligation, then «подана».
  const rect = async () => (await call("budget.month", { month: "2027-01" })).ES.mandatory.rows.filter((row: any) => row.key.startsWith("303r:"))
    .map((row: any) => [row.key, row.minor, row.title.includes("подана")]);
  assert.deepEqual(await rect(), [["303r:2026:4:1", "5250", false]]);
  const preview = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 });
  assert.deepEqual(preview.documents.map((row: any) => [row.key, row.baseMinor, row.vatMinor]), [["sale:test-archive:2026:7", "25000", "5250"]]);
  await call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor: "5250", confirmation: preview.token });
  assert.deepEqual(await rect(), [["303r:2026:4:1", "5250", true]]);
});
