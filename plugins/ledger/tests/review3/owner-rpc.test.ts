// Review 3 through the server: the owner's word on a bank line that is an archive payment's own is refused with the
// reason (O2); a word already said, then an archive payment of the same sum without its line — «требует сверки», not a
// silent debt (O1).
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };
const pdf = Buffer.from("%PDF-1").toString("base64");

async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = <T = any>(method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<T>;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const db = host.bb.storage.database();
  for (const [number, month] of [[1, "2026-06"], [2, "2026-09"]] as const) {
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', '100000', x'00', 'h', x'00', 'p')").run(number, month);
  }
  const { id: es } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: sepa });
  const archive = async (key: string, code: string, paidOn: string, minor: string) => {
    await call("taxArchive.add", { kind: "period", id: `per-${key}`, taxpayerId: "tp", year: 2026, code });
    await call("taxArchive.add", { kind: "document", id: `doc-${key}`, periodId: `per-${key}`, name: `${key}.pdf`, contentType: "application/pdf", issuedOn: paidOn, contentBase64: pdf });
    await call("taxArchive.add", { kind: "declaration", id: `dec-${key}`, periodId: `per-${key}`, documentId: `doc-${key}`, model: "303", formVersion: "2026",
      filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
    await call("taxArchive.add", { kind: "payment", id: `pay-${key}`, periodId: `per-${key}`, declarationId: `dec-${key}`, documentId: `doc-${key}`, paidOn, minor, reference: "Recibo" });
  };
  const statement = async (lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id: es, format: "csv", content });
    await call("accounts.applyImport", { id: es, format: "csv", content, confirmation: preview.token });
  };
  const vat = async (month: string) => (await call<BudgetMonthView>("budget.month", { month })).ES.mandatory.rows.filter(row => row.key.startsWith("303"))
    .map(row => [row.key, row.status, row.reconcile?.owner ?? null]);
  return { call, es, archive, statement, vat };
}

test("O2: списание 18.07 — платёж архива 303 II (сумма и день совпадают); слово «это III квартал» — отказ с объяснением, ничего не меняется", async t => {
  const { call, es, archive, statement, vat } = await stand(t);
  await statement(["t1,2026-07-18,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111"]);
  await archive("q2", "2T", "2026-07-18", "21000");
  const before = await vat("2026-12");
  await assert.rejects(call("budget.taxLink", { obligation: "303:2026:3", debits: [{ account: es, id: "t1" }] }),
    { code: "conflict", message: "Это списание — платёж из архива AEAT за 303:2026:2: выбрать его для другого срока нельзя. Если в архиве ошибка — исправьте запись архива." });
  assert.deepEqual(await vat("2026-12"), before);
});

// Review 1 of the second queue, finding 4: the archive payment without its bank line is a guess — the owner's word wins.
test("O1: слово «18.10 — это II квартал», затем архив 303 III 210 € от 20.10 без связи — II оплачен словом, сходство с архивом названо", async t => {
  const { call, es, archive, statement, vat } = await stand(t);
  await statement(["t1,2026-10-18,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111"]);
  await call("budget.taxLink", { obligation: "303:2026:2", debits: [{ account: es, id: "t1" }] });
  await archive("q3", "3T", "2026-10-20", "21000");
  assert.deepEqual(await vat("2026-12"), []);
  const row = (await call<BudgetMonthView>("budget.month", { month: "2026-07" })).ES.mandatory.rows.find(item => item.key === "303:2026-07-20")!;
  assert.equal(row.status, "paid");
  // Review 2 of the second queue, finding 6: the likeness is a visible line of its own.
  assert.equal(row.warning, "Выбранное вами списание той же суммы и даты, что и платёж архива AEAT за 303:2026:3 без связи с выпиской, — проверьте, что это не он.");
});
