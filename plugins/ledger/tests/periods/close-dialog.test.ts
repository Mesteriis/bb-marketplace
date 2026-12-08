// K3b, the closing dialog on real data (the coordinator's probe): each document the books have not posted is told apart —
// its day, its name as the books give it and its sum with the currency, in the order of the days; a contract is named as
// the owner sees it (its reference and client), its months in words. The token still refuses an outdated composition.
// Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closedMonth } from "../invoices/stand.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { monthsWords } from "../../src/core/periods/journal.ts";

test("preview закрытия: документы одного контрагента различимы — день, документ как в книгах, сумма; по дням", async t => {
  const stand = await settlementStand(t, [], "2026-10-05T10:00:00Z");
  await stand.issue("2026-10-05", [{ description: "Работы (синтетика)", minor: "100000", vat: "domestic" }]);
  await stand.travel("2026-11-20");
  await stand.issue("2026-11-20", [{ description: "Работы (синтетика)", minor: "250000", vat: "domestic" }]);
  await stand.travel("2026-12-03");
  await stand.issue("2026-12-03", [{ description: "Работы (синтетика)", minor: "100000", vat: "domestic" }]);
  const preview = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  // 21 % of IVA on each: 1 000,00 + 210,00; 2 500,00 + 525,00.
  assert.deepEqual(preview.warnings.filter((line: string) => line.startsWith("Не проведено")), [
    "Не проведено в книгах: 05.10.2026 · Счёт DEAL/2026/1 · Синтетический клиент · 1 210,00 €",
    "Не проведено в книгах: 20.11.2026 · Счёт DEAL/2026/2 · Синтетический клиент · 3 025,00 €",
    "Не проведено в книгах: 03.12.2026 · Счёт DEAL/2026/3 · Синтетический клиент · 1 210,00 €",
  ]);
  // An outdated composition is refused: a fourth document after the preview.
  await stand.issue("2026-12-03", [{ description: "Работы (синтетика)", minor: "5000", vat: "domestic" }]);
  await assert.rejects(stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: preview.token }), { code: "conflict" });
});

test("preview закрытия: договор — как его видит владелец (номер и клиент), месяцы словами", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(stand);
  const time = createTimeStore(stand.bb.storage.database() as unknown as ImportDatabase);
  for (const [id, startedAt] of [["w-oct", "2026-10-28T08:00:00Z"], ["w-dec", "2026-12-03T08:00:00Z"]]) time.insert({ id, source: "manual", sourceId: null,
    state: "submitted", remoteId: null, target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt, seconds: 3600, comment: "" });
  // The rate of «deal» starts 01.11: October's entry has no contract; December's has.
  const one = (await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 })).warnings.filter((line: string) => line.startsWith("Расчёт"));
  assert.deepEqual(one, ["Расчёт не закрыт: договор «Договор» (Синтетический клиент), декабрь 2026; счёт за этот месяц выйдет в открытом периоде."]);
  await stand.call("registry.add", { kind: "rate", id: "rate-oct", contractId: "deal", projectId: "proj", minor: "585468", currency: "EUR", unit: "hour",
    source: "Синтетическая ставка", startsOn: "2026-10-01", endsBefore: "2026-11-01" });
  await stand.call("registry.add", { kind: "contractVersion", id: "deal-v0", contractId: "deal", version: 0, startsOn: "2026-10-01", source: "Синтетические условия" })
    .catch(() => undefined);
  const two = (await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 })).warnings.filter((line: string) => line.startsWith("Расчёт"));
  assert.deepEqual(two, ["Расчёт не закрыт: договор «Договор» (Синтетический клиент), октябрь и декабрь 2026; счёт за эти месяцы выйдет в открытом периоде."]);
});

test("месяцы словами: подряд три и больше — диапазоном, иначе списком", () => {
  assert.equal(monthsWords(["2026-12"]), "декабрь 2026");
  assert.equal(monthsWords(["2026-10", "2026-11"]), "октябрь и ноябрь 2026");
  assert.equal(monthsWords(["2026-10", "2026-11", "2026-12"]), "октябрь–декабрь 2026");
  assert.equal(monthsWords(["2026-12", "2026-10"]), "октябрь и декабрь 2026");
  assert.equal(monthsWords(["2026-11", "2026-12", "2027-01"]), "ноябрь и декабрь 2026, январь 2027");
});

test("экран «Периоды»: «изменено после заморозки» называет непроведённый документ тем же правилом — день · документ · контрагент · сумма", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(stand);
  await stand.issue("2026-11-25", [{ description: "Работы (синтетика)", minor: "100000", vat: "domestic" }]);
  const q4 = (await stand.call("periods.view")).years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 4);
  const november = q4.months.find((row: any) => row.month === "2026-11");
  assert.deepEqual(november.changed.filter((row: any) => row.kind === "books_pending").map((row: any) => row.text),
    ["Не проведено в книгах: 25.11.2026 · Счёт DEAL/2026/1 · Синтетический клиент · 1 210,00 €"]);
});
