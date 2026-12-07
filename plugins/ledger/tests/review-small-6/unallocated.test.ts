// Small slice 6 (repeat review of small slice 4): the note stands on the client's money the register holds unallocated —
// the contract's advance by the end of a quarter, by currency — not on «received less invoiced». An advance beside an unpaid
// invoice is said; a new invoice ends the note only once the money is set off against it. A later event never changes an
// earlier quarter: a move written into a payment after the fact (a correction frees part of it) counts from the day it is
// written. Next to 130 / 100: the money of the year whose income holds it. 303: Spanish clients only (no IVA question
// otherwise); 130 / 100 and the settlements check: any client. The text claims the income only where it is true. The figures
// stay as they are. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { checkText } from "../../src/ui/settlements/model.ts";
import { settlementStand } from "../settlements/fixture.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Real 1, València" };
const american = { kind: "client", id: "client", businessId: "biz", name: "Synthetic Inc.", country: "US", taxId: "98-7654321", taxKind: "non_eu_business",
  address: "1 Main Street, Springfield" };
const vatTail = "IVA с этой суммы не начислен, в доходе 130/100 она учтена. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру.";
const say = (when: string, amount: string, tail = vatTail) => `${when} по договору deal остаются не распределёнными по счетам ${amount} EUR клиента: ${tail}`;
const third = (amount: string) => say("На конец III квартала 2026", amount);
const fourth = (amount: string) => say("На конец IV квартала 2026", amount);
const today = (amount: string) => say("На сегодня", amount);
const screen = (amount: string, tail = vatTail) => `По договору deal остаются не распределёнными по счетам ${amount} EUR клиента: ${tail}`;

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function stand(t: Parameters<typeof settlementStand>[0], receipts: { id: string; date: string; amount: string }[], client: object = spanish) {
  const made = await settlementStand(t, receipts, "2026-12-21T10:00:00Z");
  await made.call("registry.update", client);
  return made;
}
const issue = (s: Stand, on: string, minor: string) => s.issue(on, [{ description: "Honorarios", minor, vat: "domestic", rate: "21" }]);
async function rectify(s: Stand, id: string, minor: string) {
  const input = { id: id.slice("manual:".length), on: "2026-12-21", reason: "Descuento", lines: [{ index: 0, minor }] };
  await s.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await s.call("invoices.previewRectify", input)).token });
}
async function offset(s: Stand, invoiceId: string, minor: string) {
  const input = { clientId: "client", contractId: "deal", invoiceId, minor, on: "2026-12-21" };
  await s.call("settlements.offset", { requestId: randomUUID(), ...input, confirmation: (await s.call("settlements.previewOffset", input)).token });
}
const notes = (rows: string[]) => rows.filter(note => / не распределёнными по счетам | клиент заплатил на /u.test(note) || note.startsWith("Не учтено: авансы")
  || note.startsWith("Переплата") || note.startsWith("С переплаты"));
/** Every note of the client's money where it is said. */
async function seen(s: Stand, year = 2026) {
  const { call } = s;
  const [q3, q4] = await Promise.all([3, 4].map(quarter => call("spainTax.quarter", { year: 2026, quarter })));
  const target = (await call("cashflow.view")).taxTarget;
  const annual = await call("irpf.annual", { year });
  const check = await call("settlements.check");
  return { q3: notes(q3.issues), q4: notes(q4.issues), target: notes(target.notes), annual: notes(annual.notes),
    check: check.clientExcess ?? [], screen: checkText(check).excess ?? null };
}
const none = { q3: [], q4: [], target: [], annual: [], check: [], screen: null };
/** Said in IV, today and in the check, the same amount. */
const said = (amount: string, minor: string) => ({ q3: [], q4: [fourth(amount)], target: [today(amount)], annual: [today(amount)],
  check: [{ contractId: "deal", currency: "EUR", minor, domestic: true }], screen: screen(amount) });

test("счёт 1 210 не оплачен, аванс 500 без распределения: заметка 500,00 (было: нигде)", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-12-10", amount: "500.00" }]);
  await issue(s, "2026-12-04", "100000");
  await s.pay("r1", []);
  assert.deepEqual(await seen(s), said("500,00", "50000"));
});

test("исправление оплаченного счёта (−54,84) и B (605 + 605, −500): как было — 54,84 и 605,00", async t => {
  for (const [name, receipts, base, pays, cut, amount, minor] of [
    ["54,84", [{ id: "r1", date: "2026-11-20", amount: "7744.00" }], "640000", [["r1", "774400"]], "-4532", "54,84", "5484"],
    ["B", [{ id: "r1", date: "2026-11-20", amount: "605.00" }, { id: "r2", date: "2026-11-25", amount: "605.00" }], "100000", [["r1", "60500"], ["r2", "60500"]], "-50000", "605,00", "60500"],
  ] as const) await t.test(name, async step => {
    const s = await stand(step, [...receipts]);
    const invoice = await issue(s, "2026-11-10", base);
    for (const [id, paid] of pays) await s.pay(id, [{ invoiceId: invoice.id, minor: paid }]);
    await rectify(s, invoice.id, cut);
    assert.deepEqual(await seen(s), said(amount, minor));
  });
});

