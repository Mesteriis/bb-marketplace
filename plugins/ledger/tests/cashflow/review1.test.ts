// Review 1 of the cashflow: one payment counted once, only payments of an accrued 130 count as paid, the turn of the
// year, deductions only from what the owner marked, the deadline of the quarter due now, «не учитывать», empty accounts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashflowInput, CashOperation } from "../../src/core/cashflow/view.ts";
// «Обзор» with the one distribution of tax payments, as `cashflowState` counts it (review 3: no second path).
import { settledView as cashflowView } from "../helpers/settled.ts";

const invoice = { archive: "a", year: 2026, number: 1 };
const normal = { method: "normal" as const, activity: "professional" as const, startsOn: null, source: "Синтетический режим", confirmed: false };
let serial = 0;
const op = (fields: Partial<CashOperation> & Pick<CashOperation, "date" | "minor">): CashOperation => ({
  account: "AUT", id: `r${++serial}`, currency: "EUR", description: "Синтетика", accountTitle: "Банк AUT", region: "ES",
  sphere: "personal", category: null, source: "default", invoice: null, expense: null, subscription: null, ...fields,
});
const tax = (date: string, minor: string, extra: Partial<CashOperation> = {}) =>
  op({ date, minor, description: "Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111", sphere: "business", category: "taxes", ...extra });
const input = (over: Partial<CashflowInput>): CashflowInput => ({
  today: "2026-12-03", accounts: [], balances: [], operations: [], subscriptions: [], upcoming: [], compensations: [],
  archivePayments: [], vat: null, regime: normal, ...over,
});
const view = (over: Partial<CashflowInput>) => cashflowView(input(over));
const taxes = (over: Partial<CashflowInput>) => view(over).spain.envelopes.find(row => row.id === "taxes")!;

test("одна уплата — одна запись: платёж 130 из архива и то же списание «Pago de impuestos» не складываются", () => {
  const target = view({
    operations: [op({ date: "2026-07-10", minor: "1000000", invoice }), tax("2026-10-19", "-200000")],
    archivePayments: [{ id: "p3", model: "130", year: 2026, quarter: 3, paidOn: "2026-10-20", minor: "200000", bank: null }],
  }).taxTarget;
  assert.equal(target.paidMinor, "200000");
  assert.equal(target.otherPaidMinor, "0");
  assert.deepEqual(target.sources.payments.rows.map(row => [row.kind, row.date, row.minor, row.quarter]), [["archive", "2026-10-20", "200000", 3]]);
});

test("авансом 130 считается только списание на сумму начисленного за квартал в окне срока; renta и прочее — отдельной строкой", () => {
  const target = view({
    operations: [
      op({ date: "2026-07-10", minor: "1000000", invoice }),
      // III quarter accrued 2 000 €: paid on time.
      tax("2026-10-19", "-200000"),
      // Renta 2025 in two parts and a payment of another amount in the window: not advances of 130.
      tax("2026-06-30", "-150000"), tax("2026-11-05", "-100000"), tax("2026-10-15", "-33000"),
      // «Не учитывать»: neither paid nor «другие».
      tax("2026-10-16", "-200000", { sphere: "excluded" }),
    ],
  }).taxTarget;
  assert.equal(target.advanceMinor, "200000");
  assert.equal(target.paidMinor, "200000");
  assert.equal(target.dueMinor, "0");
  assert.equal(target.otherPaidMinor, "283000");
  assert.deepEqual(target.sources.payments.rows.map(row => [row.kind, row.date, row.minor, row.quarter]), [
    ["other", "2026-06-30", "150000", null], ["other", "2026-10-15", "33000", null], ["bank", "2026-10-19", "200000", 3],
    ["other", "2026-11-05", "100000", null],
  ]);
  assert.ok(target.notes.includes("Другие налоговые платежи не отнесены к авансам 130: renta, 303 или иное — ждёт бухгалтера."));
  assert.deepEqual(target.quarters.map(row => [row.quarter, row.dueOn, row.accruedMinor, row.paidMinor, row.state]), [
    [1, "2026-04-20", "0", "0", "nothing"], [2, "2026-07-20", "0", "0", "nothing"], [3, "2026-10-20", "200000", "200000", "paid"],
    [4, "2027-02-01", "0", "0", "accruing"],
  ]);
});

test("окно срока: 10 апреля к уплате I квартал со сроком 20.04, месяцев до срока 0", () => {
  const data = { today: "2026-04-10", operations: [op({ date: "2026-02-10", minor: "1000000", invoice })] };
  const result = view(data);
  assert.deepEqual(result.taxTarget.quarter, { form: "130", quarter: 1, year: 2026, from: "2026-01-01", through: "2026-03-31",
    dueOn: "2026-04-20", certainty: "published" });
  const envelope = result.spain.envelopes.find(row => row.id === "taxes")!;
  assert.equal(envelope.minor, "200000");
  assert.deepEqual(envelope.lines.map(row => [row.label, row.minor]), [
    ["К уплате: I квартал 2026, срок 20.04.2026", "200000"], ["Начислено за II квартал на сегодня, срок 20.07.2026", "0"],
    ["IVA не считается: нет данных", null],
  ]);
  assert.deepEqual(result.setAside, { overdueMinor: "0", neededMinor: "200000", reservedMinor: null, monthlyMinor: "200000", months: 0, dueOn: "2026-04-20",
    review: "needs_review" });
});

