// Tails of K3, item 24 (irpf/service.ts:710): a 130 filed before the income snapshot (an earlier layout) in a year closed
// since — the move skips a closed year, so its filed quarter had no snapshot. Reopening the year left the quarter counted by
// live income until the next start, then a snapshot `migration` by that day's income, said nowhere the owner reopens.
// Now: the reopening's preview says it, and the reopening fixes the snapshot in its own transaction (`migration`, today's
// income — the filing's own figures are unknown: «сверьте с поданной формой»). Synthetic data: III — 1 000 € paid 20.09.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("год закрыт, 130 III без снимка дохода (прежняя раскладка): предпросмотр переоткрытия говорит, переоткрытие фиксирует доход сразу", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-09-20", amount: "1210.00" }], "2026-09-10T10:00:00Z");
  const invoice = await s.issue("2026-09-10", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-09-20");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await s.travel("2026-10-05");
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await s.call("taxArchive.add", { kind: "document", id: "f3T", periodId: "p3T", name: "130.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d3T", periodId: "p3T", model: "130", formVersion: "2026", documentId: "f3T", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  const db = s.bb.storage.database() as any;
  db.exec("UPDATE ledger_filed_periods SET body = json_remove(body, '$.income', '$.incomeReason', '$.incomeAt') WHERE id = '130:2026:3'");
  await s.travel("2027-01-20");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), closed: true });
  const preview = await s.call("irpf.previewReopen", { year: 2026 });
  assert.ok(preview.text.endsWith(" Доход поданной 130 за III квартал не зафиксирован (подана до снимков дохода, год был закрыт): при открытии он "
    + "фиксируется по данным на сегодня, включая оплаты после подачи, — сверьте с поданной формой."), preview.text);
  await s.call("irpf.reopenYear", { year: 2026, confirmation: preview.token });
  const row = JSON.parse(String(db.prepare("SELECT body FROM ledger_filed_periods WHERE id = '130:2026:3'").get().body));
  assert.deepEqual([row.incomeReason, row.income.map((item: any) => item.minor), row.incomeAt.slice(0, 10)], ["migration", ["100000"], "2027-01-20"]);
});
