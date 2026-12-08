import assert from "node:assert/strict";
import { test } from "node:test";
import { openPayslips } from "../../src/adapters/bb/payroll/payslips.ts";
import { PdfTextError } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { setup } from "../server/fixture.ts";
import { octoberPayslip, payslipPdf } from "./payslip-fixture.ts";

const owner = { id: "ledger-owner", role: "owner" } as const;
const employment = { clientId: "client", contractId: "employment" };

async function profile(t: Parameters<typeof setup>[0]) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный клиент" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, ...employment, contour: "employment", currency: "RUB", accountId: "employment-account" });
  await rpc("registry.employment.upload", { token, ...employment, id: "october", type: "payslip", year: 2026, month: 10,
    name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf()).toString("base64") });
  const storage = bb.storage.database();
  const db: ImportDatabase = { exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  // The upload kept the file's figures (small slice 12); these tests start from a profile without them, as after a restore.
  db.exec("DELETE FROM ledger_payroll_payslips");
  return { db, registry: createRegistryStore(db) };
}

const rows = (db: ImportDatabase) => db.prepare("SELECT parser, result FROM ledger_payroll_payslips").all().map(row => ({ ...row }));

test("кеш листков: сбой потока не кешируется как «не распознан», следующий раз листок разбирается", async t => {
  const { db, registry } = await profile(t);
  const failing = openPayslips(db, registry, async () => { throw new PdfTextError("PDF слишком велик или сложен для разбора.", false); });
  // Small slice 12: the keeping step is `remember` (an upload's, the start's); a read keeps nothing.
  await assert.rejects(failing.remember(owner), { message: "Не разобрано листков: 1; повтор — при следующей записи реестра или старте." });
  assert.deepEqual(await failing.forContract(owner, employment), [{ month: "2026-10", document: "october", payments: null }]);
  assert.deepEqual(rows(db), []);
  const working = openPayslips(db, registry, async () => octoberPayslip);
  assert.deepEqual((await working.forContract(owner, employment))[0].payments?.length, 2);
  assert.deepEqual(rows(db), []);
  await working.remember(owner);
  assert.equal(rows(db).length, 1);
});

test("кеш листков: постоянная ошибка разбора кешируется как «не распознан»", async t => {
  const { db, registry } = await profile(t);
  const broken = openPayslips(db, registry, async () => { throw new PdfTextError("Файл не читается как PDF.", true); });
  await broken.remember(owner);
  assert.deepEqual(await broken.forContract(owner, employment), [{ month: "2026-10", document: "october", payments: null }]);
  assert.deepEqual(rows(db), [{ parser: 4, result: "null" }]);
});
