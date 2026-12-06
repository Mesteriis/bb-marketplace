// Audit (installed version) № 3: a part payment closes only what was paid; the rest stays a debt with its deadline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mandatoryMonth } from "../../src/core/budget/mandatory.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { categoryList } from "../../src/core/personal/categories.ts";
import { setup } from "../server/fixture.ts";
import { annual, archive, bank, dues, quarterly, view } from "../review2/dues.ts";

const vat = quarterly("303", 2026, 3, "2026-10-20", "21000", true);

test("303 на 210 €, квитанция архива 1 € — оплачено 1 €, остаток 209 € со сроком 20.10", () => {
  const settled = dues([vat], { archive: [archive("303", 2026, 3, "2026-10-19", "100")] });
  assert.deepEqual(view(settled), [["303:2026-10-20:paid", "100", "paid"], ["303:2026-10-20", "20900", "expected"]]);
  const month = mandatoryMonth({ month: "2026-10", today: "2026-10-21", categories: categoryList([]), recurring: [], taxes: settled, credits: [] });
  assert.deepEqual([month.ES.totalMinor, month.ES.paidMinor, month.ES.leftMinor], ["21000", "100", "20900"]);
  assert.equal(month.ES.rows.find(row => row.key === "303:2026-10-20")!.status, "overdue");
  // Paid in full by two receipts: closed.
  assert.deepEqual(view(dues([vat], { archive: [archive("303", 2026, 3, "2026-10-19", "100"), archive("303", 2026, 3, "2026-10-20", "20900")] })),
    [["303:2026-10-20", "21000", "paid"]]);
});

// Review 1, finding 4: the earlier «closes it as before» was the defect itself — a 1 € receipt never closes 210 €.
test("303 по оценке Ledger без внесённого результата: квитанция 1 € — оплачено 1 €, остаток 209 € требует сверки", () => {
  assert.deepEqual(view(dues([{ ...vat, filed: false }], { archive: [archive("303", 2026, 3, "2026-10-19", "100")] })),
    [["303:2026-10-20:paid", "100", "paid"], ["303:2026-10-20", "20900", "review"]]);
});

// Review 2: a debit of another amount than asked is not part of the payment — it is a candidate, nothing is paid by it.
test("303 на 1 000 €, «Pago de impuestos» на 1 цент в окне — не закрывает тысячу: требует сверки, ничего не гашено", () => {
  assert.deepEqual(view(dues([{ ...vat, instalments: [{ ...vat.instalments[0], minor: "100000" }] }], { bank: [bank("2026-10-18", "1")] })),
    [["303:2026-10-20", "100000", "review"]]);
});

test("модель 100 рассрочкой двумя платежами: архив 600 € и 100 € закрывает первый и часть второго", () => {
  const rows = dues([annual(2026, "100000")], { archive: [archive("100", 2026, null, "2027-06-29", "60000"), archive("100", 2026, null, "2027-11-01", "10000")] });
  assert.deepEqual(view(rows),
    // Model 100 has no filed result in Ledger: the rest of the instalment «требует сверки».
    [["100:2026:1", "60000", "paid"], ["100:2026:2:paid", "10000", "paid"], ["100:2026:2", "30000", "review"]]);
});

test("130: подано 1 000 €, уплачено по архиву 1 € — в бюджете 1 € оплачено и 999 € к уплате", () => {
  const rows = dues([quarterly("130", 2026, 3, "2026-10-20", "100000", true)], { archive: [archive("130", 2026, 3, "2026-10-20", "100")] });
  assert.deepEqual(view(rows), [["130:2026-10-20:paid", "100", "paid"], ["130:2026-10-20", "99900", "expected"]]);
});

test("RPC: поданная 130 III квартала 1 000 € (результат внесён), квитанция 1 € — цель кешфлоу: подано 1 000, оплачено 1, осталось 999", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-130", periodId: "per-3t", name: "130.pdf", contentType: "application/pdf",
    issuedOn: "2026-10-20", contentBase64: Buffer.from("%PDF-130").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-130", periodId: "per-3t", documentId: "doc-130", model: "130", formVersion: "2026",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("spainTax.recordFiled", { declarationId: "dec-130", resultMinor: "100000", pendingMinor: "0" });
  await call("taxArchive.add", { kind: "payment", id: "pay-130", periodId: "per-3t", documentId: "doc-130", declarationId: "dec-130",
    paidOn: "2026-10-20", minor: "100", reference: "NRC-SYNTH" });
  const third = (await call<CashflowView>("cashflow.view")).taxTarget.quarters[2];
  assert.deepEqual([third.filedMinor, third.paidMinor, third.unpaidMinor, third.state], ["100000", "100", "99900", "overdue"]);
});
