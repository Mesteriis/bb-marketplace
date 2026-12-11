import assert from "node:assert/strict";
import { test } from "node:test";
import { minorOf } from "../../src/core/zenmoney/money.ts";
import { authorizeUrl, diffRequest, diffResponse, refreshForm, tokenForm, tokenResponse } from "../../src/core/zenmoney/api.ts";
import { planTransaction, type PlanContext } from "../../src/core/zenmoney/plan.ts";
import { lastDigits, statementCandidates, suggestAccount } from "../../src/core/zenmoney/match.ts";
import { tagCategories } from "../../src/core/zenmoney/tags.ts";
import { effectiveLabel } from "../../src/core/personal/label.ts";

test("деньги: Double → минорные единицы без двоичных ошибок", () => {
  assert.equal(minorOf(0.1 + 0.2, "EUR"), "30");
  assert.equal(minorOf(1234.565, "EUR"), "123457");
  assert.equal(minorOf(1234.565, "RUB"), "123457");
  assert.equal(minorOf(1e-7, "USD"), "0");
  assert.equal(minorOf(0.005, "USD"), "1");
  assert.equal(minorOf(0.004999, "USD"), "0");
  assert.equal(minorOf(19.99, "USD"), "1999");
  assert.equal(minorOf(1500, "JPY"), "1500");
  assert.equal(minorOf(1500.5, "JPY"), "1501");
  assert.equal(minorOf(1500.49, "JPY"), "1500");
  assert.equal(minorOf(1.2345, "KWD"), "1235");
  assert.equal(minorOf(1e21, "EUR"), "100000000000000000000000");
  assert.equal(minorOf(-2.5, "EUR"), "-250");
  assert.throws(() => minorOf(Number.NaN, "EUR"), /сумма/u);
});

test("API: тело diff — только метки времени", () => {
  assert.deepEqual(diffRequest(0, 1_796_300_000_123), { currentClientTimestamp: 1_796_300_000, serverTimestamp: 0 });
  assert.deepEqual(diffRequest(1_796_000_000, 1_796_300_000_999), { currentClientTimestamp: 1_796_300_000, serverTimestamp: 1_796_000_000 });
});

test("API: адрес authorize и формы токена", () => {
  assert.equal(authorizeUrl({ clientId: "app-1", redirectUri: "http://127.0.0.1:38886/api/v1/plugins/makosh-ledger/http/zenmoney/callback", state: "s_1" }),
    "https://api.zenmoney.ru/oauth2/authorize/?response_type=code&client_id=app-1&redirect_uri=http%3A%2F%2F127.0.0.1%3A38886%2Fapi%2Fv1%2Fplugins%2Fmakosh-ledger%2Fhttp%2Fzenmoney%2Fcallback&state=s_1");
  assert.equal(tokenForm({ clientId: "app-1", clientSecret: "sec ret", code: "C0DE", redirectUri: "http://x/cb" }),
    "grant_type=authorization_code&client_id=app-1&client_secret=sec+ret&code=C0DE&redirect_uri=http%3A%2F%2Fx%2Fcb");
  assert.equal(refreshForm({ clientId: "app-1", clientSecret: "s", refreshToken: "R1" }),
    "grant_type=refresh_token&client_id=app-1&client_secret=s&refresh_token=R1");
  assert.deepEqual(tokenResponse.parse({ access_token: "A", token_type: "bearer", expires_in: 86400, refresh_token: "R" }),
    { access_token: "A", token_type: "bearer", expires_in: 86400, refresh_token: "R" });
  assert.equal(tokenResponse.safeParse({ token_type: "bearer", expires_in: 86400 }).success, false);
});

test("API: схема ответа diff принимает лишние поля и отклоняет неверные типы", () => {
  const parsed = diffResponse.parse({
    serverTimestamp: 1_796_000_000, merchant: [], user: [{ id: 1 }],
    instrument: [{ id: 3, changed: 1, title: "Евро", shortTitle: "EUR", symbol: "€", rate: 100 }],
    account: [{ id: "a1", changed: 1, user: 1, instrument: 3, type: "ccard", title: "BBVA 1332", syncID: ["1332"], balance: 10.5, archive: false, inBalance: true }],
    tag: [{ id: "t1", changed: 1, user: 1, title: "Продукты", parent: null }],
    transaction: [], deletion: [{ id: "x", object: "transaction", stamp: 1, user: 1 }],
  });
  assert.equal(parsed.serverTimestamp, 1_796_000_000);
  assert.equal(parsed.account?.[0].syncID?.[0], "1332");
  assert.equal(diffResponse.safeParse({ serverTimestamp: "1" }).success, false);
  assert.equal(diffResponse.safeParse({ serverTimestamp: 1, transaction: [{ id: "t" }] }).success, false);
});

