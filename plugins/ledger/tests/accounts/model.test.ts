import assert from "node:assert/strict";
import { test } from "node:test";
import { validIban, validRuAccount, validRuCorrespondent } from "../../src/core/accounts/checks.ts";
import { accountInput, maskOf, transferText, viewOf, type OwnerAccount } from "../../src/core/accounts/model.ts";

// Synthetic numbers; their check digits were computed once outside the plugin (python3) and are fixed here.
const bik = "044525999";

test("IBAN: контрольные разряды mod 97", () => {
  assert.equal(validIban("ES9121000418450200051332"), true);
  assert.equal(validIban("ES91 2100 0418 4502 0005 1332"), true);
  assert.equal(validIban("LT43325000012345678901"), true);
  assert.equal(validIban("ES9221000418450200051332"), false);
  assert.equal(validIban("LT44325000012345678901"), false);
  assert.equal(validIban("ES91"), false);
});

test("российский счёт: ключ по БИК для р/с и корр. счёта", () => {
  assert.equal(validRuAccount("40817810600001234567", bik), true);
  assert.equal(validRuAccount("40817810500001234567", bik), false);
  assert.equal(validRuAccount("4081781060000123456", bik), false);
  assert.equal(validRuCorrespondent("30101810600000000999", bik), true);
  assert.equal(validRuCorrespondent("30101810700000000999", bik), false);
});

const sepa = {
  id: "bbva-personal", bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
  currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX", bankAddress: "Synthetic street 1" },
} as const;

test("счёт SEPA: неверный IBAN отклоняется, маска по последним цифрам", () => {
  const parsed = accountInput.parse(sepa) as OwnerAccount;
  assert.equal(maskOf(parsed), "•• 1332");
  const wrong = accountInput.safeParse({ ...sepa, requisites: { ...sepa.requisites, iban: "ES9221000418450200051332" } });
  assert.equal(wrong.success, false);
  assert.match(JSON.stringify(wrong.error?.issues), /IBAN/u);
  const view = viewOf(parsed, "owner");
  assert.equal(JSON.stringify(view).includes("ES9121000418450200051332"), false);
  assert.equal(view.mask, "•• 1332");
  assert.equal(view.complete, true);
});

test("Revolut: один IBAN, корреспонденты по валютам EUR и USD", () => {
  const revolut = accountInput.parse({
    id: "revolut", bank: "Revolut", holder: "Synthetic Holder", country: "LT", purpose: "personal", kind: "current",
    currencies: ["EUR", "USD"],
    requisites: { scheme: "sepa", iban: "LT43325000012345678901", bic: "REVOLT21",
      correspondents: [
        { currency: "EUR", bic: "REVOLT21", bank: "Synthetic EUR bank" },
        { currency: "USD", bic: "CHASUS33", bank: "Synthetic USD bank", account: "0000123456" },
      ] },
  }) as OwnerAccount;
  assert.equal(transferText(revolut, "USD"), [
    "Получатель: Synthetic Holder",
    "Банк: Revolut",
    "IBAN: LT43325000012345678901",
    "BIC: REVOLT21",
    "Валюта: USD",
    "Банк-корреспондент: Synthetic USD bank",
    "BIC корреспондента: CHASUS33",
    "Счёт у корреспондента: 0000123456",
  ].join("\n"));
  const unknown = accountInput.safeParse({ ...revolut, requisites: { ...revolut.requisites,
    correspondents: [{ currency: "GBP", bic: "REVOLT21" }] } });
  assert.equal(unknown.success, false);
});

const ruCurrent = {
  id: "tbank", bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "employment", kind: "current",
  currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40817810600001234567", bik, correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
} as const;

test("российский текущий счёт: ключи проверяются, строка для перевода полная", () => {
  const account = accountInput.parse(ruCurrent) as OwnerAccount;
  assert.equal(maskOf(account), "•• 4567");
  assert.equal(transferText(account), [
    "Получатель: Синтетический Держатель",
    "Счёт: 40817810600001234567",
    "Банк: АО «Синтетический банк»",
    "БИК: 044525999",
    "Корр. счёт: 30101810600000000999",
    "ИНН банка: 7700000000",
    "КПП банка: 770001001",
  ].join("\n"));
  assert.equal(accountInput.safeParse({ ...ruCurrent, requisites: { ...ruCurrent.requisites, account: "40817810500001234567" } }).success, false);
  assert.equal(accountInput.safeParse({ ...ruCurrent, requisites: { ...ruCurrent.requisites,
    correspondentAccount: "30101810700000000999" } }).success, false);
});

test("кредитный счёт: реквизиты пополнения с номером договора, лимит", () => {
  const credit = accountInput.parse({
    ...ruCurrent, id: "tbank-credit", purpose: "personal", kind: "credit",
    requisites: { ...ruCurrent.requisites, account: "40702810700000004321" },
    credit: { contractNumber: "0123456789", limitMinor: "30000000",
      topUp: { account: "30232810300000000001", purpose: "Пополнение по договору 0123456789" } },
  }) as OwnerAccount;
  assert.equal(transferText(credit), [
    "Получатель: Синтетический Держатель",
    "Счёт: 30232810300000000001",
    "Банк: АО «Синтетический банк»",
    "БИК: 044525999",
    "Корр. счёт: 30101810600000000999",
    "ИНН банка: 7700000000",
    "КПП банка: 770001001",
    "Назначение платежа: Пополнение по договору 0123456789",
  ].join("\n"));
  const view = viewOf(credit, "owner");
  assert.deepEqual(view.credit, { limitMinor: "30000000", contractMask: "•• 6789" });
  assert.equal(accountInput.safeParse({ ...credit, credit: { ...credit.credit!, topUp: {
    account: "30232810300000000001", purpose: "Пополнение" } } }).success, false, "назначение без номера договора");
  assert.equal(accountInput.safeParse({ ...credit, credit: { ...credit.credit!, topUp: {
    account: "30232810400000000001", purpose: "Пополнение по договору 0123456789" } } }).success, false, "ключ транзитного счёта");
  assert.equal(accountInput.safeParse({ ...credit, credit: undefined }).success, false, "кредитному счёту нужен договор");
});

test("закрытый счёт без реквизитов допустим, открытый — нет", () => {
  const { requisites: _, ...bare } = sepa;
  assert.equal(accountInput.safeParse({ ...bare, id: "closed", openedOn: "2019-01-10", closedOn: "2024-05-01" }).success, true);
  assert.equal(accountInput.safeParse({ ...bare, id: "open" }).success, false);
  assert.equal(accountInput.safeParse({ ...bare, id: "bad", openedOn: "2024-05-02", closedOn: "2024-05-01" }).success, false);
});
