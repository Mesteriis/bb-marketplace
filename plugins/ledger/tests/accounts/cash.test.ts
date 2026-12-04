import assert from "node:assert/strict";
import { test } from "node:test";
import { accountInput, ownerAccount } from "../../src/core/accounts/model.ts";
import { CashError, cashAllocation, cashCount, cashKind, cashShortage, cashSuggestions } from "../../src/core/accounts/cash.ts";
import { categoryList } from "../../src/core/personal/categories.ts";

const wallet = { id: "w-es", bank: "Наличные", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] };

test("кошелёк: счёт вида cash без реквизитов и получателя, одна валюта, личный", () => {
  assert.equal(accountInput.safeParse(wallet).success, true);
  assert.equal(ownerAccount.safeParse(wallet).success, true);
  assert.equal(accountInput.safeParse({ ...wallet, currencies: ["EUR", "USD"] }).success, false);
  assert.equal(accountInput.safeParse({ ...wallet, purpose: "business" }).success, false);
  assert.equal(accountInput.safeParse({ ...wallet, requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } }).success, false);
});

test("снятие и внесение: категория «Наличные» или описание банкомата; знак решает направление", () => {
  assert.equal(cashKind("Retirada de efectivo en cajero · BBVA", "-20000", null), "withdrawal");
  assert.equal(cashKind("Снятие наличных · Банкомат", "-500000", null), "withdrawal");
  assert.equal(cashKind("Ingreso en efectivo", "5000", null), "deposit");
  assert.equal(cashKind("Что-то", "-1000", "cash"), "withdrawal");
  assert.equal(cashKind("Mercadona", "-1000", "groceries"), null);
  // Review Н2: a refund that names the ATM is not cash.
  assert.equal(cashKind("Cajero · devolución", "1000", null), null);
});

test("предложения: кошелёк того же региона и валюты; перевод, отказ и кошелёк сами не предлагаются", () => {
  const ops = [
    { account: "bbva", id: "a1", date: "2026-11-10", minor: "-20000", currency: "EUR", description: "Cajero", region: "ES" as const, category: null },
    { account: "bbva", id: "a2", date: "2026-11-11", minor: "-3000", currency: "USD", description: "ATM", region: "ES" as const, category: null },
    { account: "tb", id: "r1", date: "2026-11-12", minor: "-500000", currency: "RUB", description: "Банкомат", region: "RU" as const, category: null },
    { account: "bbva", id: "a3", date: "2026-11-13", minor: "-1000", currency: "EUR", description: "Cajero", region: "ES" as const, category: null },
    { account: "bbva", id: "a4", date: "2026-11-14", minor: "-1000", currency: "EUR", description: "Cajero", region: "ES" as const, category: null },
  ];
  const wallets = [{ id: "w-es", region: "ES" as const, currency: "EUR" }, { id: "w-ru", region: "RU" as const, currency: "RUB" }];
  const rows = cashSuggestions(ops, wallets, new Set([JSON.stringify(["bbva", "a3"])]), new Set([JSON.stringify(["bbva", "a4"])]));
  assert.deepEqual(rows.map(row => [row.operation.id, row.wallet, row.kind]), [["a1", "w-es", "withdrawal"], ["r1", "w-ru", "withdrawal"]]);
});

test("сверка: 300 € на 01.11, снятие 200 €, остаток 120 € на 30.11 → потрачено 380 €; первая запись — начальный остаток", () => {
  assert.deepEqual(cashCount({ previous: null, on: "2026-11-01", minor: "30000", movements: [] }),
    { opening: true, inMinor: "0", outMinor: "0", spentMinor: "0" });
  assert.deepEqual(cashCount({ previous: { on: "2026-11-01", minor: "30000" }, on: "2026-11-30", minor: "12000",
    movements: [{ date: "2026-11-10", minor: "20000" }, { date: "2026-11-01", minor: "99900" }, { date: "2026-12-01", minor: "100" }] }),
  { opening: false, inMinor: "20000", outMinor: "0", spentMinor: "38000" });
  assert.deepEqual(cashCount({ previous: { on: "2026-11-01", minor: "30000" }, on: "2026-11-30", minor: "20000",
    movements: [{ date: "2026-11-15", minor: "-15000" }] }), { opening: false, inMinor: "0", outMinor: "15000", spentMinor: "-5000" });
  assert.throws(() => cashCount({ previous: { on: "2026-11-30", minor: "1" }, on: "2026-11-30", minor: "1", movements: [] }), CashError);
});