const context: PlanContext = {
  instruments: new Map([[3, "EUR"], [2, "RUB"], [1, "USD"]]),
  accounts: new Map([["zm-bbva", { type: "ccard", instrument: 3 }], ["zm-rev", { type: "checking", instrument: 3 }],
    ["zm-cash", { type: "cash", instrument: 3 }], ["zm-rub", { type: "ccard", instrument: 2 }]]),
  mapping: new Map([["zm-bbva", "acct-bbva"], ["zm-rev", "acct-rev"], ["zm-rub", "acct-tb"]]),
};
const base = {
  id: "11111111-1111-4111-8111-111111111111", changed: 1, deleted: false, hold: null, date: "2026-11-03",
  income: 0, outcome: 12.5, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3,
  tag: ["t1"], payee: "Mercadona", originalPayee: "MERCADONA SINTESIS", comment: null,
  opIncome: null, opIncomeInstrument: null, opOutcome: null, opOutcomeInstrument: null,
};

test("план: расход, доход, перевод, hold, удаление, валюта операции", () => {
  assert.deepEqual(planTransaction(base, context), { kind: "ops", ops: [{
    key: base.id, account: "acct-bbva", id: `zm:${base.id}`, date: "2026-11-03", minor: "-1250", currency: "EUR",
    description: "Mercadona", tags: ["t1"], zmAccount: "zm-bbva", match: "Mercadona · MERCADONA SINTESIS",
  }] });
  const income = { ...base, income: 1500, outcome: 0, payee: null, originalPayee: "Nómina", comment: "ноябрь" };
  const planned = planTransaction(income, context);
  assert.equal(planned.kind === "ops" && planned.ops[0].minor, "150000");
  assert.deepEqual(planTransaction({ ...income, payee: null }, context),
    { kind: "ops", ops: [{ key: base.id, account: "acct-bbva", id: `zm:${base.id}`, date: "2026-11-03", minor: "150000", currency: "EUR",
      // Small slice 13: the comment names the operation too (was «Nómina»).
      description: "Nómina · ноябрь", tags: ["t1"], zmAccount: "zm-bbva", match: "Nómina · ноябрь" }] });
  const transfer = { ...base, income: 100, outcome: 100, incomeAccount: "zm-rev", tag: null, payee: null, originalPayee: null };
  assert.deepEqual(planTransaction(transfer, context), { kind: "ops", ops: [
    { key: `${base.id}:out`, account: "acct-bbva", id: `zm:${base.id}:out`, date: "2026-11-03", minor: "-10000", currency: "EUR",
      description: "Перевод ZenMoney", tags: [], zmAccount: "zm-bbva", match: "" },
    { key: `${base.id}:in`, account: "acct-rev", id: `zm:${base.id}:in`, date: "2026-11-03", minor: "10000", currency: "EUR",
      description: "Перевод ZenMoney", tags: [], zmAccount: "zm-rev", match: "" },
  ] });
  // A transfer to cash: only the mapped side.
  const toCash = planTransaction({ ...transfer, incomeAccount: "zm-cash" }, context);
  assert.deepEqual(toCash.kind === "ops" && toCash.ops.map(row => [row.id, row.minor]), [[`zm:${base.id}:out`, "-10000"]]);
  assert.deepEqual(planTransaction({ ...base, hold: true }, context), { kind: "hold" });
  assert.deepEqual(planTransaction({ ...base, deleted: true }, context), { kind: "ops", ops: [] });
  assert.deepEqual(planTransaction({ ...base, incomeAccount: "zm-cash", outcomeAccount: "zm-cash" }, context), { kind: "ops", ops: [] });
  assert.equal(planTransaction({ ...base, outcomeInstrument: 99, incomeInstrument: 99 }, context).kind, "problem");
  // 10 $ paid from the rouble card: the sum is the account's, the original goes into the description.
  const foreign = planTransaction({ ...base, incomeAccount: "zm-rub", outcomeAccount: "zm-rub", incomeInstrument: 2, outcomeInstrument: 2,
    outcome: 950.25, opOutcome: 10, opOutcomeInstrument: 1, payee: "Shop", comment: "карта 4111 1111 1111 1111" }, context);
  assert.deepEqual(foreign.kind === "ops" && foreign.ops.map(row => [row.minor, row.currency, row.description]),
    [["-95025", "RUB", "Shop · карта •• 1111 · 10.00 USD"]]);
});

