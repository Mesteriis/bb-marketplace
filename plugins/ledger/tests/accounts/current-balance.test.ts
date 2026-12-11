// Owner's decision of 11.12.2026: an account's current balance is the statement's plus the operations after it that the
// statement does not hold (ZenMoney's, from the statement's own day on — some came after the statement was cut), checked
// against ZenMoney; an account without a statement shows ZenMoney's balance. Numbers from the coordinator's look at a copy
// of the live base, as synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { currentBalances, type CurrentInput } from "../../src/core/accounts/current.ts";

const statement = (account: string, currency: string, on: string, minor: string, product = "") => ({ account, currency, product, on, minor });
const op = (account: string, currency: string, date: string, minor: string, covered = false) => ({ account, currency, date, minor, covered });
const zm = (account: string, currency: string, minor: string) => ({ account, currency, minor });
const syncedAt = "2026-12-11T09:30:00.000Z";
const one = (input: Partial<CurrentInput>, account: string, currency: string) =>
  currentBalances({ statements: [], operations: [], zenmoney: [], syncedAt, ...input }).get(`${account}\u0000${currency}`) ?? null;

test("A: выписка 1 526,79 на 30.11 + 4 операции ZenMoney на +10 609,24 = 12 136,03, совпало с ZenMoney", () => {
  const ops = [op("a", "EUR", "2026-11-30", "500000"), op("a", "EUR", "2026-12-01", "300000"), op("a", "EUR", "2026-12-05", "200000"),
    op("a", "EUR", "2026-12-09", "60924"), op("a", "EUR", "2026-11-29", "-99999")];
  assert.deepEqual(one({ statements: [statement("a", "EUR", "2026-11-30", "152679")], operations: ops, zenmoney: [zm("a", "EUR", "1213603")] }, "a", "EUR"), {
    currency: "EUR", source: "statement", minor: "1213603", statement: { on: "2026-11-30", minor: "152679" },
    after: { count: 4, minor: "1060924", lastOn: "2026-12-09", doubted: 0 }, zenmoney: { minor: "1213603", diffMinor: "0", syncedAt, hold: 0, lastOn: null },
  });
});

test("B: три операции в день выписки (+0,14; −5,00; −4,60) считаются; покрытая выпиской того же дня — нет: 103,14 + 735,37 = 838,51", () => {
  const ops = [op("b", "EUR", "2026-12-02", "14"), op("b", "EUR", "2026-12-02", "-500"), op("b", "EUR", "2026-12-02", "-460"),
    // The statement of 02.12 holds this one (a twin): never counted twice.
    op("b", "EUR", "2026-12-02", "-1234", true),
    ...Array.from({ length: 14 }, (_, i) => op("b", "EUR", `2026-12-${String(3 + (i % 8)).padStart(2, "0")}`, i === 13 ? "75783" : "-100"))];
  const row = one({ statements: [statement("b", "EUR", "2026-12-02", "10314")], operations: ops, zenmoney: [zm("b", "EUR", "83851")] }, "b", "EUR");
  assert.deepEqual([row?.minor, row?.after, row?.zenmoney?.diffMinor], ["83851", { count: 17, minor: "73537", lastOn: "2026-12-10", doubted: 0 }, "0"]);
});

test("C: мультивалютный — EUR 19,00 − 6,00 = 13,00; USD без выписки и без привязки — остатка нет", () => {
  const input = { statements: [statement("c", "EUR", "2026-11-08", "1900", "Текущий")], operations: [op("c", "EUR", "2026-11-10", "-200"), op("c", "EUR", "2026-11-20", "-400")],
    zenmoney: [zm("c", "EUR", "1300")] };
  assert.deepEqual([one(input, "c", "EUR")?.minor, one(input, "c", "EUR")?.zenmoney?.diffMinor], ["1300", "0"]);
  assert.equal(one(input, "c", "USD"), null);
});

