// Review 6 of the K1 audit, 5, property: on 300 random sets — sales of IV, the filing of 303 (and 349 for an EU client)
// recorded, then sales of IV imported after it and sales of I — IV + I + rectificativa (complementaria) give the total;
// each quota is in exactly one obligation before «подана» is recorded and in no other after; what was filed stays as filed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";
import { generator } from "./archive-profile.ts";

const quota = (base: bigint) => (base * 21n + 50n) / 100n;
const sum = (list: readonly bigint[]) => list.reduce((value, item) => value + item, 0n);

test("проверка 6, 5, свойство: 300 наборов — IV + I + rectificativa = итог, квота ровно в одном обязательстве до и после записи «подана», поданное не меняется", { timeout: 1_800_000 }, async t => {
  let recorded = 0;
  let pendingSeen = 0;
  for (let round = 0; round < 300; round++) await t.test(`набор ${round}`, async t => {
    const next = generator(20261210 + round);
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-25T10:00:00Z") });
    const host = await setup(t);
    const token = await host.unlock();
    const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
    const db = host.bb.storage.database() as unknown as { prepare(sql: string): { run(...values: unknown[]): unknown } };
    const eu = next(3) === 0;
    await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
    await call("registry.add", eu ? { kind: "client", id: "cl", businessId: "biz", name: "Kunde Synthese GmbH", country: "DE", taxKind: "eu_business", taxId: "DE999999999" }
      : { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxKind: "es_business", taxId: "B00000000" });
    await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
    let number = 0;
    const sale = (month: string) => {
      const base = BigInt(1_000 + next(500_000));
      db.prepare("INSERT INTO imported_invoices VALUES ('arch', ?, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')")
        .run(Number(month.slice(0, 4)), ++number, month, base.toString());
      return base;
    };
    const fourth = Array.from({ length: 1 + next(3) }, () => sale(`2026-${10 + next(3)}`));
    for (const model of eu ? ["303", "349"] as const : ["303"] as const) {
      const filing = { model, year: 2026, quarter: 4, filedOn: "2027-01-20" };
      const preview = await call("spainTax.previewFiling", filing);
      await call("spainTax.recordFiling", { ...filing, choices: {}, confirmation: preview.token });
    }
    const filedIv = await call("spainTax.quarter", { year: 2026, quarter: 4 });
    // After the filing: sales of IV the filed form never had, and sales of I.
    const late = Array.from({ length: 1 + next(3) }, () => sale(`2026-${10 + next(3)}`));
    const first = Array.from({ length: next(3) }, () => sale("2027-01"));
    const lateQuota = eu ? 0n : sum(late.map(quota));
    const taxRows = async (month: string) => (await call("budget.month", { month })).ES.mandatory.rows.filter((row: any) => row.kind === "tax");
    const rectRows = async () => (await taxRows("2027-01")).filter((row: any) => row.title.includes("autoliquidación rectificativa"));
    // Before «подана»: the quota in exactly one obligation, not in I's 303.
    const before = await rectRows();
    if (lateQuota > 0n) {
      pendingSeen++;
      assert.deepEqual(before.map((row: any) => row.minor), [lateQuota.toString()], `набор ${round}: обязательство до записи`);
    } else assert.deepEqual(before, [], `набор ${round}: лишнее обязательство`);
    const april = (await taxRows("2027-04")).filter((row: any) => row.title.startsWith("Модель 303 · I квартал"));
    const firstQuota = eu ? 0n : sum(first.map(quota));
    assert.deepEqual(april.map((row: any) => row.minor), firstQuota > 0n ? [firstQuota.toString()] : [], `набор ${round}: 303 I`);
    // The owner records the rectificativa (and the complementaria) filed — or not.
    let amended = 0n;
    if (next(2)) {
      for (const model of eu ? ["303", "349"] as const : ["303"] as const) {
        const preview = await call("spainTax.previewAmendment", { model, year: 2026, quarter: 4 });
        await call("spainTax.recordAmendment", { model, year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor: model === "303" ? preview.quotaMinor : null,
          confirmation: preview.token });
        if (model === "303") amended = sum(preview.documents.map((row: any) => BigInt(row.baseMinor)));
      }
      recorded++;
      const after = await rectRows();
      assert.deepEqual(after.map((row: any) => [row.minor, row.title.includes("подана")]), lateQuota > 0n ? [[lateQuota.toString(), true]] : [],
        `набор ${round}: обязательство после записи`);
    }
    // Totals: what IV filed + I + what is still apart + what the rectificativa filed = every sale.
    const iv = await call("spainTax.quarter", { year: 2026, quarter: 4 });
    const i = await call("spainTax.quarter", { year: 2027, quarter: 1 });
    const bases = (rows: any[]) => sum(rows.filter(row => row.kind === "sale" && !row.late303).map(row => BigInt(row.baseMinor)));
    const apart = sum((i.complementary ?? []).map((row: any) => BigInt(row.baseMinor)));
    assert.equal(bases(iv.rows) + bases(i.rows) + apart + amended, sum([...fourth, ...late, ...first]), `набор ${round}: итог 303`);
    if (eu) {
      const s349 = (view: any) => sum(view.form349.rows.map((row: any) => BigInt(row.baseMinor)));
      const c349 = sum((i.form349.complementary ?? []).map((row: any) => BigInt(row.baseMinor)));
      assert.equal(s349(iv) + s349(i) + c349 + (amended ? sum(late) : 0n), sum([...fourth, ...late, ...first]), `набор ${round}: итог 349`);
    }
    // What was filed stays as filed.
    assert.deepEqual([iv.resultMinor, iv.boxes, iv.form349], [filedIv.resultMinor, filedIv.boxes, filedIv.form349], `набор ${round}: поданный IV изменился`);
  });
  assert.ok(recorded >= 100 && pendingSeen >= 150, `записей «подана» ${recorded}, обязательств до записи ${pendingSeen}`);
});