test("дубли: кандидаты той же суммы и валюты, от дня раньше до недели позже (срез 13), ближайшие первыми", () => {
  const rows = [
    { id: "s4", date: "2026-11-05", minor: "-1250", currency: "EUR" },
    { id: "s1", date: "2026-11-03", minor: "-1250", currency: "EUR" },
    { id: "s2", date: "2026-11-02", minor: "-1250", currency: "EUR" },
    { id: "s3", date: "2026-11-03", minor: "-1250", currency: "USD" },
    { id: "s5", date: "2026-11-04", minor: "-1251", currency: "EUR" },
  ];
  // Was ["s1", "s2"]: «s4» two days later is a posting within the window now.
  assert.deepEqual(statementCandidates({ date: "2026-11-03", minor: "-1250", currency: "EUR" }, rows).map(row => row.id), ["s1", "s2", "s4"]);
  assert.deepEqual(statementCandidates({ date: "2026-12-31", minor: "-1250", currency: "EUR" }, rows), []);
});

test("счета: подсказка по валюте и последним цифрам, наличные не подсказываются", () => {
  assert.deepEqual(lastDigits({ title: "BBVA Visa *1332", syncID: ["4321", "card 5559"] }), ["4321", "5559", "1332"]);
  const ledger = [
    { id: "acct-bbva", bank: "BBVA", mask: "•• 1332", currencies: ["EUR"], closed: false },
    { id: "acct-rev", bank: "Revolut", mask: "•• 8901", currencies: ["EUR", "USD"], closed: false },
    { id: "acct-tb", bank: "Т-Банк", mask: "•• 4321", currencies: ["RUB"], closed: false },
    { id: "acct-old", bank: "BBVA", mask: "•• 7777", currencies: ["EUR"], closed: true },
  ];
  assert.equal(suggestAccount({ type: "ccard", currency: "EUR", title: "Карта", syncID: ["1332"] }, ledger), "acct-bbva");
  assert.equal(suggestAccount({ type: "checking", currency: "USD", title: "Revolut USD", syncID: null }, ledger), "acct-rev");
  assert.equal(suggestAccount({ type: "ccard", currency: "RUB", title: "Т-Банк 4321", syncID: null }, ledger), "acct-tb");
  assert.equal(suggestAccount({ type: "ccard", currency: "EUR", title: "BBVA 7777", syncID: null }, ledger), null);
  assert.equal(suggestAccount({ type: "cash", currency: "EUR", title: "Кошелёк 1332", syncID: ["1332"] }, ledger), null);
  assert.equal(suggestAccount({ type: "ccard", currency: "GBP", title: "x", syncID: ["1332"] }, ledger), null);
});

test("теги: владелец, затем совпадение названия без учёта регистра", () => {
  const categories = [
    { id: "groceries", name: "Продукты", type: "expense" as const, hidden: false },
    { id: "cafe", name: "Кафе и рестораны", type: "expense" as const, hidden: false },
    { id: "gifts", name: "Подарки и помощь", type: "expense" as const, hidden: true },
  ];
  const tags = [{ id: "t1", title: "продукты" }, { id: "t2", title: "Кафе" }, { id: "t3", title: "Подарки и помощь" }, { id: "t4", title: "Авто" }];
  assert.deepEqual(tagCategories(tags, new Map([["t2", "cafe"], ["t4", null]]), categories), new Map([
    ["t1", { category: "groceries", source: "name" }], ["t2", { category: "cafe", source: "owner" }],
    ["t3", { category: null, source: "name" }], ["t4", { category: null, source: "owner" }],
  ]));
});

