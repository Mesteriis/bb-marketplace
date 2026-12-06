// Review 7 of the K1 audit, 1–2, property: 300 random sets with several rectificativas of one period and one day, bank tax
// debits and the owner's word on a rectificativa — the budget, the forecast and the reserve give one sum of taxes; each
// rectificativa is a row of its own; the owner's word leaves its row in a definite state, never «требует сверки» — but
// for the rest of a debit less than Ledger's estimate of a rectificativa not yet recorded (the second queue's rule).
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";
import { generator } from "./archive-profile.ts";

const sepa = { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" };

test("проверка 7, 1–2, свойство: 300 наборов — бюджет, прогноз и резерв дают одну сумму; строки rectificativa раздельны; слово владельца даёт определённое состояние", { timeout: 1_800_000 }, async t => {
  let words = 0;
  let twoOfOneDay = 0;
  let partial = 0;
  for (let round = 0; round < 300; round++) await t.test(`набор ${round}`, async t => {
    const next = generator(20261212 + round);
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-25T10:00:00Z") });
    const host = await setup(t);
    const token = await host.unlock();
    const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
    const db = host.bb.storage.database() as unknown as { prepare(sql: string): { run(...values: unknown[]): unknown } };
    await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
    await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxKind: "es_business", taxId: "B00000000" });
    await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
    let number = 0;
    const sale = () => db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')")
      .run(++number, `2026-${10 + next(3)}`, String(1_000 + next(300_000)));
    sale();
    const filing = { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-20" };
    await call("spainTax.recordFiling", { ...filing, choices: {}, confirmation: (await call("spainTax.previewFiling", filing)).token });
    // Rounds of omitted sales, each perhaps recorded «подана»: several rectificativas of one period, all of today.
    for (let step = 0; step < 1 + next(3); step++) {
      for (let count = 0; count < 1 + next(2); count++) sale();
      if (next(2)) {
        const preview = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 });
        const resultMinor = [preview.quotaMinor, String(1 + next(20_000)), "0"][next(3)];
        await call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor, confirmation: preview.token });
      }
    }
    const debits = Array.from({ length: next(4) }, (_, index) => `t${index},2027-01-${String(20 + next(6)).padStart(2, "0")},-${(1 + next(30_000)) / 100},EUR,Pago de impuestos · Nrc. 000${index}`);
    let account: string | null = null;
    if (debits.length) {
      account = (await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current", currencies: ["EUR"],
        requisites: sepa })).id;
      const content = ["id,date,amount,currency,description", ...debits].join("\n") + "\n";
      await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: (await call("accounts.previewImport", { id: account, format: "csv", content })).token });
    }
    const taxRows = async () => (await call("budget.month", { month: "2027-01" })).ES.mandatory.rows.filter((row: any) => row.kind === "tax");
    const rect = (await taxRows()).filter((row: any) => row.key.startsWith("303r:"));
    assert.equal(new Set(rect.map((row: any) => row.key)).size, rect.filter((row: any) => !row.key.endsWith(":paid")).length, `набор ${round}: ключи строк`);
    if (rect.length > 1) twoOfOneDay++;
    // The owner's word on a rectificativa waiting for it: its row is then paid or a debt, nothing else.
    const waiting = rect.find((row: any) => row.status === "review");
    if (waiting) {
      const kind = next(3);
      const word = kind === 0 ? { obligation: waiting.reconcile.obligation, debits: [waiting.reconcile.candidates[next(waiting.reconcile.candidates.length)]].map((row: any) => ({ account: row.account, id: row.id })) }
        : { obligation: waiting.reconcile.obligation, mark: kind === 1 ? "paid_elsewhere" : "unpaid" };
      const result = await call("budget.taxLink", word).catch((error: Error) => error);
      if (!(result instanceof Error)) {
        words++;
        const after = (await taxRows()).filter((row: any) => row.reconcile?.obligation === waiting.reconcile.obligation);
        // The second queue's rule (review 1 of the payment rule): a debit the owner chose that is less than Ledger's estimate
        // of an obligation not yet recorded as filed pays its part; the rest «требует сверки», never a debt silently.
        const lessThanEstimate = (row: any) => "debits" in word && row.status === "review" && !row.title.includes("подана")
          && /^Оплачено .+: остаток требует сверки\. Требует сверки: выбранное списание меньше оценки Ledger на .+, поданная сумма не внесена — внесите результат подачи или отметьте «оплачено иначе»\.$/u.test(row.note ?? "")
          && after.some((other: any) => other.status === "paid" && other.key === `${row.key}:paid`);
        if (after.some(lessThanEstimate)) partial++;
        assert.ok(after.length && after.every((row: any) => row.status !== "review" || lessThanEstimate(row)), `набор ${round}: после слова владельца ${JSON.stringify(after.map((row: any) => row.status))}`);
      } else assert.match(result.message, /уже выбрано для срока/u, `набор ${round}: отказ слова`);
    }
    // One sum of taxes: every obligation here is due in January, but the 303 of the IV quarter — on 01.02.2027 (30.01.2027
    // is a Saturday): January and February together.
    const months = ["2027-01", "2027-02"];
    const budgets = await Promise.all(months.map(async month => (await call("budget.month", { month })).ES.mandatory));
    const budget = budgets.reduce((sum, row) => sum + BigInt(row.leftMinor), 0n).toString();
    const reserve = (await call("cashflow.view")).setAside?.neededMinor ?? "0";
    const forecastRows = (await call("forecast.view")).ES.base.rows;
    assert.deepEqual(forecastRows.slice(0, 2).map((row: any) => row.month), months, `набор ${round}: месяцы прогноза`);
    const forecast = (BigInt(forecastRows[0].taxesMinor) + BigInt(forecastRows[1].taxesMinor)).toString();
    const all = [...await taxRows(), ...budgets[1].rows.filter((row: any) => row.kind === "tax")];
    assert.ok(budgets[1].rows.filter((row: any) => row.kind === "tax").every((row: any) => row.key === "303:2027-02-01"), `набор ${round}: в феврале только 303 IV`);
    const left = all.filter((row: any) => row.status !== "paid").reduce((sum: bigint, row: any) => sum + BigInt(row.minor), 0n).toString();
    assert.deepEqual([budget, forecast, reserve], [left, left, left], `набор ${round}: строки ${left}, бюджет ${budget}, прогноз ${forecast}, резерв ${reserve}`);
  });
  console.log(`слов владельца ${words}, из них списание меньше оценки ${partial}, наборов с двумя rectificativa ${twoOfOneDay}`);
  assert.ok(words >= 30 && twoOfOneDay >= 60, `слов владельца ${words}, наборов с двумя rectificativa ${twoOfOneDay}`);
});