test("прошедший срок без уплаты — «Не внесено», в конверте вместе с текущим начислением", () => {
  const envelope = taxes({ today: "2026-05-15", operations: [op({ date: "2026-02-10", minor: "1000000", invoice }),
    op({ date: "2026-05-02", minor: "500000", invoice })] });
  assert.equal(envelope.minor, "300000");
  assert.deepEqual(envelope.lines.slice(0, 2).map(row => [row.label, row.minor]), [
    ["Не внесено: I квартал 2026, срок 20.04.2026", "200000"], ["Начислено за II квартал на сегодня, срок 20.07.2026", "100000"],
  ]);
});

test("переход года: до срока IV квартала (01.02.2027, 30.01 — суббота) виден аванс прошлого года; новый год без сравнения — понятная строка", () => {
  const january = view({ today: "2027-01-15", operations: [op({ date: "2026-11-10", minor: "1000000", invoice })] });
  assert.equal(january.taxTarget.year, 2026);
  assert.equal(january.taxTarget.status, "estimated");
  assert.deepEqual(january.spain.envelopes.find(row => row.id === "taxes")!.lines[0], { label: "К уплате: IV квартал 2026, срок 01.02.2027", minor: "200000" });
  assert.equal(january.setAside?.dueOn, "2027-02-01");
  // January and February: the deadline moved to 01.02.
  assert.equal(january.setAside?.months, 1);

  const march = view({ today: "2027-03-01", operations: [op({ date: "2027-02-10", minor: "1000000", invoice: { ...invoice, year: 2027 } })] });
  assert.equal(march.taxTarget.year, 2027);
  assert.equal(march.taxTarget.status, "needs_data");
  assert.equal(march.taxTarget.incomeMinor, "1000000");
  assert.equal(march.taxTarget.advanceMinor, null);
  assert.ok(march.taxTarget.notes.includes("Ставка аванса 2027 — 19 или 20 %: зависит от оборота 2025 года (ст. 101.11 LIRPF), Ledger его не знает — ждёт бухгалтера. Когда gestoría подтвердит, укажите её в «IRPF» → «Решения года»; до того аванс не считается."));
  assert.equal(march.spain.envelopes.find(row => row.id === "taxes")!.minor, null);
});

test("вычеты: расход Ledger, подписка autónomo и ручная разметка или правило; умолчание счёта autónomo — нет", () => {
  const target = view({
    operations: [
      op({ date: "2026-07-10", minor: "1000000", invoice }),
      op({ date: "2026-07-11", minor: "-1000", sphere: "business", source: "default", description: "Кафе по умолчанию" }),
      op({ date: "2026-07-12", minor: "-2000", sphere: "business", source: "owner", description: "Отмечено владельцем" }),
      op({ date: "2026-07-13", minor: "-3000", sphere: "business", source: "rule", description: "По правилу" }),
      op({ date: "2026-07-14", minor: "-4000", sphere: "business", source: "default", expense: { projectId: "p", expenseId: "e" } }),
      op({ date: "2026-07-15", minor: "-5000", sphere: "personal", subscription: { id: "ai", title: "ИИ" } }),
    ],
    subscriptions: [{ id: "ai", title: "ИИ", region: "ES", currency: "EUR", sphere: "business", category: null, reimbursedBy: null }],
  }).taxTarget;
  assert.equal(target.expensesMinor, "14000");
  assert.deepEqual(target.sources.expenses.rows.map(row => [row.minor, row.reason]),
    [["2000", "business"], ["3000", "business"], ["4000", "expense"], ["5000", "subscription"]]);
});

test("годовая декларация: строка про доход из России", () => {
  assert.ok(view({}).taxTarget.notes.includes("Годовая декларация 2026: по решению владельца от 06.12.2026 доход из России в испанских расчётах не учитывается."));
});

test("«Свободно» помечено «не все счета»; кредитка Испании вычитается с пояснением; без счетов — отложено неизвестно", () => {
  const accounts = [
    { id: "AUT", title: "BBVA", country: "ES", kind: "current" as const, purpose: "business" as const, currencies: ["EUR"], archived: false },
    { id: "CARD", title: "Карта", country: "ES", kind: "credit" as const, purpose: "personal" as const, currencies: ["EUR"], archived: false },
    { id: "NOBAL", title: "Без выписки", country: "ES", kind: "current" as const, purpose: "personal" as const, currencies: ["EUR"], archived: false },
  ];
  const result = view({ accounts, balances: [
    { account: "AUT", currency: "EUR", product: "main", on: "2026-12-02", minor: "100000" },
    { account: "CARD", currency: "EUR", product: "card", on: "2026-12-02", minor: "-20000" },
  ] });
  const find = (id: string) => result.spain.envelopes.find(row => row.id === id)!;
  assert.equal(find("accounts").minor, "80000");
  assert.ok(find("accounts").note.includes("Долг по кредитке — со знаком минус, уже вычтен."));
  assert.equal(find("free").minor, "80000");
  assert.ok(find("free").note.startsWith("Не все счета: у части нет выписки."));
  assert.equal(view({ operations: [op({ date: "2026-07-10", minor: "1000000", invoice })] }).setAside?.reservedMinor, null);
});