test("разметка: подсказка ZenMoney ниже правила и ручной разметки, выше умолчания", () => {
  const common = { minor: "-1250", purpose: "personal" as const, transfer: false, clientPayment: false, salary: false };
  assert.deepEqual(effectiveLabel({ ...common, owner: null, rule: null, hint: "groceries" }),
    { sphere: "personal", category: "groceries", reason: null, source: "zenmoney" });
  assert.deepEqual(effectiveLabel({ ...common, owner: null, rule: { sphere: null, category: "cafe", ruleId: "r" }, hint: "groceries" }),
    { sphere: "personal", category: "cafe", reason: null, source: "rule" });
  assert.deepEqual(effectiveLabel({ ...common, owner: { category: "transport" }, rule: null, hint: "groceries" }),
    { sphere: "personal", category: "transport", reason: null, source: "owner" });
  // The owner set only the sphere: the hint still names the category, the source is the owner.
  assert.deepEqual(effectiveLabel({ ...common, owner: { sphere: "business" }, rule: null, hint: "groceries" }),
    { sphere: "business", category: "groceries", reason: null, source: "owner" });
  assert.deepEqual(effectiveLabel({ ...common, transfer: true, owner: null, rule: null, hint: "groceries" }),
    { sphere: "transfer", category: null, reason: null, source: "transfer" });
  assert.deepEqual(effectiveLabel({ ...common, owner: null, rule: null }),
    { sphere: "personal", category: null, reason: null, source: "default" });
});

// Review 1: the description takes part in matching; pairs are chosen for the whole batch, not by row order.
import { pairStatements, similarDescription } from "../../src/core/zenmoney/match.ts";
import { parseDiff } from "../../src/core/zenmoney/api.ts";

test("ревью 1: похожее описание — общие слова получателя без служебных", () => {
  assert.equal(similarDescription("Mercadona MERCADONA SINTESIS", "MERCADONA SINTESIS"), true);
  assert.equal(similarDescription("Mercadona", "Compra tarjeta MERCADONA 1234"), true);
  // Review 3: a category word alone («кафе») does not make two places alike.
  assert.equal(similarDescription("Café", "Café uno"), false);
  assert.equal(similarDescription("Café Central", "CAFE CENTRAL MADRID"), true);
  assert.equal(similarDescription("Netflix", "SPOTIFY P3A1"), false);
  assert.equal(similarDescription("Compra tarjeta Netflix.com", "COMPRA TARJETA SPOTIFY"), false);
  assert.equal(similarDescription("", "SPOTIFY"), false);
  assert.equal(similarDescription("Пятёрочка", "PYATEROCHKA"), true);
  assert.equal(similarDescription("Пятёрочка 1234", "Оплата: ПЯТЕРОЧКА"), true);
});

const op = (key: string, date: string, text: string, minor = "-350") => ({ key, date, minor, currency: "EUR", text });
const row = (id: string, date: string, description: string, minor = "-350") => ({ id, date, minor, currency: "EUR", description });

test("ревью 1: пары по всей выписке — VENDING/MERCADONA в любом порядке", () => {
  const zm = [op("z1", "2026-11-03", "Mercadona")];
  const expected = { pairs: new Map([["z1", "m"]]), doubts: new Map() };
  assert.deepEqual(pairStatements(zm, [row("v", "2026-11-04", "VENDING"), row("m", "2026-11-03", "MERCADONA")]), expected);
  assert.deepEqual(pairStatements(zm, [row("m", "2026-11-03", "MERCADONA"), row("v", "2026-11-04", "VENDING")]), expected);
});

test("ревью 1: без похожего описания — сомнение; две операции на одну строку — сомнение", () => {
  // Review 2: a day apart with unlike descriptions is a doubt too, not a silent second operation.
  assert.deepEqual(pairStatements([op("n", "2026-11-03", "Netflix", "-999")], [row("s", "2026-11-04", "SPOTIFY", "-999")]),
    { pairs: new Map(), doubts: new Map([["n", ["s"]]]) });
  assert.deepEqual(pairStatements([op("n", "2026-11-03", "Netflix", "-999")], [row("s", "2026-11-03", "SPOTIFY", "-999")]),
    { pairs: new Map(), doubts: new Map([["n", ["s"]]]) });
  // Two ZenMoney payments for one statement row: neither is linked by itself.
  assert.deepEqual(pairStatements([op("a", "2026-11-03", "Mercadona"), op("b", "2026-11-03", "Mercadona")],
    [row("m", "2026-11-03", "MERCADONA")]), { pairs: new Map(), doubts: new Map([["a", ["m"]], ["b", ["m"]]]) });
  // One ZenMoney payment and two similar rows: a doubt with both.
  assert.deepEqual(pairStatements([op("a", "2026-11-03", "Café")], [row("c2", "2026-11-03", "Café dos"), row("c1", "2026-11-03", "Café uno")]),
    { pairs: new Map(), doubts: new Map([["a", ["c1", "c2"]]]) });
});

