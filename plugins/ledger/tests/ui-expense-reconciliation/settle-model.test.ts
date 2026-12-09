import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceLabel, receiptsNear } from "../../src/ui/expense-reconciliation/settle-model.ts";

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
