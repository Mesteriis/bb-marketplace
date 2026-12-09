// Review 2 of the installed fixes: the owner says what paid a tax that «требует сверки» — kept as a link, journalled,
// idempotent, undone; refused without the owner's session; filed periods keep their figures.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };

// H through the server: 303 of the II and III quarters, 210 € each; one debit of 210 € on 18.10 — both «требуют сверки».
async function stand(t: Parameters<typeof setup>[0]) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call: Call = (method, input = {}) => host.rpc(method, { token, ...input }) as never;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const db = host.bb.storage.database();
  db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 7, '2026-06', 'EUR', '100000', x'00', 'h', x'00', 'p')").run();
  db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 8, '2026-09', 'EUR', '100000', x'00', 'h', x'00', 'p')").run();
  const { id } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: sepa });
  const content = "id,date,amount,currency,description\nt1,2026-10-18,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  const vat = async () => (await call<BudgetMonthView>("budget.month", { month: "2026-12" })).ES.mandatory.rows
    .filter(row => row.key.startsWith("303")).map(row => [row.key, row.status, row.reconcile?.owner ?? null]);
  const journal = () => db.prepare("SELECT action, detail FROM ledger_spain_tax_journal WHERE action LIKE 'taxes.%' ORDER BY rowid").all()
    .map(row => (row as { action: string }).action);
  return { ...host, call, token, account: id, vat, journal };
}

test("слово владельца: списание 18.10 — это II квартал; повтор ничего не меняет; III квартал — долг; отмена возвращает «требует сверки»", async t => {
  const { call, account, vat, journal } = await stand(t);
  assert.deepEqual(await vat(), [["303:2026-07-20", "review", null], ["303:2026-10-20", "review", null]]);
  const december = await call<BudgetMonthView>("budget.month", { month: "2026-12" });
  assert.deepEqual(december.ES.mandatory.rows.find(row => row.key === "303:2026-07-20")!.reconcile!.candidates.map(row => [row.account, row.id, row.minor]),
    [[account, "t1", "21000"]]);
  assert.deepEqual(await call("budget.taxLink", { obligation: "303:2026:2", debits: [{ account, id: "t1" }] }), { changed: true });
  assert.deepEqual(await call("budget.taxLink", { obligation: "303:2026:2", debits: [{ account, id: "t1" }] }), { changed: false });
  // II paid by the owner's word (it no longer stands in today's month), III is a debt with no candidate left.
  assert.deepEqual(await vat(), [["303:2026-10-20", "overdue", null]]);
  const october = await call<BudgetMonthView>("budget.month", { month: "2026-10" });
  assert.deepEqual(october.ES.mandatory.rows.filter(row => row.key.startsWith("303")).map(row => [row.key, row.status]), [["303:2026-10-20", "overdue"]]);
  const july = await call<BudgetMonthView>("budget.month", { month: "2026-07" });
  assert.deepEqual(july.ES.mandatory.rows.filter(row => row.key.startsWith("303")).map(row => [row.key, row.status, row.note]),
    [["303:2026-07-20", "paid", "Оплачено списанием 18.10.2026 — по слову владельца. IVA 303 · II квартал 2026 · оценка, срок 20.07.2026"]]);
  // The same debit cannot pay a second obligation.
  await assert.rejects(call("budget.taxLink", { obligation: "303:2026:3", debits: [{ account, id: "t1" }] }), { code: "conflict" });
  assert.deepEqual(await call("budget.taxUnlink", { obligation: "303:2026:2" }), { changed: true });
  assert.deepEqual(await call("budget.taxUnlink", { obligation: "303:2026:2" }), { changed: false });
  assert.deepEqual(await vat(), [["303:2026-07-20", "review", null], ["303:2026-10-20", "review", null]]);
  assert.deepEqual(journal(), ["taxes.link", "taxes.unlink"]);
});

test("«оплачено иначе» и «не оплачено»: первое закрывает срок, второе оставляет долг без кандидатов; отказ чужому сроку и не налоговой операции", async t => {
  const { call, account, vat } = await stand(t);
  await call("budget.taxLink", { obligation: "303:2026:2", mark: "paid_elsewhere" });
  await call("budget.taxLink", { obligation: "303:2026:3", mark: "unpaid" });
  assert.deepEqual(await vat(), [["303:2026-10-20", "overdue", "unpaid"]]);
  await assert.rejects(call("budget.taxLink", { obligation: "303:2025:4", mark: "unpaid" }), { code: "invalid" });
  await assert.rejects(call("budget.taxLink", { obligation: "303:2026:3", debits: [{ account, id: "nope" }] }), { code: "invalid" });
  await assert.rejects(call("budget.taxLink", { obligation: "303:2026:3", debits: [] }), { code: "invalid" });
});

test("без сеанса владельца — отказ; поданный квартал своих цифр не меняет", async t => {
  const { rpc, call, post, token, account } = await stand(t);
  const before = await call("spainTax.quarter", { year: 2026, quarter: 2 });
  await call("budget.taxLink", { obligation: "303:2026:2", debits: [{ account, id: "t1" }] });
  assert.deepEqual(await call("spainTax.quarter", { year: 2026, quarter: 2 }), before);
  await post("/owner/revoke", token);
  await assert.rejects(rpc("budget.taxLink", { token, obligation: "303:2026:3", mark: "unpaid" }));
  await assert.rejects(rpc("budget.taxLink", { obligation: "303:2026:3", mark: "unpaid" }));
});

test("копия: слово владельца сохраняется в снимке и восстанавливается; испорченная строка отклоняется", async t => {
  const { capture, decode, restore } = await import("../../src/adapters/bb/backup/snapshot.ts");
  // A clean profile (the stand above writes synthetic invoices past their checks): the owner's word as the store keeps it.
  const { bb } = await setup(t);
  const source = bb.storage.database();
  source.prepare("INSERT INTO ledger_tax_payment_links (obligation, body, at) VALUES (?, ?, ?)")
    .run("303:2026:2", JSON.stringify({ obligation: "303:2026:2", debits: [{ account: "acct-1", id: "t1" }] }), "2026-12-03T10:00:00.000Z");
  const ledger = (storage: typeof source) => ({ exec: (sql: string) => storage.exec(sql), prepare: (sql: string) => storage.prepare(sql) }) as never;
  const snapshot = decode(capture(ledger(source), "2026-12-03T10:00:00.000Z", 64 * 1024 * 1024));
  assert.deepEqual(snapshot.tables.ledger_tax_payment_links.map(row => row[0]), ["303:2026:2"]);
  const target = (await setup(t)).bb.storage.database();
  await restore(ledger(target), snapshot);
  assert.deepEqual(target.prepare("SELECT obligation FROM ledger_tax_payment_links").all(), [{ obligation: "303:2026:2" }]);
  const broken = structuredClone(snapshot);
  broken.tables.ledger_tax_payment_links[0][0] = "303:2026:3";
  const other = (await setup(t)).bb.storage.database();
  await assert.rejects(restore(ledger(other), broken));
});
