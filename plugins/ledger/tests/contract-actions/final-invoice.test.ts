// The final invoice's draft of a termination (review 1 of the actions, point 2): with the month closed a draft is made —
// a uuid of its own, no number, not issued; a month not closed and a failure say Ledger's own phrase, never an exception.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { finalInvoiceDrafter, finalInvoiceId, issuedFinalInvoice } from "../../src/adapters/bb/contract-actions/final-invoice.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { openInvoiceStore } from "../../src/adapters/bb/invoices/store.ts";
import { closedMonth, invoiceOfMonth } from "../invoices/stand.ts";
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

test("счёт за месяц уже выставлен: заметка «уже выставлен: № …», ничего не создано, счета и серия не меняются (проверка 2)", { timeout: 60_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  await closedMonth(stand);
  const issued = await invoiceOfMonth(stand);
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const invoices = openInvoiceStore(db, () => new Date().toISOString());
  const before = (await stand.call("invoices.list", { contractId: "deal" })).map((row: any) => [row.id, row.state, row.reference ?? null]);
  const draft = finalInvoiceDrafter(invoices, actor, issuedFinalInvoice(db, invoices));
  assert.deepEqual(draft("deal", "2026-11-30"), { invoiceId: null,
    note: `Итоговый счёт за 11.2026 уже выставлен: № ${issued.reference}. Ledger ничего не создал и не менял.` });
  assert.equal(issued.reference, "DEAL/2026/1");
  assert.deepEqual((await stand.call("invoices.list", { contractId: "deal" })).map((row: any) => [row.id, row.state, row.reference ?? null]), before);
  assert.equal(before.length, 1);
});

test("черновик комплекта выставлен владельцем, комплект повторён: не «черновик создан», а «уже выставлен: № …»", { timeout: 60_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  await closedMonth(stand);
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const invoices = openInvoiceStore(db, () => new Date().toISOString());
  const draft = finalInvoiceDrafter(invoices, actor, issuedFinalInvoice(db, invoices));
  const made = draft("deal", "2026-11-30");
  const id = made.invoiceId!.slice("manual:".length);
  const { token } = await stand.call("invoices.previewIssue", { id });
  const issued = await stand.call("invoices.issue", { id, confirmation: token });
  assert.deepEqual([issued.state, issued.reference], ["issued", "DEAL/2026/1"]);
  assert.deepEqual(draft("deal", "2026-11-30"), { invoiceId: null,
    note: "Итоговый счёт за 11.2026 уже выставлен: № DEAL/2026/1. Ledger ничего не создал и не менял." });
  assert.deepEqual((await stand.call("invoices.list", { contractId: "deal" })).map((row: any) => [row.state, row.reference ?? null]), [["issued", "DEAL/2026/1"]]);
});

/** Voids an issued invoice on the stand's day. */
async function voided(stand: Awaited<ReturnType<typeof settlementStand>>, id: string) {
  const input = { id: id.slice("manual:".length), on: "2026-12-21", reason: "Ошибка" };
  return stand.call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewVoid", input)).token });
}

test("черновик комплекта выставлен и аннулирован, комплект повторён: честная заметка, ничего не создано, аннулированный счёт не тронут (проверка 3)", { timeout: 60_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  await closedMonth(stand);
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const invoices = openInvoiceStore(db, () => new Date().toISOString());
  const draft = finalInvoiceDrafter(invoices, actor, issuedFinalInvoice(db, invoices));
  const id = draft("deal", "2026-11-30").invoiceId!;
  const { token } = await stand.call("invoices.previewIssue", { id: id.slice("manual:".length) });
  await stand.call("invoices.issue", { id: id.slice("manual:".length), confirmation: token });
  await voided(stand, id);
  const before = JSON.stringify(await stand.call("invoices.list", { contractId: "deal" }));
  assert.deepEqual(draft("deal", "2026-11-30"), { invoiceId: null,
    note: "Итоговый счёт за 11.2026 № DEAL/2026/1 аннулирован; новый черновик Ledger не создал — сделайте его в «Счетах»." });
  assert.equal(JSON.stringify(await stand.call("invoices.list", { contractId: "deal" })), before);
});

test("за месяц аннулированный счёт и новый выставленный: заметка называет номер нового (отсев аннулированных)", { timeout: 60_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  await closedMonth(stand);
  const first = await invoiceOfMonth(stand);
  await voided(stand, first.id);
  const second = await invoiceOfMonth(stand);
  assert.deepEqual([first.reference, second.reference, second.state], ["DEAL/2026/1", "DEAL/2026/2", "issued"]);
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const invoices = openInvoiceStore(db, () => new Date().toISOString());
  assert.deepEqual(finalInvoiceDrafter(invoices, actor, issuedFinalInvoice(db, invoices))("deal", "2026-11-30"), { invoiceId: null,
    note: "Итоговый счёт за 11.2026 уже выставлен: № DEAL/2026/2. Ledger ничего не создал и не менял." });
});

// Small slice 7, item 10 (review of the actions, finding 2): the fallback for a state other than draft or void. Through the
// store it is unreachable (an issued month is caught by `monthInvoiced` first); the drafter alone still never calls an
// invoice of another state a new draft.
test("запасная ветка: счёт по id комплекта не черновик и не аннулирован, месяц не отмечен выставленным — «уже выставлен», не «черновик создан»", () => {
  const draft = finalInvoiceDrafter({ draftFromMonth: (_actor, id) => ({ id: `manual:${id}`, state: "issued", reference: "DEAL/2026/7" }) }, actor, () => null);
  assert.deepEqual(draft("deal", "2026-11-30"), { invoiceId: null, note: "Счёт за 11.2026 уже выставлен. Ledger ничего не создал и не менял." });
});