test("ревью 1: негодная запись ответа пропускается с причиной, остальное читается", () => {
  const good = { id: "t-ok", changed: 1, deleted: false, date: "2026-11-03", income: 0, outcome: 1, incomeAccount: "a", outcomeAccount: "a",
    incomeInstrument: 3, outcomeInstrument: 3 };
  const parsed = parseDiff({
    serverTimestamp: 1_796_000_100,
    instrument: [{ id: 3, shortTitle: "EUR" }, { id: 9001, shortTitle: "USDT" }, { id: "x" }],
    account: [{ id: "a", title: "BBVA", type: "ccard", instrument: 3 }],
    transaction: [good, { ...good, id: "t-neg", outcome: -5 }, { ...good, id: "t-date", date: "2026-02-30" },
      { ...good, id: "t-big", outcome: 1e13 }],
    deletion: [{ id: "t-old", object: "transaction", stamp: 1, user: 1 }],
  });
  assert.ok(parsed);
  assert.deepEqual(parsed.diff.instrument, [{ id: 3, shortTitle: "EUR" }, { id: 9001, shortTitle: "USDT" }]);
  assert.deepEqual(parsed.diff.transaction?.map(row => row.id), ["t-ok"]);
  assert.equal(parsed.diff.serverTimestamp, 1_796_000_100);
  assert.deepEqual(parsed.problems, [
    "валюта x: id x",
    "операция 2026-11-03 · -5 · BBVA: сумма -5",
    "операция 2026-02-30 · −1 · BBVA: дата 2026-02-30",
    "операция 2026-11-03 · −10000000000000 · BBVA: сумма 10000000000000",
  ]);
  assert.equal(parseDiff({ serverTimestamp: "1" }), null);
  assert.equal(parseDiff([]), null);
});

test("ревью 1: доход и расход в разных валютах на одном счёте, неизвестная валюта — проблема, а не вычитание", () => {
  assert.deepEqual(planTransaction({ ...base, income: 5, incomeInstrument: 1, outcome: 12.5 }, context),
    { kind: "problem", reason: `операция ${base.id}: доход и расход в разных валютах на одном счёте` });
  assert.deepEqual(planTransaction({ ...base, outcomeInstrument: 777, incomeInstrument: 777 }, context),
    { kind: "problem", reason: `операция ${base.id}: неизвестная валюта ZenMoney 777` });
});

import { checkRedirectUri } from "../../src/core/zenmoney/api.ts";

test("адрес возврата: https или локальный http, без фрагмента, до 500 знаков", () => {
  assert.equal(checkRedirectUri("https://ledger-callback.example.ts.net:6361/zenmoney/callback"), "https://ledger-callback.example.ts.net:6361/zenmoney/callback");
  assert.equal(checkRedirectUri(" http://127.0.0.1:38886/api/v1/plugins/makosh-ledger/http/zenmoney/callback "),
    "http://127.0.0.1:38886/api/v1/plugins/makosh-ledger/http/zenmoney/callback");
  assert.equal(checkRedirectUri("http://localhost:38886/cb?x=1"), "http://localhost:38886/cb?x=1");
  for (const bad of ["http://ledger-callback.example.ts.net/cb", "https://host/cb#frag", "ftp://host/cb", "не адрес", "",
    `https://host/${"a".repeat(500)}`, "https://user:pass@host/cb", "javascript:alert(1)"]) {
    assert.equal(checkRedirectUri(bad), null, bad.slice(0, 40));
  }
});

