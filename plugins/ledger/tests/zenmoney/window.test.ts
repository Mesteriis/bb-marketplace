// Small slice 13, item 2: ZenMoney keeps the day of the purchase, the bank's statement the day of the posting. A statement
// row is a candidate from one day before to seven days after the ZenMoney day; a sure pair as before (alike descriptions
// and the only one on both sides, or an equal group pair by pair in date order); a nearer pair wins over a farther one.
// Literals at the edges; synthetic payees.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairStatements, similarDescription } from "../../src/core/zenmoney/match.ts";
import { planTransaction, type PlanContext } from "../../src/core/zenmoney/plan.ts";

const zm = (key: string, date: string, minor = "-1250", text = "Mercadona") => ({ key, date, minor, currency: "EUR", text });
const row = (id: string, date: string, minor = "-1250", description = "MERCADONA SINTESIS · Pago con tarjeta") =>
  ({ id, date, minor, currency: "EUR", description });
const result = (value: ReturnType<typeof pairStatements>) => ({ pairs: Object.fromEntries(value.pairs), doubts: Object.fromEntries(value.doubts) });

test("окно: +7 дней — пара, +8 — нет; −1 — пара, −2 — нет", () => {
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("r", "2026-11-10")])), { pairs: { a: "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("r", "2026-11-11")])), { pairs: {}, doubts: {} });
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("r", "2026-11-02")])), { pairs: { a: "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("r", "2026-11-01")])), { pairs: {}, doubts: {} });
});

test("две одинаковые покупки в разные дни и две проводки позже — попарно по порядку дат", () => {
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03"), zm("b", "2026-11-05")], [row("r2", "2026-11-08"), row("r1", "2026-11-05")])),
    { pairs: { a: "r1", b: "r2" }, doubts: {} });
});

test("одна проводка на две покупки — ближняя покупка берёт её, дальняя — вопрос с этой строкой", () => {
  // Review 1 of small slice 13 (pairs in date order, the least days apart): was a question for both.
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03"), zm("b", "2026-11-04")], [row("r", "2026-11-05")])),
    { pairs: { b: "r" }, doubts: { a: ["r"] } });
});

test("ближняя пара предпочтительнее дальней: проводки через 2 и через 6 дней — берётся ближняя, дальняя свободна", () => {
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("near", "2026-11-05"), row("far", "2026-11-09")])),
    { pairs: { a: "near" }, doubts: {} });
});