test("разнесение: строки категорий расхода на всю сумму; по умолчанию «Без категории»; минус требует пояснения", () => {
  const categories = categoryList([]);
  assert.deepEqual(cashAllocation({ spentMinor: "38000", lines: [], categories }), { kind: "spent", lines: [{ category: null, minor: "38000" }] });
  assert.deepEqual(cashAllocation({ spentMinor: "38000", categories,
    lines: [{ category: "groceries", minor: "25000" }, { category: "cafe", minor: "13000" }] }),
  { kind: "spent", lines: [{ category: "groceries", minor: "25000" }, { category: "cafe", minor: "13000" }] });
  assert.throws(() => cashAllocation({ spentMinor: "38000", categories, lines: [{ category: "groceries", minor: "30000" }] }),
    { message: "Сумма строк 300,00 не равна потраченному 380,00." });
  assert.throws(() => cashAllocation({ spentMinor: "38000", categories, lines: [{ category: "income-other", minor: "38000" }] }), CashError);
  assert.throws(() => cashAllocation({ spentMinor: "-5000", categories, lines: [] }),
    { message: "Остаток больше ожидаемого: поясните, откуда поступили наличные." });
  assert.deepEqual(cashAllocation({ spentMinor: "-5000", categories, lines: [], explanation: "Вернули долг" }),
    { kind: "received", minor: "5000", explanation: "Вернули долг" });
  assert.deepEqual(cashAllocation({ spentMinor: "0", categories, lines: [] }), { kind: "none" });
});

test("проба 1: описания BBVA «Ret. efectivo … cajero. aut.» и «Ingreso en efectivo · Bbva oficina» — наличные", () => {
  assert.equal(cashKind("Ret. efectivo a debito con tarj. en cajero. aut. · Tarjeta •• 1111", "-5000", null), "withdrawal");
  assert.equal(cashKind("RET.EFECTIVO TARJ. 1111", "-5000", null), "withdrawal");
  assert.equal(cashKind("Ingreso en efectivo · Bbva oficina 0182-1234", "20000", null), "deposit");
  assert.equal(cashKind("Retención IRPF", "-5000", null), null);
});

test("проба 1: без кошелька предложение есть — кошелёк ещё не заведён, регион и валюта операции", () => {
  const ops = [
    { account: "bbva", id: "a1", date: "2026-11-02", minor: "-5000", currency: "EUR", description: "Ret. efectivo a debito con tarj. en cajero. aut.", region: "ES" as const, category: null },
    { account: "tb", id: "r1", date: "2026-11-03", minor: "-300000", currency: "RUB", description: "Снятие наличных", region: "RU" as const, category: null },
  ];
  assert.deepEqual(cashSuggestions(ops, [], new Set(), new Set()).map(row => [row.operation.id, row.wallet, row.region, row.currency, row.kind]),
    [["a1", null, "ES", "EUR", "withdrawal"], ["r1", null, "RU", "RUB", "withdrawal"]]);
});

test("проба 2: внесений больше, чем было в кошельке — нехватка с даты, источник её закрывает", () => {
  // No count yet: the wallet starts at zero. +50 withdrawn on 02.11, −200 deposited on 05.11 → short 150 since 05.11.
  const movements = [{ date: "2026-11-05", minor: "-20000" }, { date: "2026-11-02", minor: "5000" }];
  assert.deepEqual(cashShortage(null, movements), { shortMinor: "15000", since: "2026-11-05" });
  assert.deepEqual(cashShortage(null, [...movements, { date: "2026-11-05", minor: "15000" }]), { shortMinor: "0", since: null });
  // From the last count on: movements before or on its day are in its balance already.
  assert.deepEqual(cashShortage({ on: "2026-11-01", minor: "30000" }, [{ date: "2026-11-01", minor: "-99900" }, { date: "2026-11-20", minor: "-40000" }]),
    { shortMinor: "10000", since: "2026-11-20" });
});