test("ревью 2: транслитерация, сокращения, города и страны не дают сходства", () => {
  assert.equal(similarDescription("Amazon", "AMZN Mktp ES*2K4"), true);
  assert.equal(similarDescription("Пятёрочка", "PYATEROCHKA 1234 MOSCOW RUS"), true);
  assert.equal(similarDescription("Яндекс Такси", "YANDEX.TAXI"), true);
  assert.equal(similarDescription("El Corte Inglés", "ECI MADRID"), true);
  assert.equal(similarDescription("Burger King", "BK 1234 MADRID"), true);
  assert.equal(similarDescription("Zara Barcelona", "Mango Barcelona"), false);
  assert.equal(similarDescription("Магнит Воронеж", "PYATEROCHKA VORONEZH RUS"), false);
  assert.equal(similarDescription("Pago tarjeta Madrid", "COMPRA PAYMENT MADRID ES"), false);
});

test("ревью 2: серия одинаковых покупок — пары по порядку дат один к одному, при неравном числе — сомнения", () => {
  const metro = (key: string, date: string) => op(key, date, "TMB", "-240");
  const line = (id: string, date: string) => row(id, date, "TMB Metro Barcelona", "-240");
  assert.deepEqual(pairStatements([metro("z1", "2026-11-01"), metro("z2", "2026-11-02"), metro("z3", "2026-11-03")],
    [line("r3", "2026-11-03"), line("r1", "2026-11-01"), line("r2", "2026-11-02")]),
  { pairs: new Map([["z1", "r1"], ["z2", "r2"], ["z3", "r3"]]), doubts: new Map() });
  // The statement a day later: the same.
  assert.deepEqual(pairStatements([metro("z1", "2026-11-01"), metro("z2", "2026-11-02"), metro("z3", "2026-11-03")],
    [line("r1", "2026-11-02"), line("r2", "2026-11-03"), line("r3", "2026-11-04")]),
  { pairs: new Map([["z1", "r1"], ["z2", "r2"], ["z3", "r3"]]), doubts: new Map() });
  // Three in ZenMoney, two in the statement (review 3): the unambiguous days are paired. Review 1 of small slice 13: the
  // third has the second's row in its window — a question with it (was: no question).
  assert.deepEqual(pairStatements([metro("z1", "2026-11-01"), metro("z2", "2026-11-02"), metro("z3", "2026-11-03")],
    [line("r1", "2026-11-01"), line("r2", "2026-11-02")]),
  { pairs: new Map([["z1", "r1"], ["z2", "r2"]]), doubts: new Map([["z3", ["r2"]]]) });
  // Amazon a day later: a pair.
  assert.deepEqual(pairStatements([op("a", "2026-11-03", "Amazon", "-1999")], [row("x", "2026-11-04", "AMZN Mktp ES*2K4", "-1999")]),
    { pairs: new Map([["a", "x"]]), doubts: new Map() });
});

test("ревью 3: слова-категории и общее начало бренда не делают описания похожими", () => {
  for (const [a, b] of [["Bar Pepe", "BAR MANOLO"], ["Яндекс Еда", "YANDEX.TAXI"], ["Corte Fiel", "ECI MADRID"], ["King Kebab", "BK 1234"],
    ["Café Central", "CAFE DE ORIENTE"], ["Restaurante Sol", "RESTAURANTE LUNA"], ["Farmacia Sol", "FARMACIA LOPEZ"],
    ["Supermercado Dia", "SUPERMERCADO BM"], ["Hotel Arts", "HOTEL W"], ["Uber Eats", "UBER *TRIP"], ["Аптека Ригла", "APTEKA 36.6"],
    ["Кафе Пушкин", "KAFE MU-MU"], ["Tienda Pepe", "SHOP ONE STORE"]]) {
    assert.equal(similarDescription(a, b), false, `${a} / ${b}`);
  }
  for (const [a, b] of [["Mercadona", "MERCADONA SINTESIS"], ["Яндекс Такси", "YANDEX.TAXI"], ["Яндекс Еда", "YANDEX EDA MOSCOW"],
    ["Burger King", "BK 1234 MADRID"], ["El Corte Inglés", "ECI MADRID"], ["Amazon", "AMZN Mktp ES*2K4"], ["Uber Eats", "UBER *EATS"],
    ["Bar Pepe", "BAR PEPE SL"], ["Пятёрочка", "PYATEROCHKA 1234 MOSCOW RUS"]]) {
    assert.equal(similarDescription(a, b), true, `${a} / ${b}`);
  }
});

