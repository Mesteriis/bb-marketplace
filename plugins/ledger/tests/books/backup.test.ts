// K2a: the books' entries travel in copies; a copy made by main 914ec73d (before the books) restores without them and the
// books are posted from the restored data. Built on top of the contract review (7f7443f6, installed first): its copy restores
// without the books' table and keeps the review; a copy of this version carries both. Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { contractReviewTables } from "../../src/adapters/bb/contract-review/schema.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { setup } from "../server/fixture.ts";
import { settlementStand } from "../settlements/fixture.ts";

// Captured with the snapshot code of 914ec73d: an invoice DEAL/2026/1 of 6 400,00 € + IVA 1 344,00 €, paid on 10.12.2026.
const before = readFileSync(new URL("./fixtures/snapshot-914ec73d.json", import.meta.url));
// Captured with the snapshot code of 7f7443f6 (the contract review, before the books): the same invoice paid on 12.12.2026
// and the contract's review profile (provider, company).
const reviewed = readFileSync(new URL("./fixtures/snapshot-7f7443f6.json", import.meta.url));

test("K2a: копия 914ec73d (до книг) восстанавливается; «Провести» строит книгу из восстановленных данных, сверка зелёная", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-21T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  const old = decode(before);
  assert.deepEqual([preview(db, old).ledger_invoices, preview(db, old).ledger_books_entries], [1, 0]);
  await restore(db, old);
  assert.deepEqual(await call("books.post"), { added: 2 });
  const issued = await call("books.view", { book: "issued", year: 2026, quarter: 4 });
  assert.deepEqual(issued.totals.at(-1), { quarter: null, baseMinor: "640000", vatMinor: "134400", deductibleMinor: "0", irpfMinor: "640000", withheldMinor: "0", amountMinor: "774400", outside: 0 });
  assert.equal((await call("books.reconcile")).ok, true);
});

test("K2a: новая копия несёт записи книг; восстановление их сохраняет, повтор «Провести» ничего не добавляет; испорченная запись не копируется", async t => {
  const source = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await source.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await source.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await source.call("books.post");
  const snapshot = decode(capture(source.bb.storage.database() as unknown as ImportDatabase, "2026-12-21T12:00:00.000Z", 10_000_000));
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  assert.equal(preview(db, snapshot).ledger_books_entries, 2);
  await restore(db, snapshot);
  assert.equal((db.prepare("SELECT count(*) AS n FROM ledger_books_entries").get() as { n: number }).n, 2);
  assert.deepEqual(await call("books.post"), { added: 0 });
  assert.deepEqual(await call("books.check"), { ok: true, problems: [], pending: [] });
  db.exec(`UPDATE ledger_books_entries SET book = 'received' WHERE seq = 1`);
  assert.throws(() => capture(db, "2026-12-21T12:00:00.000Z", 10_000_000), /целостность/u);
});

test("K2a поверх оценки договоров: копия 7f7443f6 восстанавливается без таблицы книг, профиль оценки сохраняется; «Провести» строит книгу", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-21T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  const old = decode(reviewed);
  const counts = preview(db, old);
  assert.deepEqual([counts.ledger_invoices, counts.ledger_books_entries, counts.ledger_contract_review_profiles], [1, 0, 1]);
  await restore(db, old);
  assert.deepEqual((await call("contractReview.view", { contractId: "deal" })).profile, { ownerRole: "provider", counterpartyKind: "company" });
  assert.deepEqual(await call("books.post"), { added: 2 });
  assert.equal((await call("books.view", { book: "issued", year: 2026, quarter: null })).totals.at(-1).irpfMinor, "640000");
});

test("K2a поверх оценки договоров: копия этой версии несёт и записи книг, и оценку договора", async t => {
  const source = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await source.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await source.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await source.call("contractReview.saveProfile", { contractId: "deal", profile: { ownerRole: "provider", counterpartyKind: "company" } });
  await source.call("books.post");
  const snapshot = decode(capture(source.bb.storage.database() as unknown as ImportDatabase, "2026-12-21T12:00:00.000Z", 10_000_000));
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  const counts = preview(db, snapshot);
  assert.deepEqual([counts.ledger_books_entries, counts.ledger_contract_review_profiles, contractReviewTables.every(table => table in counts)], [2, 1, true]);
  await restore(db, snapshot);
  assert.deepEqual((await call("contractReview.view", { contractId: "deal" })).profile, { ownerRole: "provider", counterpartyKind: "company" });
  assert.deepEqual(await call("books.post"), { added: 0 });
});