test("D: рубли, две операции в день выписки (−2 990; −10): 20 554,01 − 8 400,00 = 12 154,01", () => {
  const ops = [op("d", "RUB", "2026-12-03", "-299000"), op("d", "RUB", "2026-12-03", "-1000"),
    ...Array.from({ length: 6 }, (_, i) => op("d", "RUB", "2026-12-0" + (4 + i), "-90000"))];
  const row = one({ statements: [statement("d", "RUB", "2026-12-03", "2055401")], operations: ops, zenmoney: [zm("d", "RUB", "1215401")] }, "d", "RUB");
  assert.deepEqual([row?.minor, row?.after.count, row?.after.minor, row?.zenmoney?.diffMinor], ["1215401", 8, "-840000", "0"]);
});

test("E: кредитная без операций после выписки — −194 085,79, после неё 0 операций", () => {
  const row = one({ statements: [statement("e", "RUB", "2026-12-03", "-19408579")], zenmoney: [zm("e", "RUB", "-19408579")] }, "e", "RUB");
  assert.deepEqual([row?.minor, row?.after, row?.zenmoney?.diffMinor], ["-19408579", { count: 0, minor: "0", lastOn: null, doubted: 0 }, "0"]);
});

test("F: выписки нет, счёт привязан к ZenMoney — 6 302,47 «по ZenMoney»", () => {
  assert.deepEqual(one({ zenmoney: [zm("f", "RUB", "630247")], operations: [op("f", "RUB", "2026-12-01", "-100")] }, "f", "RUB"), {
    currency: "RUB", source: "zenmoney", minor: "630247", statement: null, after: { count: 0, minor: "0", lastOn: null, doubted: 0 },
    zenmoney: { minor: "630247", diffMinor: "0", syncedAt, hold: 0, lastOn: null },
  });
});

test("расходится: выписка 100,00 + операции +10,00, ZenMoney 111,00 — разница −1,00 (у Ledger на 1,00 меньше)", () => {
  const row = one({ statements: [statement("g", "EUR", "2026-12-01", "10000")], operations: [op("g", "EUR", "2026-12-02", "1000")], zenmoney: [zm("g", "EUR", "11100")] }, "g", "EUR");
  assert.deepEqual([row?.minor, row?.zenmoney?.diffMinor], ["11000", "-100"]);
});

test("без привязки к ZenMoney: только выписка, без сверки; кошелёк наличных и другие продукты Revolut — как сейчас, без текущего", () => {
  const input = { statements: [statement("h", "EUR", "2026-12-01", "5000"), statement("w", "EUR", "2026-12-01", "700", "cash"),
    statement("h", "EUR", "2026-12-01", "9900", "Savings")], operations: [op("h", "EUR", "2026-12-02", "100")] };
  const row = one(input, "h", "EUR");
  assert.deepEqual([row?.minor, row?.zenmoney, row?.statement], ["5100", null, { on: "2026-12-01", minor: "5000" }]);
  assert.equal(one(input, "w", "EUR"), null);
});

// Review of the slice, item 4: a ZenMoney operation with an open question «дубль?» against a statement row is not added
// (it may be the statement's own row); the line says how many wait. Item 5: why «расходится», when it is known.
test("дубль под вопросом: выписка 100,00, операция +10,00 ждёт решения, ZenMoney 100,00 — текущий 100,00, сверено, 1 ждёт решения", () => {
  const row = one({ statements: [statement("g", "EUR", "2026-12-01", "10000")], operations: [{ ...op("g", "EUR", "2026-12-02", "1000"), doubted: true }],
    zenmoney: [zm("g", "EUR", "10000")] }, "g", "EUR");
  assert.deepEqual([row?.minor, row?.after, row?.zenmoney?.diffMinor], ["10000", { count: 0, minor: "0", lastOn: null, doubted: 1 }, "0"]);
});

test("расходится с причиной: на удержании в ZenMoney 2 операции; последняя операция ZenMoney старше синхронизации на сутки", () => {
  const held = one({ statements: [statement("g", "EUR", "2026-12-01", "10000")], zenmoney: [{ ...zm("g", "EUR", "10500"), hold: 2, lastOn: "2026-12-10" }] }, "g", "EUR");
  assert.deepEqual(held?.zenmoney, { minor: "10500", diffMinor: "-500", syncedAt, hold: 2, lastOn: "2026-12-10" });
});
