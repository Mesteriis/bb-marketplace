// Small slice 19: how a client's reimbursement is counted is the owner's explicit choice — «в составе счёта клиенту» or
// «отдельным платежом» — never a silent default. Literals from the requirements; synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleCompensation } from "../../src/core/expenses/compensation.ts";
import { compensationNote, separateWarning, suggestInvoice, wayOf } from "../../src/core/expenses/compensation-way.ts";

const due = { state: "due", clientId: "client-k" } as const;
const invoice = { contractId: "contract-k", month: "2026-10" } as const;

test("способ: без способа — отказ; «в счёте» — ссылка на счёт; «отдельным платежом» — день и, по желанию, операция", () => {
  assert.throws(() => settleCompensation(due, { on: "2026-10-28" } as never),
    { message: "Выберите, как возмещена трата: «В составе счёта клиенту» или «Отдельным платежом»." });
  assert.deepEqual(settleCompensation(due, { way: "invoice", on: "2026-10-28", invoice }),
    { state: "settled", clientId: "client-k", settledOn: "2026-10-28", invoice });
  assert.throws(() => settleCompensation(due, { way: "invoice", on: "2026-10-28" }), { message: "Выберите счёт клиенту, в составе которого возмещена трата." });
  assert.throws(() => settleCompensation(due, { way: "invoice", on: "2026-10-28", invoice, receipt: { account: "acc", operationId: "op-1" } }),
    { message: "Входящая операция банка указывается только для возмещения отдельным платежом." });
  assert.deepEqual(settleCompensation(due, { way: "separate", on: "2026-10-28" }), { state: "settled", clientId: "client-k", settledOn: "2026-10-28" });
  assert.deepEqual(settleCompensation(due, { way: "separate", on: "2026-10-28", receipt: { account: "acc", operationId: "op-1" } }),
    { state: "settled", clientId: "client-k", settledOn: "2026-10-28", receipt: { account: "acc", operationId: "op-1" } });
  assert.throws(() => settleCompensation(due, { way: "separate", on: "2026-10-28", invoice }), { message: "Отдельным платежом — без счёта клиенту." });
  // Already in a confirmed calculation's invoice: only «в составе счёта», with that invoice.
  const invoiced = { state: "invoiced", clientId: "client-k", invoice } as const;
  assert.deepEqual(settleCompensation(invoiced, { way: "invoice", on: "2026-11-02" }), { state: "settled", clientId: "client-k", settledOn: "2026-11-02", invoice });
  assert.throws(() => settleCompensation(invoiced, { way: "separate", on: "2026-11-02" }),
    { message: "Трата вошла в счёт за 10.2026: возмещение — в составе счёта." });
});

test("способ прежних отметок: со ссылкой на счёт — «в счёте», без неё — «отдельным платежом»; не отмеченная — никакого", () => {
  assert.equal(wayOf({ state: "settled", clientId: "client-k", settledOn: "2026-10-28", invoice, automatic: false }), "invoice");
  assert.equal(wayOf({ state: "settled", clientId: "client-k", settledOn: "2026-10-28", automatic: false }), "separate");
  assert.equal(wayOf(due), null);
  assert.equal(wayOf({ state: "invoiced", clientId: "client-k", invoice }), null);
});

test("счёт по умолчанию: оплаченный в день отметки, иначе последний счёт договора не раньше месяца траты; архивный наравне", () => {
  const row = (month: string, paidOn: string | null, source: "issued" | "imported" | "manual" = "issued") =>
    ({ contractId: "contract-k", month, number: `K/${month}`, source, paidOn });
  const invoices = [row("2026-08", "2026-09-02"), row("2026-09", "2026-10-28", "imported"), row("2026-10", null), row("2026-11", null, "manual")];
  assert.deepEqual(suggestInvoice(invoices, "2026-10-28", "2026-10-12"), { contractId: "contract-k", month: "2026-09" });
  assert.deepEqual(suggestInvoice(invoices, "2026-10-29", "2026-10-12"), { contractId: "contract-k", month: "2026-11" });
  assert.deepEqual(suggestInvoice(invoices.slice(0, 3), "2026-10-29", "2026-10-12"), { contractId: "contract-k", month: "2026-10" });
  // Nothing from the expense's month on: no suggestion, the owner picks.
  assert.equal(suggestInvoice(invoices.slice(0, 2), "2026-10-29", "2026-10-12"), null);
  assert.equal(suggestInvoice([], "2026-10-29", "2026-10-12"), null);
});

test("строка траты: как учтено возмещение и что это значит для налога", () => {
  const expense = { minor: "18000", currency: "EUR" };
  assert.equal(compensationNote({ state: "settled", clientId: "client-k", settledOn: "2026-10-28", invoice, automatic: false }, expense, "K/2026/10"),
    "в счёте № K/2026/10 за 10.2026 — расход вычитается, возмещение в доходе счёта");
  assert.equal(compensationNote({ state: "settled", clientId: "client-k", settledOn: "2026-10-28", invoice, automatic: false }, expense, null),
    "в счёте за 10.2026 — расход вычитается, возмещение в доходе счёта");
  assert.equal(compensationNote({ state: "settled", clientId: "client-k", settledOn: "2026-10-28", automatic: false }, expense, null),
    "отдельным платежом 28.10.2026 — расход уменьшен на 180,00 €");
  // With IVA set apart, the cost is the base (the IVA is deducted): 121,00 € with 21,00 € IVA — lowered by 100,00 €; half
  // for business use — by 50,00 €.
  const withVat = { minor: "12100", currency: "EUR", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } } as const;
  const separate = { state: "settled", clientId: "client-k", settledOn: "2026-10-28", automatic: false } as const;
  assert.equal(compensationNote(separate, withVat, null), "отдельным платежом 28.10.2026 — расход уменьшен на 100,00 €");
  assert.equal(compensationNote(separate, { ...withVat, vat: { ...withVat.vat, businessPercent: 50 } }, null),
    "отдельным платежом 28.10.2026 — расход уменьшен на 50,00 €");
  assert.equal(compensationNote(due, expense, null), null);
});

test("предупреждение: «отдельным платежом» без операции и без входящего платежа клиента в окне ±3 дня", () => {
  const mark = { state: "settled", clientId: "client-k", settledOn: "2026-10-28", automatic: false } as const;
  const text = "отдельного поступления не видно: возможно, возмещение в составе счёта";
  assert.equal(separateWarning(mark, []), text);
  assert.equal(separateWarning(mark, ["2026-10-24", "2026-11-01"]), text);
  for (const day of ["2026-10-25", "2026-10-29", "2026-10-31"]) assert.equal(separateWarning(mark, [day]), null);
  assert.equal(separateWarning({ ...mark, receipt: { account: "acc", operationId: "op-1" } }, []), null);
  assert.equal(separateWarning({ ...mark, invoice }, []), null);
  assert.equal(separateWarning(due, []), null);
});
