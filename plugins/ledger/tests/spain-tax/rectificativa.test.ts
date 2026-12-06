// Review 6 of the K1 audit, 1: the quota of a sale a filed 303 did not hold is an obligation of its own — «303 за IV квартал
// 2026 — autoliquidación rectificativa» — in the one distribution of tax payments, due as soon as possible: the budget of
// the current month, the cash flow, the reserve and the forecast count it. The owner records the rectificativa filed (day,
// result) through a preview and its token; the documents join the period's composition by a record of their own, the
// original list unchanged, and the obligation is paid by the usual rule. Synthetic data; the reviewer's N1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";
import { omittedSale } from "./omitted-sale.ts";
import { buildOmitted, moneyFigures } from "./omitted-profile.ts";

const pending = "Модель 303 · IV квартал 2026 — autoliquidación rectificativa: 52,50 € · возможна надбавка за просрочку — ст. 27 LGT, уточнить у бухгалтера";
const rows = async (call: any, month: string) => (await call("budget.month", { month })).ES.mandatory.rows
  .filter((row: any) => row.kind === "tax").map((row: any) => [row.title, row.minor, row.date, row.status]);

test("проверка 6, 1 (N1): 250,00 € + 52,50 € IVA импортированы после подачи 303 IV — обязательство rectificativa в бюджете января, cashflow и прогнозе; запись «подана» по токену", async t => {
  const { call } = await omittedSale(t, "ES");
  assert.deepEqual((await rows(call, "2027-01")).filter(([title]: string[]) => title.includes("rectificativa")), [[pending, "5250", "2027-01-25", "expected"]]);
  assert.match(JSON.stringify(await call("cashflow.view")), /IV квартал 2026 — autoliquidación rectificativa: 52,50 €/u);
  assert.match(JSON.stringify(await call("forecast.view")), /IV квартал 2026 — autoliquidación rectificativa: 52,50 €/u);
  const preview = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 });
  assert.deepEqual([preview.documents, preview.quotaMinor], [[{ key: "sale:arch:2026:2", date: "2026-11-30", title: "Cliente Síntesis", baseMinor: "25000",
    vatMinor: "5250" }], "5250"]);
  const input = { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor: "5250", confirmation: preview.token };
  assert.deepEqual(await call("spainTax.recordAmendment", input), { model: "303", year: 2026, quarter: 4, n: 1, documents: 1, changed: true });
  // Once: the same record again changes nothing; nothing is left to file.
  assert.deepEqual(await call("spainTax.recordAmendment", input), { model: "303", year: 2026, quarter: 4, n: 1, documents: 1, changed: false });
  await assert.rejects(call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 }), { message: "За IV квартал 2026 по 303 подавать нечего." });
  const first = await call("spainTax.quarter", { year: 2027, quarter: 1 });
  assert.deepEqual([first.complementary, first.issues.some((issue: string) => issue.startsWith("Не вошло в поданную 303"))], [undefined, false]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.equal(fourth.resultMinor, "21000");
  assert.match(fourth.afterFiling.note, /Rectificativa подана 25\.01\.2027 — 1, база 250,00 €, IVA 52,50 €, результат 52,50 €: состав после rectificativa — исходный список и эти документы\./u);
  assert.doesNotMatch(fourth.afterFiling.note, /Изменилось после подачи/u);
  const filed = "Модель 303 · IV квартал 2026 — autoliquidación rectificativa подана 25.01.2027: 52,50 €";
  assert.deepEqual((await rows(call, "2027-01")).filter(([title]: string[]) => title.includes("rectificativa")), [[filed, "5250", "2027-01-25", "expected"]]);
  // Paid by the usual rule: the archive's payment of 303 4T of exactly its amount.
  for (const record of [{ kind: "period", id: "p4", taxpayerId: "tp", year: 2026, code: "4T" },
    { kind: "document", id: "r4", periodId: "p4", name: "303-rect.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2027-01-25" },
    { kind: "declaration", id: "dr4", periodId: "p4", model: "303", formVersion: "2026", documentId: "r4", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null },
    { kind: "payment", id: "pr4", periodId: "p4", declarationId: "dr4", documentId: "r4", paidOn: "2027-01-26", minor: "5250", reference: "Recibo" }]) await call("taxArchive.add", record);
  assert.deepEqual((await rows(call, "2027-01")).filter(([title]: string[]) => title.includes("rectificativa")), [[filed, "5250", "2027-01-25", "paid"]]);
});

test("проверка 6, 1: 349 — complementaria подана — предупреждение и строка complementaria уходят", async t => {
  const { call } = await omittedSale(t, "DE");
  const preview = await call("spainTax.previewAmendment", { model: "349", year: 2026, quarter: 4 });
  assert.deepEqual([preview.documents.map((row: any) => [row.key, row.baseMinor]), preview.quotaMinor], [[["sale:arch:2026:2", "25000"]], "0"]);
  await call("spainTax.recordAmendment", { model: "349", year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor: null, confirmation: preview.token });
  const first = await call("spainTax.quarter", { year: 2027, quarter: 1 });
  assert.deepEqual([first.form349.complementary, first.form349.notes.some((note: string) => note.startsWith("Не вошло в поданную 349"))], [undefined, false]);
});

/** The monthly reserve of profiles 1–15 with the IV quarter's 303 due on 01.02.2027 (a third of the need, half a cent up). */
const monthly0102 = ["38319", "90562", "27861", "135641", "65525", "85179", "104320", "78816", "77393", "119011", "94427", "121292", "64584", "100204", "25543"];
const fixture = JSON.parse(readFileSync(new URL("./fixtures/omitted-2e388b8d.json", import.meta.url), "utf8")) as
  { figures: Record<string, { before: any; after: any }> };
test("проверка 6, 1: 15 профилей (303 III записана, затем августовский счёт) — резерв и «Свободно» как в 2e388b8d; квота — в бюджете текущего месяца", { timeout: 600_000 }, async t => {
  for (let seed = 1; seed <= 15; seed++) await t.test(`профиль ${seed}`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
    const host = await setup(t);
    const token = await host.unlock();
    const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
    const late = await buildOmitted(call, host.bb.storage.database() as never, seed);
    await late();
    const now = await moneyFigures(call);
    const was = fixture.figures[String(seed)].after;
    // The one difference from 2e388b8d: the 303 of the IV quarter is due on 01.02.2027 (30.01.2027 is a Saturday), so the
    // reserve is saved over December, January and February — three months, not two — and «Свободно» follows it.
    const monthly = monthly0102[seed - 1];
    assert.notEqual(monthly, was.setAside[".monthlyMinor"], `профиль ${seed}: эталон 2e388b8d`);
    assert.deepEqual([now.setAside, now.budget12.free, now.budget01.free],
      [{ ...was.setAside, ".monthlyMinor": monthly }, `-${monthly}`, `-${monthly}`], `профиль ${seed}`);
    // The quota moved from IV's 303 (due 01.02.2027 here, 30.01 in 2e388b8d, whose February held no tax) to its own
    // obligation due now: December holds it, January and February together no longer.
    const quota = BigInt(now.budget12.mandatory) - BigInt(was.budget12.mandatory);
    assert.ok(quota > 0n, `профиль ${seed}: квоты нет в бюджете декабря`);
    assert.equal(was.taxes[2], "0", `профиль ${seed}: февраль эталона`);
    const february = BigInt((await call("budget.month", { month: "2027-02" })).ES.mandatory.totalMinor);
    assert.equal(BigInt(was.budget01.mandatory) - BigInt(now.budget01.mandatory) - february, quota, `профиль ${seed}: январь и февраль`);
  });
});
