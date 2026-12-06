// Review 7 of the K1 audit, 4 and 8: the same token with another day or result is refused, as by other commands; a day or a
// result recorded by mistake is corrected by an explicit action with its preview — the obligation keeps its key, the
// journal keeps the values before. A rectificativa with result 0 or «a devolver» leaves no obligation and no debt.
// Synthetic data; the reviewer's Q3.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spainJournalTable } from "../../src/adapters/bb/spain-tax/schema.ts";
import { omittedSale } from "./omitted-sale.ts";

const period = { model: "303", year: 2026, quarter: 4 };
const rect = async (call: any) => (await call("budget.month", { month: "2027-01" })).ES.mandatory.rows.filter((row: any) => row.key.startsWith("303r:"))
  .map((row: any) => [row.key, row.title, row.minor, row.date]);

test("проверка 7, 4 (Q3): тот же токен с 99,99 / 24.01 — отказ; «Исправить запись» с предпросмотром меняет результат и день, ключ прежний, журнал хранит прежнее", async t => {
  const { call, db } = await omittedSale(t, "ES");
  const preview = await call("spainTax.previewAmendment", period);
  const record = { ...period, filedOn: "2027-01-25", resultMinor: "5250", confirmation: preview.token };
  await call("spainTax.recordAmendment", record);
  await assert.rejects(call("spainTax.recordAmendment", { ...record, filedOn: "2027-01-24", resultMinor: "9999" }),
    { message: "Эта rectificativa уже записана: подана 25.01.2027, результат 52,50 € — день или результат исправляются действием «Исправить запись»." });
  const fix = { ...period, n: 1, filedOn: "2027-01-24", resultMinor: "6000" };
  const plan = await call("spainTax.previewAmendmentFix", fix);
  assert.deepEqual([plan.before, plan.after], [{ filedOn: "2027-01-25", resultMinor: "5250" }, { filedOn: "2027-01-24", resultMinor: "6000" }]);
  assert.deepEqual(await call("spainTax.fixAmendment", { ...fix, confirmation: plan.token }), { ...period, n: 1, changed: true });
  assert.deepEqual(await call("spainTax.fixAmendment", { ...fix, confirmation: plan.token }), { ...period, n: 1, changed: false });
  assert.deepEqual(await rect(call), [["303r:2026:4:1", "Модель 303 · IV квартал 2026 — autoliquidación rectificativa подана 24.01.2027: 60,00 €", "6000", "2027-01-24"]]);
  const journal = db.prepare(`SELECT detail FROM ${spainJournalTable} WHERE action='fixAmendment'`).all().map((row: any) => JSON.parse(String(row.detail)));
  assert.deepEqual(journal, [{ ...period, n: 1, before: { filedOn: "2027-01-25", resultMinor: "5250" }, after: { filedOn: "2027-01-24", resultMinor: "6000" } }]);
});

test("проверка 7, 8: rectificativa с результатом 0 — обязательства нет; с результатом −10,00 («a devolver») — ни обязательства, ни долга", async t => {
  for (const resultMinor of ["0", "-1000"]) {
    await t.test(resultMinor, async t => {
      const { call } = await omittedSale(t, "ES");
      assert.equal((await rect(call)).length, 1);
      const preview = await call("spainTax.previewAmendment", period);
      await call("spainTax.recordAmendment", { ...period, filedOn: "2027-01-25", resultMinor, confirmation: preview.token });
      assert.deepEqual(await rect(call), []);
      const reserve = (await call("cashflow.view")).setAside.neededMinor;
      assert.equal(reserve, "21000", "резерв — только 303 IV");
    });
  }
});

// Review 8 of the K1 audit, 2: correcting the result to 0 (or «a devolver») removes the obligation and with it the owner's word
// on its payment; the preview says so before the correction, never silently.
test("проверка 8, 2: списание привязано к rectificativa, исправление результата на 0 — предпросмотр предупреждает, что слово владельца перестанет действовать", async t => {
  const { call } = await omittedSale(t, "ES");
  const { id: account } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  const content = "id,date,amount,currency,description\nt1,2027-01-25,-60.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111\n";
  await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: (await call("accounts.previewImport", { id: account, format: "csv", content })).token });
  await call("budget.taxLink", { obligation: "303r:2026:4:1", debits: [{ account, id: "t1" }] });
  const preview = await call("spainTax.previewAmendment", period);
  await call("spainTax.recordAmendment", { ...period, filedOn: "2027-01-25", resultMinor: "7350", confirmation: preview.token });
  const words = "Слово владельца об оплате этой rectificativa (выбранное списание) перестанет действовать: обязательства не будет. "
    + "Списание снова свободно и может стать кандидатом других сроков — проверьте их после исправления.";
  for (const resultMinor of ["0", "-1000"]) {
    const plan = await call("spainTax.previewAmendmentFix", { ...period, n: 1, filedOn: "2027-01-24", resultMinor });
    assert.equal(plan.warning, words, resultMinor);
  }
  assert.equal((await call("spainTax.previewAmendmentFix", { ...period, n: 1, filedOn: "2027-01-24", resultMinor: "6000" })).warning, null);
  // «Оплачено иначе» is a word too.
  await call("budget.taxUnlink", { obligation: "303r:2026:4:1" });
  await call("budget.taxLink", { obligation: "303r:2026:4:1", mark: "paid_elsewhere" });
  assert.equal((await call("spainTax.previewAmendmentFix", { ...period, n: 1, filedOn: "2027-01-24", resultMinor: "0" })).warning,
    "Слово владельца об оплате этой rectificativa («оплачено иначе») перестанет действовать: обязательства не будет.");
  // No word: nothing to warn of.
  await call("budget.taxUnlink", { obligation: "303r:2026:4:1" });
  assert.equal((await call("spainTax.previewAmendmentFix", { ...period, n: 1, filedOn: "2027-01-24", resultMinor: "0" })).warning, null);
});
