// The current balance on «Банковские счета» (owner's decision of 11.12.2026): the main figure is the current balance; under
// it the statement and what came after; then «сверено с ZenMoney» or «расходится с ZenMoney на …»; «по ZenMoney» for an
// account without a statement. Literals: cases B, E, F and «расходится» of the task.
import assert from "node:assert/strict";
import { test } from "node:test";
import { currentLines, operationsWord, sinceText } from "../../src/ui/accounts/current-model.ts";
const zen = (minor: string, diffMinor: string, extra: object = {}) => ({ minor, diffMinor, syncedAt: synced, hold: 0, lastOn: null, ...extra });

const nb = " ";
const synced = "2026-12-11T09:30:00.000Z";
const row = (extra: object) => ({ currency: "EUR", source: "statement" as const, minor: "0", statement: null, after: { count: 0, minor: "0", lastOn: null, doubted: 0 },
  zenmoney: null, debtMinor: null, ...extra });

test("B: 838,51 € — по выписке на 02.12: 103,14 € · после неё 17 операций на +735,37 €; сверено с ZenMoney, 11.12 09:30", () => {
  assert.deepEqual(currentLines(row({ minor: "83851", statement: { on: "2026-12-02", minor: "10314" }, after: { count: 17, minor: "73537", lastOn: "2026-12-10", doubted: 0 },
    zenmoney: zen("83851", "0") }), null, "UTC"), {
    main: "838,51\u00a0€", detail: "по выписке на 02.12.2026: 103,14\u00a0€ · после неё 17 операций на +735,37\u00a0€",
    check: { tone: "success", text: "сверено с ZenMoney, 11.12 09:30" }, doubts: null,
  });
});

test("E: кредитная −194 085,79 ₽, после выписки операций нет — долг, «после неё операций нет»", () => {
  assert.deepEqual(currentLines(row({ currency: "RUB", minor: "-19408579", debtMinor: "19408579", statement: { on: "2026-12-03", minor: "-19408579" },
    zenmoney: zen("-19408579", "0") }), "30000000", "UTC"), {
    main: `Долг 194${nb}085,79\u00a0₽ из 300${nb}000,00\u00a0₽`, detail: `по выписке на 03.12.2026: −194${nb}085,79\u00a0₽ · после неё операций нет`,
    check: { tone: "success", text: "сверено с ZenMoney, 11.12 09:30" }, doubts: null,
  });
});

test("F: без выписки — 6 302,47 ₽ «по ZenMoney», без сверки", () => {
  assert.deepEqual(currentLines(row({ currency: "RUB", source: "zenmoney", minor: "630247", zenmoney: zen("630247", "0") }), null, "UTC"),
    { main: `6${nb}302,47\u00a0₽`, detail: "по ZenMoney", check: null, doubts: null });
});

test("расходится: выписка 100,00 + операции +10,00, ZenMoney 111,00 — «расходится с ZenMoney на 1,00 €»", () => {
  assert.deepEqual(currentLines(row({ minor: "11000", statement: { on: "2026-12-01", minor: "10000" }, after: { count: 1, minor: "1000", lastOn: "2026-12-02", doubted: 0 },
    zenmoney: zen("11100", "-100") }), null, "UTC"), {
    main: "110,00\u00a0€", detail: "по выписке на 01.12.2026: 100,00\u00a0€ · после неё 1 операция на +10,00\u00a0€",
    check: { tone: "warning", text: "расходится с ZenMoney на 1,00\u00a0€ (в ZenMoney 111,00\u00a0€)" }, doubts: null,
  });
});

test("без привязки к ZenMoney — без строки сверки; падежи: 1 операция, 2 операции, 5 операций, 21 операция", () => {
  assert.equal(currentLines(row({ minor: "5100", statement: { on: "2026-12-01", minor: "5000" }, after: { count: 2, minor: "100", lastOn: "2026-12-02", doubted: 0 } }), null, "UTC").check, null);
  assert.deepEqual([1, 2, 5, 11, 21, 22, 25].map(operationsWord), ["операция", "операции", "операций", "операций", "операция", "операции", "операций"]);
});

test("автосозданный счёт: «операции учитываются с 11.12.2026»", () => {
  assert.equal(sinceText("2026-12-11"), "операции учитываются с 11.12.2026");
});

// Review of the slice, items 4–5.
test("дубль под вопросом: «1 операция ждёт решения о дубле», «3 операции ждут решения о дубле»", () => {
  const base = { minor: "10000", statement: { on: "2026-12-01", minor: "10000" }, zenmoney: zen("10000", "0") };
  assert.equal(currentLines(row({ ...base, after: { count: 0, minor: "0", lastOn: null, doubted: 1 } }), null, "UTC").doubts, "1 операция ждёт решения о дубле");
  assert.equal(currentLines(row({ ...base, after: { count: 0, minor: "0", lastOn: null, doubted: 3 } }), null, "UTC").doubts, "3 операции ждут решения о дубле");
  assert.deepEqual(currentLines(row({ ...base, after: { count: 0, minor: "0", lastOn: null, doubted: 1 } }), null, "UTC").check, { tone: "success", text: "сверено с ZenMoney, 11.12 09:30" });
});

test("причина расхождения: на удержании; ZenMoney отстаёт на сутки и более; без причины — как прежде", () => {
  const base = { minor: "10000", statement: { on: "2026-12-01", minor: "10000" } };
  assert.equal(currentLines(row({ ...base, zenmoney: zen("10500", "-500", { hold: 2, lastOn: "2026-12-11" }) }), null, "UTC").check?.text,
    "расходится с ZenMoney на 5,00\u00a0€ (в ZenMoney 105,00\u00a0€) — в ZenMoney 2 операции на удержании");
  assert.equal(currentLines(row({ ...base, zenmoney: zen("10500", "-500", { lastOn: "2026-12-10" }) }), null, "UTC").check?.text,
    "расходится с ZenMoney на 5,00\u00a0€ (в ZenMoney 105,00\u00a0€) — ZenMoney мог ещё не получить операции банка");
  assert.equal(currentLines(row({ ...base, zenmoney: zen("10500", "-500", { lastOn: "2026-12-11" }) }), null, "UTC").check?.text,
    "расходится с ZenMoney на 5,00\u00a0€ (в ZenMoney 105,00\u00a0€)");
});
