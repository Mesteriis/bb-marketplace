// K3d-6b, decision 4 (spec §7.4, item 1): a quarter closed by a declaration of the archive says what was fixed — the numbers
// of the fixed composition, never counted again — dated by the `at` of the composition's own rows (as «Периоды» date the
// filing, state-sources); a composition the update moved (`migration`) is marked so, its day is not the filing's.
// Synthetic data; literals by hand (one sale 1 000 € + 21 % IVA).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

async function filed303(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-09-10T10:00:00Z");
  await s.issue("2026-09-10", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-10-05");
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await s.call("taxArchive.add", { kind: "document", id: "f1", periodId: "p3T", name: "303.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d1", periodId: "p3T", model: "303", formVersion: "2026", documentId: "f1", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  return s;
}
const shown = async (s: Awaited<ReturnType<typeof filed303>>) => (await s.call("periods.view")).years.find((row: { year: number }) => row.year === 2026)
  .quarters.find((row: { quarter: number }) => row.quarter === 3).frozen.filter((row: { kind: string }) => row.kind === "composition");

test("303 III загружена 05.10.2026: строка состава — числа зафиксированного, день строк состава", async t => {
  const s = await filed303(t);
  await s.travel("2026-11-02");
  assert.deepEqual(await shown(s), [{ kind: "composition", on: "2026-10-05",
    label: "Модель 303 из архива AEAT: состав зафиксирован при загрузке декларации — продажи — 1, база 1 000,00 €, IVA 210,00 €; покупки — 0, база 0,00 €, IVA 0,00 €. Сверьте с поданной формой." }]);
});

test("состав, перенесённый при обновлении: строка с пометкой переноса и днём самих строк", async t => {
  const s = await filed303(t);
  (s.bb.storage.database() as unknown as ImportDatabase).exec(`UPDATE ledger_filed_periods SET at='2026-11-20T08:00:00.000Z',
    body=json_set(body, '$.reason', 'migration', '$.at', '2026-11-20T08:00:00.000Z') WHERE id='303:2026:3'`);
  assert.deepEqual(await shown(s), [{ kind: "composition", on: "2026-11-20",
    label: "Модель 303 из архива AEAT: состав зафиксирован при переносе (обновление Ledger), а не на день подачи — продажи — 1, база 1 000,00 €, IVA 210,00 €; покупки — 0, база 0,00 €, IVA 0,00 €. Сверьте с поданной формой." }]);
});
