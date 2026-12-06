// A correction's period is decided by the day it was made against the day its quarter was filed (review 2 of the K1
// audit, 1): made before the filing — in the original quarter (the filed form holds it), after — in its own period.
// A filing later never moves what was placed. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { issuedBilling } from "../../src/adapters/bb/composition/financials.ts";
import { openBillingStore } from "../../src/adapters/bb/billing/store.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "./fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
/** The AEAT archive holds the models of the quarter as filed on `on` (the document's date; null — not known). */
export async function fileOn(stand: Stand, year: number, quarter: number, models: ("303" | "349")[], on: string | null) {
  const period = `p${year}-${quarter}-${randomUUID().slice(0, 8)}`;
  await stand.call("taxArchive.add", { kind: "period", id: period, taxpayerId: "biz", year, code: `${quarter}T` });
  for (const model of models) {
    await stand.call("taxArchive.add", { kind: "document", id: `${period}-${model}`, periodId: period, name: `${model}-${quarter}T.pdf`,
      contentType: "application/pdf", contentBase64: "YWJj", issuedOn: on });
    await stand.call("taxArchive.add", { kind: "declaration", id: `${period}-d${model}`, periodId: period, model, formVersion: String(year),
      documentId: `${period}-${model}`, filingYear: year, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  }
}
export async function rectify(stand: Stand, id: string, on: string, minor: string) {
  const input = { id: id.slice("manual:".length), on, reason: "Скидка", lines: [{ index: 0, minor }] };
  return stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
}
export function port(stand: Stand) {
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const contract = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } };
  const client = { kind: "client", id: "client", name: "Синтетический клиент" };
  const registry = { list: () => ({ items: [contract, client], next: null }) } as never;
  return issuedBilling(openBillingStore(db), registry, { id: "owner", role: "owner" } as never, { contractId: "deal", billingProjectId: "proj" } as never, db);
}
export const figures = async (stand: Stand, year: number, quarter: number) => {
  const view = await stand.call("spainTax.quarter", { year, quarter });
  // 303: the sales it counts (a row of 349 only is not in it).
  const sales = view.rows.filter((row: any) => row.kind === "sale" && row.form !== "349");
  return { base: sales.reduce((sum: bigint, row: any) => sum + BigInt(row.baseMinor), 0n), quota: sales.reduce((sum: bigint, row: any) => sum + BigInt(row.outputMinor), 0n),
    s349: view.form349.rows.map((row: any) => row.baseMinor), r349: (view.form349.rectifications ?? []).map((row: any) => [row.declaredMinor, row.correctedMinor]), issues: view.issues as string[] };
};

test("проверка 2, 1: счёт 6 400,00 € от 05.12, исправление −45,32 € 10.01 до подачи IV — после подачи IV 303 и 349 IV остаются 6 354,68, в I ничего", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "640000" }]);
  await stand.travel("2027-01-10");
  await rectify(stand, invoice.id, "2027-01-10", "-4532");
  const before = await figures(stand, 2026, 4);
  assert.deepEqual([before.base, before.s349], [635468n, ["635468"]]);
  await stand.travel("2027-01-25");
  await fileOn(stand, 2026, 4, ["303", "349"], "2027-01-25");
  const fourth = await figures(stand, 2026, 4);
  const first = await figures(stand, 2027, 1);
  assert.deepEqual([fourth.base, fourth.s349], [635468n, ["635468"]]);
  assert.deepEqual([first.base, first.s349, first.r349], [0n, [], []]);
  // The package: R/1 stays in IV, never in I.
  const billing = port(stand);
  const ids = (from: string, until: string) => [...billing.readIssued({ projectId: "proj", from, until })].map(row => row.number);
  assert.deepEqual([ids("2026-10-01", "2027-01-01"), ids("2027-01-01", "2027-04-01")], [["DEAL/2026/1", "DEAL/2027/R/1"], []]);
  // A correction after the filing: in its own period, with the rectification of 349.
  await stand.travel("2027-02-03");
  await rectify(stand, invoice.id, "2027-02-03", "-1000");
  const after = await figures(stand, 2027, 1);
  assert.deepEqual([after.base, after.r349], [-1000n, [["635468", "634468"]]]);
  assert.deepEqual((await figures(stand, 2026, 4)).s349, ["635468"]);
});

test("проверка 2, 1: квартал отмечен поданным без даты — исправление не угадывается: считается после подачи, квартал и пакет предупреждают", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "640000" }]);
  await stand.travel("2027-01-10");
  await rectify(stand, invoice.id, "2027-01-10", "-4532");
  await fileOn(stand, 2026, 4, ["303"], null);
  const text = "303 за IV квартал 2026 отмечена поданной без даты подачи: Ledger не знает, вошли ли в неё исправления, сделанные позже квартала, "
    + "и относит их к периоду исправления — укажите дату документа в архиве AEAT.";
  assert.ok((await figures(stand, 2026, 4)).issues.includes(text));
  assert.ok((await figures(stand, 2027, 1)).issues.includes(text));
  const rows = [...port(stand).readIssued({ projectId: "proj", from: "2027-01-01", until: "2027-04-01" })];
  assert.deepEqual(rows.map(row => [row.number, row.note]), [["DEAL/2027/R/1",
    "No consta la fecha de presentación del 303 del 4T 2026: confirmar el trimestre en que se declara esta rectificación."]]);
});

