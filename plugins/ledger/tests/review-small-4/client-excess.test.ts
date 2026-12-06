// Small slice 4, the parent's rule after its review: there is no telling a real advance from an overpayment any more. One
// thing is said — the client's money beyond what the contract invoiced, in the contract's currency:
// - in 303 of a quarter, at its end, from the events dated by then only (received less invoiced with corrections and voids);
// - next to 130 / 100 and in the settlements check, today.
// A later event never changes an earlier quarter's note; a new invoice that takes the excess ends the note from its quarter
// on; the order of an advance, a correction and a set-off does not matter. The figures stay as they are. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { checkText } from "../../src/ui/settlements/model.ts";
import { settlementStand } from "../settlements/fixture.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Real 1, València" };
const tail = "клиент заплатил на {amount} EUR больше выставленного по договору deal: IVA с этой суммы не начислен, в доходе 130/100 она учтена. "
  + "Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру.";
const say = (when: string, amount: string) => `${when} ${tail.replace("{amount}", amount)}`;
const third = (amount: string) => say("На конец III квартала 2026", amount);
const fourth = (amount: string) => say("На конец IV квартала 2026", amount);
const today = (amount: string) => say("На сегодня", amount);

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function stand(t: Parameters<typeof settlementStand>[0], receipts: { id: string; date: string; amount: string }[]) {
  const made = await settlementStand(t, receipts, "2026-12-21T10:00:00Z");
  await made.call("registry.update", spanish);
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
const box = (quarter: { boxes: { box: string; minor: string }[] }, id: string) => quarter.boxes.find(row => row.box === id)?.minor;
/** Every note of the excess where it is said (and any note of the earlier rules), with the figures it stands beside. */
async function seen(s: Stand) {
  const { call } = s;
  const notes = (rows: string[]) => rows.filter(note => / клиент заплатил на /u.test(note) || note.startsWith("Не учтено: авансы")
    || note.startsWith("Переплата") || note.startsWith("С переплаты"));
  const [q3, q4] = await Promise.all([3, 4].map(quarter => call("spainTax.quarter", { year: 2026, quarter })));
  const target = (await call("cashflow.view")).taxTarget;
  const annual = await call("irpf.annual", { year: 2026 });
  const check = await call("settlements.check");
  return { q3: notes(q3.issues), q4: notes(q4.issues), target: notes(target.notes), annual: notes(annual.notes),
    check: check.clientExcess ?? [], screen: checkText(check).excess ?? null,
    figures: { income: target.incomeMinor, q3: ["07", "09", "27"].map(id => box(q3, id)), q4: ["07", "09", "27"].map(id => box(q4, id)) } };
}
const none = { q3: [], q4: [], target: [], annual: [], check: [], screen: null };
/** Said in IV and today, the same amount. */
const said = (amount: string, minor: string) => ({ q3: [], q4: [fourth(amount)], target: [today(amount)], annual: [today(amount)],
  check: [{ contractId: "deal", currency: "EUR", minor }], screen: `Клиент ${tail.replace("{amount}", amount).slice("клиент ".length)}` });
const notesOnly = ({ figures: _, ...rest }: Awaited<ReturnType<typeof seen>>) => rest;

test("исправление оплаченного счёта (7 744,00 → −54,84): излишек 54,84 в IV квартале и на сегодня; цифры прежние", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-11-20", amount: "7744.00" }]);
  const invoice = await issue(s, "2026-11-10", "640000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await rectify(s, invoice.id, "-4532");
  const view = await seen(s);
  assert.deepEqual(notesOnly(view), said("54,84", "5484"));
  assert.deepEqual(view.figures, { income: "640952", q3: ["0", "0", "0"], q4: ["635468", "133448", "133448"] });
});

test("B: две оплаты 605 + 605, исправление −500 — излишек 605,00", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-11-20", amount: "605.00" }, { id: "r2", date: "2026-11-25", amount: "605.00" }]);
  const invoice = await issue(s, "2026-11-10", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "60500" }]);
  await s.pay("r2", [{ invoiceId: invoice.id, minor: "60500" }]);
  await rectify(s, invoice.id, "-50000");
  const view = await seen(s);
  assert.deepEqual(notesOnly(view), said("605,00", "60500"));
  assert.deepEqual(view.figures, { income: "110500", q3: ["0", "0", "0"], q4: ["50000", "10500", "10500"] });
});

