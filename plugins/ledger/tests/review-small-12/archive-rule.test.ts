// Small slice 12, review 1, finding 1: the archive rule follows the replacement itself — only the account of the key the
// very `registry.setSettlement` replaced goes to the archive, and only when the owner has not touched it. Any other write
// of the registry, a payslip's upload, an import or the start archives nothing. Finding 3: a registry write neither parses
// nor waits for the payslips. Synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { setup } from "../server/fixture.ts";

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[]; run(...args: unknown[]): unknown } };
const table = (db: Db) => JSON.stringify(db.prepare("SELECT * FROM ledger_owner_accounts ORDER BY id").all());
const states = (db: Db) => db.prepare(`SELECT id, json_extract(body, '$.archived') AS archived, json_extract(body, '$.closedOn') AS closedOn
  FROM ledger_owner_accounts ORDER BY id`).all().map(row => [row.id, row.archived, row.closedOn]);

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = <T = any>(method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<T>;
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный клиент" },
    { kind: "contract", id: "deal", clientId: "client", reference: "D-1" },
    { kind: "contract", id: "second", clientId: "client", reference: "D-2" },
  ]) await call("registry.add", row);
  return { db: host.bb.storage.database() as unknown as Db, call };
}
const autonomo = (contractId: string, accountId: string) => ({ clientId: "client", contractId, contour: "autonomo", currency: "EUR", accountId });

test("прогретый профиль с открытым давно заменённым «es-old»: переименование клиента, новый договор и загрузка листка счетов не трогают", { timeout: 120_000 }, async t => {
  const { db, call } = await profile(t);
  await call("registry.setSettlement", autonomo("deal", "es-old"));
  await call("registry.setSettlement", autonomo("deal", "es-autonomo"));
  // As main left it: «es-old» made by a read between the two writes, so open, and never archived since.
  db.prepare(`UPDATE ledger_owner_accounts SET body=json_remove(body, '$.archived', '$.closedOn') WHERE id='es-old'`).run();
  const warm = table(db);
  await call("registry.update", { kind: "client", id: "client", businessId: "business", name: "Учебный клиент, новое имя" });
  await call("registry.add", { kind: "contract", id: "employment", clientId: "client", reference: "T-1" });
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "employment-account" });
  await call("registry.employment.upload", { clientId: "client", contractId: "employment", id: "slip-1", type: "payslip", year: 2026, month: 1,
    name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf()).toString("base64") });
  // Was: the rename sent «es-old» to the archive (closedOn 2026-12-08).
  assert.deepEqual(states(db), [["employment-account", null, null], ["es-autonomo", null, null], ["es-old", null, null]]);
  assert.equal(JSON.stringify(db.prepare("SELECT * FROM ledger_owner_accounts WHERE id<>'employment-account' ORDER BY id").all()),
    JSON.stringify(JSON.parse(warm)));
});

test("смена ключа расчёта: пустой прежний счёт — в архив; счёт на двух договорах остаётся, пока его держит хоть один", { timeout: 120_000 }, async t => {
  const { db, call } = await profile(t);
  await call("registry.setSettlement", autonomo("deal", "shared"));
  await call("registry.setSettlement", autonomo("second", "shared"));
  await call("registry.setSettlement", autonomo("deal", "own"));
  assert.deepEqual(states(db), [["own", null, null], ["shared", null, null]]);
  await call("registry.setSettlement", autonomo("second", "own"));
  assert.deepEqual(states(db), [["own", null, null], ["shared", 1, "2026-12-08"]]);
});

test("запись реестра не разбирает листки и не ждёт их: кэш стёрт — после правки клиента он пуст", { timeout: 120_000 }, async t => {
  const { db, call } = await profile(t);
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "employment", currency: "RUB", accountId: "employment-account" });
  await call("registry.employment.upload", { clientId: "client", contractId: "deal", id: "slip-1", type: "payslip", year: 2026, month: 1,
    name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf()).toString("base64") });
  assert.equal(db.prepare("SELECT count(*) AS n FROM ledger_payroll_payslips").all()[0]!.n, 1);
  db.prepare("DELETE FROM ledger_payroll_payslips").run();
  await call("registry.update", { kind: "client", id: "client", businessId: "business", name: "Учебный клиент, новое имя" });
  // Was: 1 — the registry's hook parsed and kept every payslip, and its answer waited for it.
  assert.equal(db.prepare("SELECT count(*) AS n FROM ledger_payroll_payslips").all()[0]!.n, 0);
});
