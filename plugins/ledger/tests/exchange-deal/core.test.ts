// The exchange deal's core (small slice 18): the rate over every credit, the expected part's closing rule (window −1…+7
// days, one free operation of the same sum and currency; otherwise a question with the candidates), the month's totals
// with «ожидается». Expected values are the task's literals, written by hand. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PersonalOperation } from "../../src/core/personal/contract.ts";
import { closingCandidates, dealRate, expectedClosing, expectedMonth } from "../../src/core/personal/exchange-deal.ts";

const expected = { account: "acct-b", minor: "83000", currency: "EUR", on: "2026-12-10" };
/** A credit «обмен» by the owner's rule or label before the deal (`exchange`), or one without (a refund, someone else's money). */
const op = (id: string, date: string, minor: string, account = "acct-b", currency = "EUR", exchange = true) => ({ account, id, date, minor, currency, exchange });

test("курс сделки: 150 000,00 RUB к 830,00 + 830,00 EUR — «90,36»; к одной половине — «180,72»", () => {
  assert.equal(dealRate(["-15000000"], ["83000", "83000"]), "90,36");
  assert.equal(dealRate(["-15000000"], ["83000"]), "180,72");
  assert.equal(dealRate(["-10000000", "-5000000"], ["83000", "83000"]), "90,36");
});

test("закрытие ожидаемого: та же сумма через 3 дня — закрыто; 829,50 — вопрос; две по 830,00 — вопрос; +8 — не закрывает", () => {
  const none = new Set<string>();
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-13", "83000")], none, null), { kind: "close", operation: op("s-1", "2026-12-13", "83000") });
  // Window edges: the day before the deal and seven days after it close; two days before and eight after do not.
  assert.equal(expectedClosing(expected, [op("s-1", "2026-12-09", "83000")], none, null).kind, "close");
  assert.equal(expectedClosing(expected, [op("s-1", "2026-12-17", "83000")], none, null).kind, "close");
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-08", "83000")], none, null), { kind: "wait" });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-18", "83000")], none, null), { kind: "wait" });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-13", "82950")], none, null),
    { kind: "question", reason: "different", candidates: [op("s-1", "2026-12-13", "82950")] });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-12", "83000"), op("s-2", "2026-12-14", "83000")], none, null),
    { kind: "question", reason: "several", candidates: [op("s-1", "2026-12-12", "83000"), op("s-2", "2026-12-14", "83000")] });
  // Another account, another currency, a debit, an operation another deal holds: not candidates.
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-13", "83000", "acct-a"), op("s-2", "2026-12-13", "83000", "acct-b", "USD"),
    op("s-3", "2026-12-13", "-83000"), op("s-4", "2026-12-13", "83000")], new Set(["acct-b\u0000s-4"]), null), { kind: "wait" });
  // Nothing in the window and the statement covers it (its last day after the deal's day + 7): the owner's question.
  assert.deepEqual(expectedClosing(expected, [], none, "2026-12-18"), { kind: "question", reason: "missing", candidates: [] });
  assert.deepEqual(expectedClosing(expected, [], none, "2026-12-17"), { kind: "wait" });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-18", "83000")], none, "2026-12-20"), { kind: "question", reason: "missing", candidates: [] });
});

test("месяц: ожидается по региону счёта, в его валюте; другой месяц и закрытое не считаются", () => {
  assert.deepEqual(expectedMonth("2026-12", [{ on: "2026-12-10", minor: "83000", currency: "EUR", region: "ES" },
    { on: "2026-11-30", minor: "10000", currency: "EUR", region: "ES" }, { on: "2026-12-10", minor: "500", currency: "USD", region: "ES" }]),
  { ES: "83000", RU: "0" });
});