test("аванс при оплате (1 500 на счёт 1 210): та же одна заметка, прежних «нужен счёт на аванс» нет", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-12-10", amount: "1500.00" }]);
  const invoice = await issue(s, "2026-12-04", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  assert.deepEqual(notesOnly(await seen(s)), said("290,00", "29000"));
});

test("H: излишек 242 — новый счёт 605 его забирает; зачёты 100 и 142 ничего не меняют", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-11-20", amount: "1210.00" }]);
  const invoice = await issue(s, "2026-11-10", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await rectify(s, invoice.id, "-20000");
  assert.deepEqual(notesOnly(await seen(s)), said("242,00", "24200"));
  const next = await issue(s, "2026-12-21", "50000");
  assert.deepEqual(notesOnly(await seen(s)), none);
  await offset(s, next.id, "10000");
  await offset(s, next.id, "14200");
  const view = await seen(s);
  assert.deepEqual(notesOnly(view), none);
  assert.deepEqual(view.figures, { income: "104200", q3: ["0", "0", "0"], q4: ["130000", "27300", "27300"] });
});

test("K и порядок событий: «аванс зачтён, потом исправление» и «исправление, потом зачёт» дают одно и то же", async t => {
  // A 1 000 + 210 paid 1 500 (290 beyond it); B 300 + 63; 290 set off against B; A corrected by -200 (-242).
  // Received 1 500, invoiced 1 210 + 363 - 242 = 1 331: 169,00 beyond — in either order.
  const figures: unknown[] = [];
  for (const order of ["зачёт, потом исправление", "исправление, потом зачёт"]) await t.test(order, async step => {
    const s = await stand(step, [{ id: "r1", date: "2026-11-20", amount: "1500.00" }]);
    const first = await issue(s, "2026-11-10", "100000");
    await s.pay("r1", [{ invoiceId: first.id, minor: "121000" }]);
    assert.deepEqual(notesOnly(await seen(s)), said("290,00", "29000"));
    const second = await issue(s, "2026-12-21", "30000");
    // B (363) takes the 290: nothing beyond any more.
    assert.deepEqual(notesOnly(await seen(s)), none);
    if (order.startsWith("зачёт")) {
      await offset(s, second.id, "29000");
      await rectify(s, first.id, "-20000");
    } else {
      await rectify(s, first.id, "-20000");
      await offset(s, second.id, "29000");
    }
    const view = await seen(s);
    assert.deepEqual(notesOnly(view), said("169,00", "16900"));
    figures.push(view.figures);
  });
  assert.deepEqual(figures[0], figures[1]);
});

test("M: 290 при оплате и 242 после исправления — 532,00; новый счёт 605 его забирает, зачёты 100 / 200 / 232 ничего не меняют", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-11-20", amount: "1500.00" }]);
  const invoice = await issue(s, "2026-11-10", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await rectify(s, invoice.id, "-20000");
  assert.deepEqual(notesOnly(await seen(s)), said("532,00", "53200"));
  const next = await issue(s, "2026-12-21", "50000");
  assert.deepEqual(notesOnly(await seen(s)), none);
  for (const minor of ["10000", "20000", "23200"]) {
    await offset(s, next.id, minor);
    assert.deepEqual(notesOnly(await seen(s)), none, minor);
  }
});

test("III → IV: счёт и оплата в III, исправление в IV — в III заметки нет никогда, в IV — пока новый счёт не забрал излишек", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-08-20", amount: "1210.00" }]);
  const invoice = await issue(s, "2026-08-10", "100000");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  assert.deepEqual(notesOnly(await seen(s)), none);
  await rectify(s, invoice.id, "-20000");
  assert.deepEqual(notesOnly(await seen(s)), said("242,00", "24200"));
  const next = await issue(s, "2026-12-21", "50000");
  await offset(s, next.id, "24200");
  const view = await seen(s);
  assert.deepEqual(notesOnly(view), none);
  assert.deepEqual(view.figures, { income: "104200", q3: ["80000", "16800", "16800"], q4: ["50000", "10500", "10500"] });
});

test("поступление в III без счёта: заметка III остаётся после счёта и зачёта в IV, в IV и на сегодня её нет", async t => {
  const s = await stand(t, [{ id: "r1", date: "2026-08-20", amount: "500.00" }]);
  await s.pay("r1", []);
  assert.deepEqual(notesOnly(await seen(s)), { ...said("500,00", "50000"), q3: [third("500,00")] });
  const invoice = await issue(s, "2026-12-21", "50000");
  await offset(s, invoice.id, "50000");
  assert.deepEqual(notesOnly(await seen(s)), { ...none, q3: [third("500,00")] });
});
