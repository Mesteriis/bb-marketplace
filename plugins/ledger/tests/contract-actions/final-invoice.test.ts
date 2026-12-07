// The final invoice's draft of a termination (review 1 of the actions, point 2): with the month closed a draft is made —
// a uuid of its own, no number, not issued; a month not closed and a failure say Ledger's own phrase, never an exception.
import assert from "node:assert/strict";
import { test } from "node:test";
import { finalInvoiceDrafter, finalInvoiceId } from "../../src/adapters/bb/contract-actions/final-invoice.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { openInvoiceStore } from "../../src/adapters/bb/invoices/store.ts";
import { closedMonth } from "../invoices/stand.ts";
import { settlementStand } from "../settlements/fixture.ts";

const actor = { kind: "owner", id: "owner" } as never;

test("закрытый месяц: черновик итогового счёта создан — без номера, не выставлен, не в серии", { timeout: 60_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  await closedMonth(stand);
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const draft = finalInvoiceDrafter(openInvoiceStore(db, () => new Date().toISOString()), actor);
  // A uuid (v8) of the contract and the month — not «contract-action:<uuid>», which the invoice's id refuses.
  assert.match(finalInvoiceId("deal", "2026-11"), /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.deepEqual(draft("deal", "2026-11-30"), { invoiceId: "manual:1c5e1aa0-9cd3-8969-9766-c99fe8b45f48",
    note: "Черновик итогового счёта за 11.2026 создан в «Счетах»: не выпущен и без номера — проверьте и выпустите сами." });
  const invoices = await stand.call("invoices.list", { contractId: "deal" });
  assert.deepEqual(invoices.map((row: any) => [row.id, row.state, row.number, row.displayNumber ?? null, row.totalMinor]),
    [["manual:1c5e1aa0-9cd3-8969-9766-c99fe8b45f48", "draft", "", null, "585468"]]);
  // The same termination's month again (a repeated package): the same draft, no second one.
  assert.equal(draft("deal", "2026-11-15").invoiceId, "manual:1c5e1aa0-9cd3-8969-9766-c99fe8b45f48");
  assert.equal((await stand.call("invoices.list", { contractId: "deal" })).length, 1);
  // Not closed: said so.
  assert.deepEqual(draft("deal", "2027-03-31"), { invoiceId: null,
    note: "Месяц 03.2027 ещё не закрыт: итоговый счёт за работы до даты расторжения сделайте в «Счетах» после закрытия месяца." });
});

test("сбой не из Ledger: в заметке комплекта — фраза Ledger, без сырого текста исключения", () => {
  const draft = finalInvoiceDrafter({ draftFromMonth() { throw new Error("ZodError: id Invalid UUID at path [\"id\"]"); } }, actor);
  assert.deepEqual(draft("deal", "2026-11-30"), { invoiceId: null, note: "Черновик итогового счёта за 11.2026 не создан: сделайте его в «Счетах»." });
});
