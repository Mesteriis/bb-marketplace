// Review 4 of the K1 audit, 1–2: a declaration in the AEAT archive whose filing is not recorded protects its quarter.
// When it enters the archive, a provisional list of the quarter's documents is written once («по документу архива», the
// document's day): from then on the quarter's figures do not move; what comes later is listed «подача не подтверждена» and
// counted nowhere until the owner records the filing — the one allowed change, after which the list is fixed. A later
// operation outside a filed 349 is no line of the next 349's sum: it is said apart, a complementaria of its own period.
// Synthetic data; literals of the reviewer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { spainJournalTable } from "../../src/adapters/bb/spain-tax/schema.ts";
import { setup } from "../server/fixture.ts";
import { buildProfile, figures } from "./archive-profile.ts";

type Host = Awaited<ReturnType<typeof setup>>;
async function stand(t: Parameters<typeof setup>[0]) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  return { host, call, db: host.bb.storage.database() as unknown as ImportDatabase };
}
type Call = Awaited<ReturnType<typeof stand>>["call"];

const purchase = (id: string, date: string, base: number, regime: "es_vat" | "eu_reverse" = "es_vat") => async (call: Call) => {
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other", date,
    minor: String(regime === "es_vat" ? base * 1.21 : base), currency: "EUR", basis: "Licencia (sintética)",
    ...regime === "es_vat" ? { vat: { baseMinor: String(base), rate: "21", vatMinor: String(base * 0.21) } } : {} } });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime, supplierName: "Synthtools SL",
    country: regime === "es_vat" ? "ES" : "IE", vatNumber: regime === "es_vat" ? null : "IE9999999X", reference: id });
};
async function archive(call: Call, model: "303" | "349", id: string, issuedOn: string) {
  await call("taxArchive.add", { kind: "period", id: "per3", taxpayerId: "tp", year: 2026, code: "3T" }).catch(() => undefined);
  await call("taxArchive.add", { kind: "document", id: `${id}-doc`, periodId: "per3", name: `${model}.pdf`, contentType: "application/pdf", issuedOn,
    contentBase64: Buffer.from(`%PDF-${model}`).toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id, periodId: "per3", documentId: `${id}-doc`, model, formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
}
const filedRow = (db: ImportDatabase, key: string) => {
  const row = db.prepare("SELECT body FROM ledger_filed_periods WHERE id=?").get(key);
  return row ? JSON.parse(String(row.body)) : null;
};
const record = async (call: Call, model: "303" | "349", filedOn: string, choose: Record<string, "in" | "out">) => {
  const preview = await call("spainTax.previewFiling", { model, year: 2026, quarter: 3, filedOn });
  const choices = Object.fromEntries(preview.choose.map((row: { key: string }) => [row.key, choose[row.key] ?? "in"]));
  await call("spainTax.recordFiling", { model, year: 2026, quarter: 3, filedOn, choices, confirmation: preview.token });
  return preview;
};
const keys = (list: { key: string }[]) => list.map(row => row.key);

test("проверка 4, 1: 303 III в архиве, подача не записана, поздний чек 20.09 (200,00 / 42,00) — III остаётся −21,00, чек «подача не подтверждена», IV не меняется; запись подачи — единственный переход", async t => {
  const { call, db } = await stand(t);
  await purchase("first", "2026-09-11", 10_000)(call);
  await archive(call, "303", "dec303", "2026-10-20");
  const provisional = filedRow(db, "303:2026:3");
  assert.deepEqual([provisional.provisional, provisional.filedOn, provisional.documents], [true, "2026-10-20", ["purchase:first"]]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  await purchase("late", "2026-09-20", 20_000)(call);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.equal(third.resultMinor, "-2100");
  assert.deepEqual(third.afterFiling.rows.map((row: any) => [row.id, row.baseMinor, row.vatMinor]), [["late", "20000", "4200"]]);
  assert.match(third.afterFiling.note, /^В архиве AEAT есть декларация 303 \(документ от 20\.10\.2026\), подача не записана: состав взят предварительно/u);
  assert.match(third.afterFiling.note, /Не вошло в предварительный состав — 1, база 200,00\s€, IVA 42,00\s€: подача не подтверждена — не учтено ни в одном периоде, пока вы не запишете подачу\./u);
  assert.ok(third.issues.includes("303 за III квартал 2026: в архиве AEAT есть декларация, подача не записана — подтвердите состав в «Подаче декларации»."));
  // IV's figures do not move; it says what it will count if the owner's record says the filed form did not have it (review 5).
  const money = (view: any) => ({ rows: view.rows, boxes: view.boxes, form349: view.form349, resultMinor: view.resultMinor });
  const fourthNow = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(money(fourthNow), money(fourth));
  assert.ok(fourthNow.issues.includes("Удержано до записи подачи 303 за III квартал 2026 — 1, база 200,00 €, IVA 42,00 €: если не вошло в поданную форму, "
    + "после записи подачи будет учтено в этом квартале."));
  // The document entering the archive again (another copy, another day) does not write the list again.
  await archive(call, "303", "dec303-copy", "2026-11-05");
  assert.deepEqual(filedRow(db, "303:2026:3"), provisional);
  // The owner records the filing: what the provisional list did not hold is the owner's to choose, whatever its date.
  const preview = await record(call, "303", "2026-10-20", { "purchase:late": "out" });
  assert.deepEqual([keys(preview.included), keys(preview.choose), keys(preview.excluded)], [["purchase:first"], ["purchase:late"], []]);
  const confirmed = filedRow(db, "303:2026:3");
  assert.deepEqual([confirmed.provisional, confirmed.filedOn, confirmed.documents], [undefined, "2026-10-20", ["purchase:first"]]);
  const after = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.equal(after.resultMinor, "-2100");
  assert.match(after.afterFiling.note, /Не вошло в декларацию — 1, база 200,00\s€, IVA 42,00\s€: учтено в периоде исправления\./u);
  assert.equal(after.issues.some((issue: string) => issue.includes("подача не записана")), false);
  const moved = (await call("spainTax.quarter", { year: 2026, quarter: 4 })).rows.filter((row: any) => row.id === "late");
  assert.deepEqual(moved.map((row: any) => [row.date, row.deductibleMinor]), [["2026-10-01", "4200"]]);
  // Recorded: fixed — a second record is refused, the journal keeps the provisional list it replaced.
  await assert.rejects(call("spainTax.previewFiling", { model: "303", year: 2026, quarter: 3, filedOn: "2026-10-20" }),
    { message: "Подача 303 за III квартал 2026 уже записана." });
  const journal = db.prepare(`SELECT detail FROM ${spainJournalTable} WHERE action='recordFiling'`).all().map(row => JSON.parse(String(row.detail)));
  assert.deepEqual(journal, [{ model: "303", year: 2026, quarter: 3, filedOn: "2026-10-20", documents: 1,
    replaced: { basis: "archive", filedOn: "2026-10-20", documents: 1 } }]);
});

test("проверка 4, 1–2: 349 III в архиве — поздняя продажа ЕС и поздняя покупка ЕС не меняют 349 III; после записи «не вошло» — complementaria за III, не в сумме IV", async t => {
  const { call, db } = await stand(t);
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Kunde Synthese GmbH", country: "DE", taxKind: "eu_business", taxId: "DE999999999" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const sale = (number: number, period: string, minor: string) =>
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')").run(number, period, minor);
  sale(1, "2026-09", "500000");
  await archive(call, "303", "dec303", "2026-10-20");
  await archive(call, "349", "dec349", "2026-10-20");
  const money = (view: any) => ({ rows: view.rows, boxes: view.boxes, form349: view.form349, resultMinor: view.resultMinor });
  const fourth = money(await call("spainTax.quarter", { year: 2026, quarter: 4 }));
  sale(2, "2026-08", "100000");
  await purchase("late-eu", "2026-09-20", 30_000, "eu_reverse")(call);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.form349.rows.map((row: any) => [row.key, row.baseMinor]), [["S", "500000"]]);
  assert.deepEqual(money(await call("spainTax.quarter", { year: 2026, quarter: 4 })), fourth);
  for (const model of ["349", "303"] as const) {
    const preview = await record(call, model, "2026-10-20", { "sale:arch:2026:2": "out", "purchase:late-eu": "out" });
    assert.deepEqual(keys(preview.choose), ["sale:arch:2026:2", "purchase:late-eu"]);
  }
  assert.deepEqual((await call("spainTax.quarter", { year: 2026, quarter: 3 })).form349.rows.map((row: any) => [row.key, row.baseMinor]), [["S", "500000"]]);
  const next = (await call("spainTax.quarter", { year: 2026, quarter: 4 })).form349;
  assert.deepEqual(next.rows, []);
  assert.deepEqual(next.rectifications, undefined);
  assert.deepEqual(next.complementary, [
    { key: "I", country: "IE", vatNumber: "IE9999999X", name: "Synthtools SL", year: 2026, period: "3T", baseMinor: "30000" },
    { key: "S", country: "DE", vatNumber: "DE999999999", name: "Kunde Synthese GmbH", year: 2026, period: "3T", baseMinor: "100000" },
  ]);
  assert.deepEqual(next.notes.filter((note: string) => note.startsWith("Не вошло")), ["Не вошло в поданную 349 за 3T 2026 — «Synthtools SL», ключ I, база 300,00 €: подаётся complementaria за тот период "
    + "(ст. 78–81 RIVA, Orden EHA/769/2010), в сумму этого квартала не входит.",
  "Не вошло в поданную 349 за 3T 2026 — «Kunde Synthese GmbH», ключ S, база 1 000,00 €: подаётся complementaria за тот период "
    + "(ст. 78–81 RIVA, Orden EHA/769/2010), в сумму этого квартала не входит."]);
});

const fixture = JSON.parse(readFileSync(new URL("./fixtures/archive-late-b38d3f11.json", import.meta.url), "utf8")) as { figures: Record<string, unknown> };
test("проверка 4, 1: 15 случайных профилей — 303 III и IV, бюджет, резерв и налоги прогноза после позднего чека как в b38d3f11 и как до него", { timeout: 600_000 }, async t => {
  for (let seed = 1; seed <= 15; seed++) await t.test(`профиль ${seed}`, async t => {
    const { call, db } = await stand(t);
    const late = await buildProfile(call, db, seed);
    const before = await figures(call);
    await late();
    const after = await figures(call);
    assert.deepEqual(after, before, `профиль ${seed}: поздний чек изменил цифры`);
    // Merged with the second queue (item 21): the IV quarter is due on 01.02.2027, so the same reserve (`neededMinor`, as in
    // b38d3f11) is set aside over three months, not two — the monthly share and «Свободно» follow; nothing else moves.
    const spread = (value: Record<string, unknown>) => JSON.parse(JSON.stringify(value, (key, item) =>
      key === ".monthlyMinor" || key === ".ES.freeMinor" ? undefined : item));
    assert.deepEqual(spread(after), spread(fixture.figures[String(seed)] as Record<string, unknown>), `профиль ${seed}: не как в b38d3f11`);
    if (seed === 1) assert.deepEqual([after.setAside[".monthlyMinor"], after.setAside[".neededMinor"], after.budget12[".ES.freeMinor"]], ["26833", "80499", "-26833"]);
    // The quarter waiting for the owner's record says so where its figure is used.
    assert.match(JSON.stringify(await call("budget.month", { month: "2026-12" })), /IVA 303 · III квартал 2026 · в архиве есть декларация, подача не записана — подтвердите состав/u);
  });
});

test("проверка 4, 1: предварительный список — в копии; восстановленная копия даёт тот же квартал, документ архива его не пересоздаёт", async t => {
  const source = await stand(t);
  await purchase("first", "2026-09-11", 10_000)(source.call);
  await archive(source.call, "303", "dec303", "2026-10-20");
  await purchase("late", "2026-09-20", 20_000)(source.call);
  const quarter = await source.call("spainTax.quarter", { year: 2026, quarter: 3 });
  const bytes = capture(source.db, "2026-12-15T10:00:00.000Z", 64 * 1024 * 1024);
  const target: Host = await setup(t);
  const token = await target.unlock();
  await restore(target.bb.storage.database() as unknown as ImportDatabase, decode(bytes));
  const call = (method: string, input: object = {}) => target.rpc(method, { token, ...input }) as Promise<any>;
  assert.deepEqual(await call("spainTax.quarter", { year: 2026, quarter: 3 }), quarter);
  assert.equal(filedRow(target.bb.storage.database() as unknown as ImportDatabase, "303:2026:3").provisional, true);
});