test("H: 242 остаётся после нового счёта (деньги не распределены), зачёт 100 — 142, зачёт 142 — ничего", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-11-20", amount: "1210.00" }]);
  const invoice = await issue(s, "2026-11-10", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await rectify(s, invoice.id, "-20000");
  assert.deepEqual(await seen(s), said("242,00", "24200"));
  const next = await issue(s, "2026-12-21", "50000");
  // Was (small slice 4): nothing once the new invoice was issued.
  assert.deepEqual(await seen(s), said("242,00", "24200"));
  await offset(s, next.id, "10000");
  assert.deepEqual(await seen(s), said("142,00", "14200"));
  await offset(s, next.id, "14200");
  assert.deepEqual(await seen(s), none);
});

test("K в двух порядках: аванс 290, счёт 363, зачёт 290 и исправление −242 — в конце 242,00 в обоих", async t => {
  for (const order of ["зачёт, потом исправление", "исправление, потом зачёт"]) await t.test(order, async step => {
    const s = await stand(step, [{ id: "r1", date: "2026-11-20", amount: "1500.00" }]);
    const first = await issue(s, "2026-11-10", "100000");
    await s.pay("r1", [{ invoiceId: first.id, minor: "121000" }]);
    assert.deepEqual(await seen(s), said("290,00", "29000"));
    const second = await issue(s, "2026-12-21", "30000");
    assert.deepEqual(await seen(s), said("290,00", "29000"));
    if (order.startsWith("зачёт")) {
      await offset(s, second.id, "29000");
      assert.deepEqual(await seen(s), none);
      await rectify(s, first.id, "-20000");
    } else {
      await rectify(s, first.id, "-20000");
      assert.deepEqual(await seen(s), said("532,00", "53200"));
      await offset(s, second.id, "29000");
    }
    assert.deepEqual(await seen(s), said("242,00", "24200"));
  });
});

test("M: 290 + 242 = 532,00; новый счёт 605 — 532; зачёты 100 / 200 / 232 — 432 / 232 / ничего", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-11-20", amount: "1500.00" }]);
  const invoice = await issue(s, "2026-11-10", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await rectify(s, invoice.id, "-20000");
  assert.deepEqual(await seen(s), said("532,00", "53200"));
  const next = await issue(s, "2026-12-21", "50000");
  assert.deepEqual(await seen(s), said("532,00", "53200"));
  for (const [minor, rest, restMinor] of [["10000", "432,00", "43200"], ["20000", "232,00", "23200"]] as const) {
    await offset(s, next.id, minor);
    assert.deepEqual(await seen(s), said(rest, restMinor), minor);
  }
  await offset(s, next.id, "23200");
  assert.deepEqual(await seen(s), none);
});

test("III → IV: счёт и оплата в августе, исправление −242 в декабре — III никогда, IV 242,00 до зачёта", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-08-20", amount: "1210.00" }]);
  const invoice = await issue(s, "2026-08-10", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  assert.deepEqual(await seen(s), none);
  await rectify(s, invoice.id, "-20000");
  // The freed 242 was written on 21.12: it counts from then, never in III.
  assert.deepEqual(await seen(s), said("242,00", "24200"));
  const next = await issue(s, "2026-12-21", "50000");
  await offset(s, next.id, "24200");
  assert.deepEqual(await seen(s), none);
});

test("поступление 500 в III без счёта: III и IV 500,00; счёт и зачёт в IV — III остаётся, IV и сегодня ничего", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-08-20", amount: "500.00" }]);
  await s.pay("r1", []);
  assert.deepEqual(await seen(s), { ...said("500,00", "50000"), q3: [third("500,00")] });
  const invoice = await issue(s, "2026-12-21", "50000");
  await offset(s, invoice.id, "50000");
  assert.deepEqual(await seen(s), { ...none, q3: [third("500,00")] });
});

test("смена года: оплата 1 500 на счёт 1 210 в ноябре 2026, сегодня 10.05.2027 — у модели 100 за 2026 заметка есть, у цели 130 за 2027 нет", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-11-20", amount: "1500.00" }]);
  const invoice = await issue(s, "2026-11-10", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await s.travel("2027-05-10");
  const target = (await s.call("cashflow.view")).taxTarget;
  assert.deepEqual([target.year, target.incomeMinor, notes(target.notes)], [2027, "0", []]);
  assert.deepEqual(notes((await s.call("irpf.annual", { year: 2026 })).notes), [say("На конец 2026 года", "290,00")]);
  assert.deepEqual(notes((await s.call("spainTax.quarter", { year: 2026, quarter: 4 })).issues), [fourth("290,00")]);
});

test("клиент из США: 1 500 на счёт 1 000 без IVA — 303 молчит, у 130/100 и в сверке 500,00 без слов об IVA", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-12-10", amount: "1500.00" }], american);
  const invoice = await s.issue("2026-12-04", [{ description: "Consulting", minor: "100000", vat: "non_eu" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "100000" }]);
  const tail = "в доходе 130/100 она учтена. Аванс это или возврат клиенту — вопрос бухгалтеру.";
  assert.deepEqual(await seen(s), { q3: [], q4: [], target: [say("На сегодня", "500,00", tail)], annual: [say("На сегодня", "500,00", tail)],
    check: [{ contractId: "deal", currency: "EUR", minor: "50000", domestic: false }], screen: screen("500,00", tail) });
});

test("критерий начисления: в 303 без слов про доход, у 130/100 заметки нет (доход — счета)", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-12-10", amount: "1500.00" }]);
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const invoice = await issue(s, "2026-12-04", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  const tail = "IVA с этой суммы не начислен. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру.";
  assert.deepEqual(await seen(s), { q3: [], q4: [fourth("290,00").replace(vatTail, tail)], target: [], annual: [],
    check: [{ contractId: "deal", currency: "EUR", minor: "29000", domestic: true, accrual: true }], screen: screen("290,00", tail) });
});
