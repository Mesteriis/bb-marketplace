import assert from "node:assert/strict";
import { test } from "node:test";
import { tbankHeader, tbankStatementFor } from "../../src/core/accounts/tbank.ts";
import { accountInput, type OwnerAccount } from "../../src/core/accounts/model.ts";
import { parseTbankStatement } from "../../src/core/payroll/statement.ts";
import { statementLines } from "../payroll/statement-fixture.ts";
import { creditLines } from "./tbank-credit-fixture.ts";

// Synthetic numbers with check digits computed once outside the plugin (python3).
const requisites = { scheme: "ru", account: "40817810800000005678", bik: "044525999", correspondentAccount: "30101810600000000999",
  inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" } as const;
const creditCard = accountInput.parse({
  id: "tbank-credit", bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "credit",
  currencies: ["RUB"], requisites,
  credit: { contractNumber: "0123456789", limitMinor: "50000000",
    topUp: { account: "30232810300000000001", purpose: "Пополнение по договору 0123456789" } },
}) as OwnerAccount;

test("шапка справки: кредитная по блоку About the product, текущая без него; разнесённые строки читаются", () => {
  const credit = { kind: "credit", contractNumber: "0123456789", accountNumber: "40817810800000005678",
    available: { on: "2026-12-03", minor: "34291421" } };
  assert.deepEqual(tbankHeader(creditLines()), credit);
  assert.deepEqual(tbankHeader(creditLines({ split: true })), credit);
  assert.deepEqual(tbankHeader(statementLines()), { kind: "current", contractNumber: null,
    accountNumber: "40817810000000000000", available: { on: "2026-12-03", minor: "2055401" } });
});

test("операции кредитной справки и итоги до копейки, в том числе при разнесённой шапке", () => {
  for (const split of [false, true]) {
    const parsed = parseTbankStatement(creditLines({ split }));
    assert.deepEqual(parsed.totals, { incomingMinor: "5000000", outgoingMinor: "18758568" });
    assert.deepEqual(parsed.operations.map(row => [row.date, row.minor, row.description, row.card]), [
      ["2026-11-20", "5000000", "Intrabank transfer from contract 0000000000", "1234"],
      ["2026-11-16", "-462668", "Bank service payment", null],
      ["2026-09-14", "-4999800", "Payment in SHOP_S163 Voronezh RUS", "1234"],
      ["2026-09-03", "-13296100", "Payment in SOME SHOP LONG NAME Voronezh RUS", "1234"],
    ]);
  }
  const wrong = creditLines().map(line => line === "187 585,68 ₽" ? "187 585,69 ₽" : line);
  assert.throws(() => parseTbankStatement(wrong), /расходы 187 585,69 ₽ в справке, 187 585,68 ₽ в операциях/u);
});

test("кредитная справка в счёт кредитки: долг = лимит − доступно; чужой счёт и чужой вид отклоняются", () => {
  const statement = tbankStatementFor(creditCard, creditLines());
  assert.equal(statement.operations.length, 4);
  assert.ok(statement.operations.every(row => row.account === "tbank-credit" && row.currency === "RUB"));
  assert.deepEqual(statement.balances, [{ currency: "RUB", product: "", on: "2026-12-03", minor: "-15708579" }]);
  // The contract number alone identifies the card.
  assert.equal(tbankStatementFor({ ...creditCard, requisites: { ...requisites, account: "40817810800000000000" } },
    creditLines()).operations.length, 4);
  assert.throws(() => tbankStatementFor(creditCard, creditLines({ account: "40817810000000000000", contract: "9999999999" })), {
    message: "Справка относится к другому счёту: в справке счёт •• 0000 и договор •• 9999, в карточке — счёт •• 5678 и договор •• 6789.",
  });
  const current = { ...creditCard, kind: "current" as const, credit: undefined };
  assert.throws(() => tbankStatementFor(current, creditLines()),
    { message: "Это справка кредитной карты (есть блок «About the product»), а выбран текущий счёт." });
  assert.throws(() => tbankStatementFor(creditCard, statementLines()),
    { message: "Это справка текущего счёта, а выбран счёт кредитной карты." });
  const bare = { ...current, requisites: undefined, closedOn: "2026-12-31" };
  assert.throws(() => tbankStatementFor(bare, statementLines()),
    { message: "Заполните реквизиты счёта: справку Т-Банка можно загрузить только в счёт с тем же номером счёта или договора." });
});
