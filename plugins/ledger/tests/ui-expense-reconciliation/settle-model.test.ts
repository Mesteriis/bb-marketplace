import assert from "node:assert/strict";
import { test } from "node:test";
import { initialInvoice, invoiceLabel, receiptsNear } from "../../src/ui/expense-reconciliation/settle-model.ts";

const receipt = (operationId: string, date: string) => ({ account: "bank", operationId, date, minor: "18000", currency: "EUR", description: `Поступление ${operationId}` });

test("форма «Компенсировано»: поступления в неделю от дня возмещения (7 дней включительно, 8 — нет), ближние первыми", () => {
  const list = [receipt("a", "2026-11-04"), receipt("b", "2026-10-29"), receipt("c", "2026-10-21"), receipt("d", "2026-10-20"), receipt("e", "2026-10-28")];
  assert.deepEqual(receiptsNear(list, "2026-10-28").map(row => row.operationId), ["e", "b", "c", "a"]);
  assert.deepEqual(receiptsNear(list, "2026-12-28"), []);
});

test("форма «Компенсировано»: счёт назван номером, месяцем, источником и днём оплаты", () => {
  assert.equal(invoiceLabel({ contractId: "deal", month: "2026-10", number: "DEAL/2026/1", source: "manual", paidOn: "2026-10-28" }),
    "№ DEAL/2026/1 за 10.2026 · оплачен 28.10.2026");
  assert.equal(invoiceLabel({ contractId: "deal", month: "2026-09", number: "9", source: "imported", paidOn: null }), "№ 9 за 09.2026 · из архива · не оплачен");
});

// Review of small slice 19: the form's first invoice — the one holding the expense; otherwise the one paid on the day; otherwise
// the latest of a month not before the expense's; otherwise nothing (the owner picks). The owner's own pick wins.
test("форма «Компенсировано»: какой счёт выбран сразу — удерживающий, оплаченный в день отметки, последний не раньше месяца траты, никакой", () => {
  const invoices = [{ contractId: "deal", month: "2026-09", number: "9", source: "imported" as const, paidOn: null },
    { contractId: "deal", month: "2026-10", number: "10", source: "manual" as const, paidOn: "2026-10-28" },
    { contractId: "deal", month: "2026-11", number: "11", source: "issued" as const, paidOn: null }];
  const base = { invoices, held: null, on: "2026-10-28", expenseDate: "2026-10-12", picked: undefined };
  assert.equal(initialInvoice(base), JSON.stringify(["deal", "2026-10"]));
  assert.equal(initialInvoice({ ...base, on: "2026-10-29" }), JSON.stringify(["deal", "2026-11"]));
  assert.equal(initialInvoice({ ...base, on: "2026-10-29", invoices: invoices.slice(0, 2) }), JSON.stringify(["deal", "2026-10"]));
  assert.equal(initialInvoice({ ...base, on: "2026-10-29", expenseDate: "2026-11-12", invoices: invoices.slice(0, 2) }), "");
  assert.equal(initialInvoice({ ...base, held: { contractId: "deal", month: "2026-09" } }), JSON.stringify(["deal", "2026-09"]));
  assert.equal(initialInvoice({ ...base, picked: JSON.stringify(["deal", "2026-09"]) }), JSON.stringify(["deal", "2026-09"]));
  assert.equal(initialInvoice({ ...base, on: undefined }), "");
});
