// Review 1, findings 1, 4, 5: one rule for what paid a tax, for the budget, the forecast and «Обзор».
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { setup } from "../server/fixture.ts";
import { archive, bank, dues, quarterly, view } from "../review2/dues.ts";

const vat = quarterly("303", 2026, 3, "2026-10-20", "21000");
const thousand = quarterly("303", 2026, 3, "2026-10-20", "100000");

test("p4: две банковские оплаты одного 303 (100 + 110 из 210) — оплачено целиком", () => {
  assert.deepEqual(view(dues([vat], { bank: [bank("2026-10-15", "10000"), bank("2026-10-19", "11000")] })), [["303:2026-10-20", "21000", "paid"]]);
});

test("p4: сначала чужое списание 450 €, затем своё 1 000 € — 303 на 1 000 € оплачен своим, 450 € не привязано", () => {
  assert.deepEqual(view(dues([thousand], { bank: [bank("2026-10-10", "45000"), bank("2026-10-19", "100000")] })), [["303:2026-10-20", "100000", "paid"]]);
});

// Review 2: a payment after the window is a candidate, not a payment found — «требует сверки» until the owner says so.
test("p4: оплата на 15 дней позже срока той же суммой — «требует сверки», не долг и не оплачено молча", () => {
  assert.deepEqual(view(dues([vat], { bank: [bank("2026-11-04", "21000")] })), [["303:2026-10-20", "21000", "review"]]);
});

test("квитанция архива 1 € на 303 без внесённого результата — не гасит 210 €: оплачено 1 €, остаток требует сверки", () => {
  assert.deepEqual(view(dues([vat], { archive: [archive("303", 2026, 3, "2026-10-19", "100")] })),
    [["303:2026-10-20:paid", "100", "paid"], ["303:2026-10-20", "20900", "review"]]);
});

test("одно списание подходит двум кварталам одной суммы (II просрочен, III в окне) — оба требуют сверки", () => {
  const q2 = quarterly("303", 2026, 2, "2026-07-20", "21000");
  assert.deepEqual(view(dues([q2, vat], { bank: [bank("2026-10-18", "21000")] })), [["303:2026-07-20", "21000", "review"], ["303:2026-10-20", "21000", "review"]]);
  // In the II quarter's own window and too early for the III: it is the II quarter's.
  assert.deepEqual(view(dues([q2, vat], { bank: [bank("2026-07-15", "21000")] })), [["303:2026-07-20", "21000", "paid"], ["303:2026-10-20", "21000", "expected"]]);
});

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
async function stand(t: TestContext, now: string, periods: string[]) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  let number = 7;
  for (const period of periods) bb.storage.database().prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', '100000', x'00', 'h', x'00', 'p')").run(number++, period);
  return { call };
}

test("p1: прошлые 303 оплачены банком в окне, архива нет — конверт «Налоги» на «Обзоре» не показывает их долгом", async t => {
  const { call } = await stand(t, "2026-12-03T10:00:00Z", ["2026-06", "2026-09"]);
  const { id } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = ["id,date,amount,currency,description", "t2,2026-07-18,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111",
    "t3,2026-10-19,-210.00,EUR,Pago de impuestos · Nrc. 0000BBBB2222"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  const envelope = (await call<CashflowView>("cashflow.view")).spain.envelopes.find(row => row.id === "taxes")!;
  assert.ok(!envelope.lines.some(line => /II квартал 2026|III квартал 2026/u.test(line.label)), JSON.stringify(envelope.lines));
  const december = await call<BudgetMonthView>("budget.month", { month: "2026-12" });
  assert.deepEqual(december.ES.mandatory.rows.filter(row => row.kind === "tax"), []);
  const october = await call<BudgetMonthView>("budget.month", { month: "2026-10" });
  assert.deepEqual(october.ES.mandatory.rows.filter(row => row.kind === "tax").map(row => [row.key, row.minor, row.status]), [["303:2026-10-20", "21000", "paid"]]);
});