test("проверка 2, 1, свойство: на 200 случайных наборах поданный IV после подачи не меняется ни от каких последующих действий, документ — ровно в одном пакете", { timeout: 900_000 }, async t => {
  // mulberry32: a fixed seed, every bit usable (a plain LCG modulo 2^31 repeats its low bits: n % 4 stuck at 0).
  let seed = 20261207;
  const next = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % n;
  };
  const day = (base: string, offset: number) => new Date(Date.parse(`${base}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  let refusals = 0;
  for (let round = 0; round < 200; round++) await t.test(`раунд ${round}`, async t => {
    const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
    const invoices: { id: string }[] = [];
    // December invoices in the series' order of dates.
    const december = Array.from({ length: 1 + next(3) }, () => day("2026-12-01", next(20))).sort();
    for (const [index, on] of december.entries()) invoices.push(await stand.issue(on, [{ description: "Работы", minor: String(5000 + next(500000)) }], {}, index === 0));
    // January: actions on random days around the filing of IV (both models, or 303 only).
    const filingDay = day("2027-01-03", next(27));
    const actions = Array.from({ length: 1 + next(4) }, () => day("2027-01-02", next(40))).sort();
    let filed = false;
    let models: ("303" | "349")[] = ["303", "349"];
    // Only what was filed must hold: 303's base and quota, 349's lines when 349 was filed too.
    const filedFigures = (value: Awaited<ReturnType<typeof figures>>) => [value.base, value.quota, models.includes("349") ? value.s349 : null];
    let atFiling: Awaited<ReturnType<typeof figures>> | null = null;
    let packageAtFiling: string[] = [];
    const billing = port(stand);
    const ids = (from: string, until: string) => [...billing.readIssued({ projectId: "proj", from, until })].map(row => row.id);
    let started2027 = false;
    for (const on of [...actions, filingDay].sort()) {
      if (!filed && on >= filingDay) {
        await stand.travel(filingDay);
        // What the owner files is what IV shows just before: the filing itself changes nothing.
        const shown = await figures(stand, 2026, 4);
        const shownPackage = ids("2026-10-01", "2027-01-01");
        models = next(3) === 0 ? ["303"] : ["303", "349"];
        await fileOn(stand, 2026, 4, models, filingDay);
        filed = true;
        atFiling = await figures(stand, 2026, 4);
        packageAtFiling = ids("2026-10-01", "2027-01-01");
        assert.deepEqual(filedFigures(atFiling), filedFigures(shown), `раунд ${round}: подача изменила IV`);
        assert.deepEqual(packageAtFiling, shownPackage, `раунд ${round}: подача изменила пакет IV`);
        if (on === filingDay && !actions.includes(on)) continue;
      }
      await stand.travel(on);
      const kind = next(4);
      try {
        if (kind === 0 && !started2027) {
          // A January invoice: its operation in December only while IV is not filed.
          const extra = filed ? {} : { operationOn: day("2026-12-01", next(30)) };
          invoices.push(await stand.issue(on, [{ description: "Работы", minor: String(1000 + next(90000)) }], extra, true));
          started2027 = true;
        } else if (kind === 1) {
          const target = invoices[next(invoices.length)];
          const input = { id: target.id.slice("manual:".length), on, reason: "Ошибка" };
          await stand.call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewVoid", input)).token });
        } else {
          await rectify(stand, invoices[next(invoices.length)].id, on, "-" + String(1 + next(3000)));
        }
      } catch {
        refusals++; // more than the line has left, an invoice voided already, a date in the filed quarter
      }
    }
    if (!filed) {
      await stand.travel(filingDay > actions.at(-1)! ? filingDay : actions.at(-1)!);
      await fileOn(stand, 2026, 4, ["303", "349"], filingDay);
      atFiling = await figures(stand, 2026, 4);
      packageAtFiling = ids("2026-10-01", "2027-01-01");
    }
    const after = await figures(stand, 2026, 4);
    assert.deepEqual(filedFigures(after), filedFigures(atFiling!), `раунд ${round}: поданный IV изменился`);
    const fourth = ids("2026-10-01", "2027-01-01");
    const first = ids("2027-01-01", "2027-04-01");
    for (const id of packageAtFiling) assert.ok(fourth.includes(id) && !first.includes(id), `раунд ${round}: ${id} ушёл из пакета IV`);
    assert.equal(new Set([...fourth, ...first]).size, fourth.length + first.length, `раунд ${round}: документ в двух пакетах`);
  });
  assert.ok(refusals < 400, `законных отказов слишком много: ${refusals}`);
});