test("прогноз: месяц со сделкой и ожиданием — строка обмена «ожидается по выписке <счёт>», а не «среднее − уже обменяно»", async () => {
  const { forecastMonths } = await import("../../src/core/forecast/build.ts");
  const { categoryList } = await import("../../src/core/personal/categories.ts");
  const op = (date: string, minor: string) => ({ account: "acct-a", id: `${date}:${minor}`, date, minor, currency: "EUR", region: "ES" as const,
    sphere: "exchange", category: null });
  // Three earlier months of 900 € each and 830 € already in December.
  const operations = [op("2026-09-10", "90000"), op("2026-10-10", "90000"), op("2026-11-10", "90000"), op("2026-12-11", "83000")];
  const input = { today: "2026-12-12", region: "ES" as const, operations, categories: categoryList([]), mandatoryRefs: new Set<string>(), limits: [],
    mandatory: new Map(), receipts: [], payslips: [] };
  const plain = forecastMonths(input);
  assert.deepEqual([plain[0].exchange?.minor, plain[0].exchange?.sources.map(row => row.label)],
    ["7000", ["Обмен валюты: среднее за 09.2026–11.2026 (пришло − ушло)", "Уже обменяно в этом месяце"]]);
  const expected = forecastMonths({ ...input, exchangeExpected: [{ month: "2026-12", minor: "83000", account: "Banco B Sintético" }] });
  assert.deepEqual(expected[0].exchange, { minor: "83000", byAverage: false,
    sources: [{ label: "Обмен: ожидается по выписке Banco B Sintético", minor: "83000" }] });
  // The next month keeps the average.
  assert.deepEqual([expected[1].exchange?.minor, expected[1].exchange?.byAverage], ["90000", true]);
});

test("проверка, п. 5: «обмен» от сделки — выше правила и подсказки ZenMoney, ниже перевода, сферы владельца, оплаты клиента, зарплаты, расхода Ledger", async () => {
  const { effectiveLabel } = await import("../../src/core/personal/label.ts");
  const base = { minor: "83000", purpose: "personal" as const, transfer: false, clientPayment: false, salary: false, owner: null, rule: null, exchange: true };
  const of = (input: Partial<Parameters<typeof effectiveLabel>[0]>) => { const label = effectiveLabel({ ...base, ...input }); return [label.sphere, label.source]; };
  assert.deepEqual(of({}), ["exchange", "exchange"]);
  assert.deepEqual(of({ rule: { sphere: "personal", category: "groceries", ruleId: "r" } }), ["exchange", "exchange"]);
  assert.deepEqual(of({ hint: "groceries" }), ["exchange", "exchange"]);
  assert.deepEqual(of({ transfer: true }), ["transfer", "transfer"]);
  assert.deepEqual(of({ owner: { sphere: "personal" } }), ["personal", "owner"]);
  assert.deepEqual(of({ clientPayment: true }), ["business", "default"]);
  assert.deepEqual(of({ salary: true }), ["employment", "default"]);
  assert.deepEqual(of({ expense: true }), ["personal", "default"]);
});

test("проверка, п. 1: само закрывает только «обмен» до сделки и единственный такой той же суммы; та же сумма без «обмена» — вопрос", () => {
  const none = new Set<string>();
  const refund = op("s-9", "2026-12-12", "83000", "acct-b", "EUR", false);
  // A refund of a purchase of 830,00 alone: the owner's question, not a closing.
  assert.deepEqual(expectedClosing(expected, [refund], none, null), { kind: "question", reason: "one", candidates: [refund] });
  // Two such: «several».
  const other = op("s-8", "2026-12-14", "83000", "acct-b", "EUR", false);
  assert.deepEqual(expectedClosing(expected, [refund, other], none, null), { kind: "question", reason: "several", candidates: [refund, other] });
  // The statement row «обмен» by the owner's rule closes by itself, even beside a refund of the same sum.
  const exchangeRow = op("s-1", "2026-12-13", "83000");
  assert.deepEqual(expectedClosing(expected, [refund, exchangeRow], none, null), { kind: "close", operation: exchangeRow });
  // Two rows «обмен» of the sum: «several», with both.
  const second = op("s-2", "2026-12-15", "83000");
  assert.deepEqual(expectedClosing(expected, [exchangeRow, second, refund], none, null),
    { kind: "question", reason: "several", candidates: [exchangeRow, second] });
});