// Item 4: a transfer between the owner's accounts or an operation without a payee has no description to compare. A sure
// pair is the only candidate on both sides within 0…+1 day with the same sum; otherwise a question.
test("перевод между своими счетами и безымянная: единственный кандидат того же дня — связь; два кандидата — вопрос", () => {
  const transfer = { key: "t1:out", date: "2026-11-03", minor: "-50000", currency: "EUR", text: "" };
  const traspaso = (id: string, date: string) => ({ id, date, minor: "-50000", currency: "EUR", description: "Traspaso a cuenta · Titular Sintético" });
  // Was: a doubt — «Перевод ZenMoney» and «Traspaso a cuenta» are never alike.
  assert.deepEqual(result(pairStatements([transfer], [traspaso("r", "2026-11-03")])), { pairs: { "t1:out": "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([transfer], [traspaso("r", "2026-11-04")])), { pairs: { "t1:out": "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([transfer], [traspaso("r1", "2026-11-03"), traspaso("r2", "2026-11-04")])),
    { pairs: {}, doubts: { "t1:out": ["r1", "r2"] } });
  // Third pass: a transfer side takes the posting window −1…+7 (was: two days later — a question).
  assert.deepEqual(result(pairStatements([transfer], [traspaso("r", "2026-11-05")])), { pairs: { "t1:out": "r" }, doubts: {} });
  const nameless = { key: "n1", date: "2026-11-10", minor: "20000", currency: "EUR", text: "" };
  const cash = (id: string) => ({ id, date: "2026-11-10", minor: "20000", currency: "EUR", description: "Ingreso en efectivo · Oficina 0001" });
  assert.deepEqual(result(pairStatements([nameless], [cash("c")])), { pairs: { n1: "c" }, doubts: {} });
  // Two nameless operations of the same day and sum, two rows: not paired by order — a question.
  assert.deepEqual(result(pairStatements([nameless, { ...nameless, key: "n2" }], [cash("c1"), cash("c2")])),
    { pairs: {}, doubts: { n1: ["c1", "c2"], n2: ["c1", "c2"] } });
});

// Coordinator's probe, class 1: ZenMoney names an operation by its comment too. The text compared with the statement is
// everything that names it — payee, original payee, comment; an operation is nameless only without any of them.
test("проба, класс 1: комментарий называет операцию — приход без получателя (+3 дня) и перевод от человека (день 0) связываются", () => {
  const context: PlanContext = { instruments: new Map([[3, "EUR"]]), accounts: new Map([["zm-bbva", { type: "ccard", instrument: 3 }]]),
    mapping: new Map([["zm-bbva", "acct-bbva"]]) };
  const tx = { id: "11111111-1111-4111-8111-111111111111", changed: 1, deleted: false, hold: null, date: "2026-11-08", income: 3, outcome: 0,
    incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3, tag: null, payee: null, originalPayee: null,
    comment: "BONIFICACION PACK VIAJES", opIncome: null, opIncomeInstrument: null, opOutcome: null, opOutcomeInstrument: null };
  const side = (plan: ReturnType<typeof planTransaction>) => {
    assert.equal(plan.kind, "ops");
    const op = (plan as { ops: { key: string; date: string; minor: string; currency: string; match: string }[] }).ops[0]!;
    return { key: op.key, date: op.date, minor: op.minor, currency: op.currency, text: op.match };
  };
  const bonus = side(planTransaction(tx, context));
  assert.deepEqual(result(pairStatements([bonus], [{ id: "b", date: "2026-11-11", minor: "300", currency: "EUR",
    description: "Abono bonificación pack viajes · Otros · BONIFICACION PACK VIAJES" }])), { pairs: { [tx.id]: "b" }, doubts: {} });
  const family = side(planTransaction({ ...tx, date: "2026-11-20", income: 310, payee: "Ivan Ejemplo", originalPayee: "IVAN EJEMPLO",
    comment: "ayuda familiar" }, context));
  assert.deepEqual(result(pairStatements([family], [{ id: "f", date: "2026-11-20", minor: "31000", currency: "EUR",
    description: "Transferencia recibida · Ayuda familiar · ayuda familiar" }])), { pairs: { [tx.id]: "f" }, doubts: {} });
});

// Coordinator's probe, class 2: a name of a kind word and a number («SUPER 19») has no name word to share; a name the
// statement's description holds whole (case and spaces aside, five signs at least, on word edges) is alike.
test("проба, класс 2: название целиком в описании выписки — похоже; «SUPER 191», «SUPER 9» и короткое «BAR» — нет", () => {
  const row = "Super 19 · Pago con tarjeta · •• 0000 SUPER 19 VILASSA";
  assert.equal(similarDescription("SUPER 19 · SUPER 19", row), true);
  assert.equal(similarDescription("SUPER 19", "Pago con tarjeta · •• 0000 SUPER 191 VILASSA"), false);
  assert.equal(similarDescription("SUPER 19", "Pago con tarjeta · •• 0000 SUPER 9 VILASSA"), false);
  assert.equal(similarDescription("BAR", "Pago con tarjeta · BAR"), false);
  assert.equal(similarDescription("super   19", "SUPER 19 VILASSA"), true);
});

// Coordinator's probe, class 3 (third pass): the card cannot be told from ZenMoney's data (the owner's card sits on a
// «checking» account). A transfer side between own accounts takes the purchases' posting window −1…+7 with the single
// candidate on both sides in the whole window; a nameless operation that is no transfer keeps 0…+1.
test("проба, класс 3: сторона перевода — окно −1…+7 при единственном кандидате; +8 — нет; два кандидата — вопрос; безымянная не-перевод — 0…+1", () => {
  const topUp = { key: "t1:out", date: "2026-11-05", minor: "-2000", currency: "EUR", text: "Google Pay Top-Up" };
  const paid = (id: string, date: string) => ({ id, date, minor: "-2000", currency: "EUR", description: "Revolut · Pago con tarjeta" });
  // Was (second pass): a doubt — the card was told by ZenMoney's «ccard» only.
  assert.deepEqual(result(pairStatements([topUp], [paid("c", "2026-11-07")])), { pairs: { "t1:out": "c" }, doubts: {} });
  assert.deepEqual(result(pairStatements([topUp], [paid("c", "2026-11-04")])), { pairs: { "t1:out": "c" }, doubts: {} });
  assert.deepEqual(result(pairStatements([topUp], [paid("c", "2026-11-13")])), { pairs: {}, doubts: {} });
  assert.deepEqual(result(pairStatements([topUp], [paid("c1", "2026-11-05"), paid("c2", "2026-11-09")])),
    { pairs: {}, doubts: { "t1:out": ["c1", "c2"] } });
  const nameless = { key: "n1", date: "2026-11-05", minor: "-2000", currency: "EUR", text: "" };
  assert.deepEqual(result(pairStatements([nameless], [paid("c", "2026-11-07")])), { pairs: {}, doubts: { n1: ["c"] } });
});

// Third pass, item 2: two operations of one sum on one day of one account — a named one whose name stands whole in one of
// two statement rows, and a nameless one. The named one takes its row; the nameless one is left one candidate 0…+1 — a pair.
test("именованная и безымянная одной суммы в один день: именованная берёт свою строку, безымянной остаётся единственная — связь", () => {
  const named = { key: "s", date: "2026-11-10", minor: "-1500", currency: "EUR", text: "SUPER 19" };
  const nameless = { key: "n", date: "2026-11-10", minor: "-1500", currency: "EUR", text: "" };
  const rows = [{ id: "r1", date: "2026-11-10", minor: "-1500", currency: "EUR", description: "Super 19 · Pago con tarjeta · SUPER 19 VILASSA" },
    { id: "r2", date: "2026-11-10", minor: "-1500", currency: "EUR", description: "Reintegro cajero · Oficina 0001" }];
  // Was: both a doubt.
  assert.deepEqual(result(pairStatements([nameless, named], rows)), { pairs: { s: "r1", n: "r2" }, doubts: {} });
});

// Review 1, finding 3: a name of numbers, dates and payment words only names nothing — never alike whole, and nameless
// for pairing (0…+1 with the single candidate). The reviewer's nine examples; «SUPER 19», a comment, a name after «Bizum».
test("проверка 1, п. 3: числа, даты и платёжные слова не называют операцию; «SUPER 19», комментарий и имя — называют", () => {
  for (const [name, row] of [["PAGO 2026", "PAGO 2026 RECIBO LUZ"], ["TRANSFERENCIA 12", "TRANSFERENCIA 12 · Cuenta"], ["12345", "Recibo 12345"],
    ["2026-11-05", "Cargo 2026-11-05"], ["05.11", "Compra 05.11"], ["COMPRA", "COMPRA TARJ. KIOSKO"], ["Recibo", "Recibo luz"],
    ["Bizum", "Bizum enviado · Bizum"], ["Pago con tarjeta", "Mercadona · Pago con tarjeta"]] as const) {
    assert.equal(similarDescription(name, row), false, name);
  }
  assert.equal(similarDescription("SUPER 19", "Super 19 · Pago con tarjeta · SUPER 19 VILASSA"), true);
  assert.equal(similarDescription("BONIFICACION PACK VIAJES", "Abono bonificación pack viajes · Otros · BONIFICACION PACK VIAJES"), true);
  assert.equal(similarDescription("Bizum Ivan Ejemplo", "Bizum recibido · Ivan Ejemplo"), true);
  // «Bizum» in the comment alone: nameless — a single row of the same sum three days later is a question, not a pair.
  const bizum = { key: "b", date: "2026-11-05", minor: "2500", currency: "EUR", text: "Bizum" };
  assert.deepEqual(result(pairStatements([bizum], [{ id: "r", date: "2026-11-08", minor: "2500", currency: "EUR", description: "Bizum recibido" }])),
    { pairs: {}, doubts: { b: ["r"] } });
});

// Review 1, finding 4: in a run of equal payments pairs keep the order of dates (an earlier purchase — an earlier posting),
// and an operation with a row of its sum and currency in its window is a question «дубль?» with that row, never left
// unasked (where the statement covers the day it would be «в выписке нет», and «Создать» would make a duplicate).
test("проверка 1, п. 4: серия — три покупки и три проводки +2: три связи; три покупки и две проводки: две связи и вопрос с занятой строкой", () => {
  const buy = (key: string, date: string) => ({ key, date, minor: "-240", currency: "EUR", text: "TMB" });
  const post = (id: string, date: string) => ({ id, date, minor: "-240", currency: "EUR", description: "TMB Metro Barcelona" });
  assert.deepEqual(result(pairStatements([buy("z1", "2026-11-01"), buy("z2", "2026-11-02"), buy("z3", "2026-11-03")],
    [post("r1", "2026-11-03"), post("r2", "2026-11-04"), post("r3", "2026-11-05")])), { pairs: { z1: "r1", z2: "r2", z3: "r3" }, doubts: {} });
  // Was: «z3 → r3 the same day» took the first purchase's posting; the first purchase was left without a question.
  assert.deepEqual(result(pairStatements([buy("z1", "2026-11-01"), buy("z2", "2026-11-02"), buy("z3", "2026-11-03")],
    [post("r3", "2026-11-03"), post("r4", "2026-11-04")])), { pairs: { z2: "r3", z3: "r4" }, doubts: { z1: ["r3", "r4"] } });
});