test("ревью 3: серия с неравным числом — однозначное связано по датам, в сомнениях только остаток", () => {
  const days = (n: number, from = 1) => Array.from({ length: n }, (_, index) => `2026-11-${String(from + index).padStart(2, "0")}`);
  const zm = days(30).map((date, index) => op(`z${index + 1}`, date, "Cafeteria Luz", "-150"));
  // 29 statement rows: the 15th day is missing.
  const rows = days(30).filter((_, index) => index !== 14).map(date => row(`r${date.slice(-2)}`, date, "CAFETERIA LUZ", "-150"));
  const { pairs, doubts } = pairStatements(zm, rows);
  assert.equal(pairs.size, 29);
  assert.equal(pairs.get("z1"), "r01");
  assert.equal(pairs.get("z30"), "r30");
  assert.equal(pairs.has("z15"), false);
  // Review 1 of small slice 13: the missing day's purchase has its neighbours' postings in its window — a question with them
  // (was: none; with the statement covering the day it would have been «в выписке нет»).
  assert.deepEqual(doubts, new Map([["z15", ["r14", "r16", "r17", "r18", "r19", "r20", "r21", "r22"]]]));
  // 30 rows for 29 operations: the extra row stays free.
  const back = pairStatements(zm.filter(side => side.key !== "z15"), days(30).map(date => row(`r${date.slice(-2)}`, date, "CAFETERIA LUZ", "-150")));
  assert.equal(back.pairs.size, 29);
  assert.equal([...back.pairs.values()].includes("r15"), false);
  assert.deepEqual(back.doubts, new Map());
  // Two equal operations on a day and one row: that one is a doubt, the rest of the run is paired.
  const twice = pairStatements([...zm.slice(0, 3), op("z2b", "2026-11-02", "Cafeteria Luz", "-150")],
    days(3).map(date => row(`r${date.slice(-2)}`, date, "CAFETERIA LUZ", "-150")));
  assert.deepEqual([...twice.pairs].sort(), [["z1", "r01"], ["z3", "r03"]]);
  assert.deepEqual(twice.doubts, new Map([["z2", ["r02"]], ["z2b", ["r02"]]]));
});

test("ревью 3: адрес возврата хранится нормализованным, управляющие символы и другие записи loopback — отказ", () => {
  assert.equal(checkRedirectUri("https://Ledger-Callback.example.ts.net:6361/zenmoney/callback"), "https://ledger-callback.example.ts.net:6361/zenmoney/callback");
  assert.equal(checkRedirectUri("https://relay.example.ts.net"), "https://relay.example.ts.net/");
  for (const bad of ["https://a.b/\r\nx", "https://a.b/\tx", "http://127.1/", "http://0x7f000001/", "http://[::1]/cb", "http://127.0.0.1.evil.com/cb"]) {
    assert.equal(checkRedirectUri(bad), null, JSON.stringify(bad));
  }
});

test("ревью 4: McDonald's и его написания; Coffee Shop не Coffee Time", () => {
  for (const name of ["McDonald's", "Mc Donalds", "McDonalds", "Макдоналдс", "MCDONALD’S"]) {
    assert.equal(similarDescription(name, "MCD 1234 MADRID"), true, name);
    assert.equal(similarDescription("McDonalds", name), true, name);
  }
  assert.equal(similarDescription("Coffee Shop", "COFFEE TIME"), false);
  assert.equal(similarDescription("Mercadona", "MERCADONA SINTESIS"), true);
});

// Tails, money 3: ZenMoney's minor units follow Ledger's one list of currency places (`core/money.ts`), the one every screen
// shows sums with: HUF, IDR and IQD have no fraction in Ledger, so 1 234,50 Ft from ZenMoney is 1 235 Ft, not 123 450.
test("валюты без дробной части — те же, что в Ledger: HUF 1234,5 → 1235; IDR 15000,4 → 15000; IQD 10,125 → 10; EUR и JPY как прежде", () => {
  assert.equal(minorOf(1234.5, "HUF"), "1235");
  assert.equal(minorOf(15000.4, "IDR"), "15000");
  assert.equal(minorOf(10.125, "IQD"), "10");
  assert.equal(minorOf(10.5, "EUR"), "1050");
  assert.equal(minorOf(1234, "JPY"), "1234");
  assert.equal(minorOf(1.2345, "KWD"), "1235");
});