test("проверка, п. 3: незакрытое ожидаемое декабря входит в прогноз января своей строкой; средний обмен января — как обычно", async () => {
  const { forecastMonths } = await import("../../src/core/forecast/build.ts");
  const { categoryList } = await import("../../src/core/personal/categories.ts");
  const op = (date: string, minor: string) => ({ account: "acct-a", id: `${date}:${minor}`, date, minor, currency: "EUR", region: "ES" as const,
    sphere: "exchange", category: null });
  // October–December: 900 €, 900 €, 830 € came; nothing yet in January.
  const operations = [op("2026-10-10", "90000"), op("2026-11-10", "90000"), op("2026-12-31", "83000")];
  const built = forecastMonths({ today: "2027-01-20", region: "ES", operations, categories: categoryList([]), mandatoryRefs: new Set<string>(), limits: [],
    mandatory: new Map(), receipts: [], payslips: [],
    exchangeExpected: [{ month: "2026-12", on: "2026-12-30", minor: "83000", account: "Banco B Sintético •• 6789" }] });
  // The average (900 + 900 + 830) / 3 = 876,66…, nothing exchanged in January, and the December deal's expected part.
  assert.deepEqual(built[0].exchange, { minor: "170666", byAverage: true, sources: [
    { label: "Обмен валюты: среднее за 10.2026–12.2026 (пришло − ушло)", minor: "87666" },
    { label: "Обмен: ожидается по выписке Banco B Sintético •• 6789 (сделка 30.12.2026)", minor: "83000" }] });
  // February: the average only.
  assert.deepEqual([built[1].exchange?.minor, built[1].exchange?.sources.length], ["87666", 1]);
});

test("перепроверка 2, п. 2: «другая сумма» — только близкая, не дальше 2 % ожидаемого: для 830,00 — от 813,40 до 846,60", () => {
  const none = new Set<string>();
  const near = (minor: string) => expectedClosing(expected, [op("s-1", "2026-12-13", minor)], none, null);
  for (const minor of ["81340", "84660", "82950"]) assert.deepEqual(near(minor), { kind: "question", reason: "different", candidates: [op("s-1", "2026-12-13", minor)] });
  // A cent further — not a candidate: the expected credit waits (or «missing» once the statement covers the window).
  for (const minor of ["81339", "84661", "50000"]) assert.deepEqual(near(minor), { kind: "wait" });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-13", "50000")], none, "2026-12-20"), { kind: "question", reason: "missing", candidates: [] });
  // Among a far and a close sum only the close one is offered.
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-12", "50000"), op("s-2", "2026-12-13", "84000")], none, null),
    { kind: "question", reason: "different", candidates: [op("s-2", "2026-12-13", "84000")] });
});

test("перепроверка 2, п. 3: оплата клиента, расход Ledger, счёт трудового договора и явная сфера владельца — никогда не кандидаты закрытия", () => {
  // A statement row of 830,00 € on account B, «personal» by default: a candidate (not «обмен», so it never closes by itself).
  const row = (id: string, extra: Partial<PersonalOperation> = {}): PersonalOperation => ({ account: "acct-b", id, date: "2026-12-13", minor: "83000", currency: "EUR", description: "Synthetic",
    accountTitle: "Banco B", region: "ES", sphere: "personal", category: null, reason: null, source: "default", ruleId: null,
    invoice: null, expense: null, subscription: null, ...extra });
  const none = { transfers: new Set<string>(), salary: new Set<string>() };
  const plain = { account: "acct-b", id: "p", date: "2026-12-13", minor: "83000", currency: "EUR", exchange: false };
  assert.deepEqual(closingCandidates([row("p")], none), [plain]);
  // «Обмен» by the owner's rule or label: a candidate that closes by itself.
  assert.deepEqual(closingCandidates([row("p", { sphere: "exchange", source: "rule" })], none), [{ ...plain, exchange: true }]);
  // A client's payment (an invoice reconciled), a Ledger expense, the owner's other sphere: never.
  assert.deepEqual(closingCandidates([row("p", { invoice: { archive: "synthetic", year: 2026, number: 7 } })], none), []);
  assert.deepEqual(closingCandidates([row("p", { expense: { projectId: "synthetic", expenseId: "e-1" } })], none), []);
  assert.deepEqual(closingCandidates([row("p", { source: "owner", sphere: "personal" })], none), []);
  // An operation on an account of an employment settlement — salary: never, whatever its sphere says.
  assert.deepEqual(closingCandidates([row("p")], { transfers: new Set<string>(), salary: new Set(["acct-b"]) }), []);
  // A side of a suggested transfer between the owner's accounts: never.
  assert.deepEqual(closingCandidates([row("p")], { transfers: new Set(["acct-b\u0000p"]), salary: new Set<string>() }), []);
  // Recheck 3 of small slice 18, M28: a row the owner's rule labelled «деятельность» (or employment) — never a candidate.
  assert.deepEqual(closingCandidates([row("p", { sphere: "business", source: "rule" })], none), []);
  assert.deepEqual(closingCandidates([row("p", { sphere: "employment", source: "rule" })], none), []);
});
