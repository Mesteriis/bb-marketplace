// K3d-6b, decision 3 (the coordinator, 10.12.2026): a declaration for a period that has not ended is refused for new loads.
// The period's end by its code (a 349 may be monthly), the day — Spain's civil day (Europe/Madrid): the last day of the
// period refuses, the next one takes it. Declarations already in the archive are not touched; «Периоды» names them.
// Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function load(s: Stand, id: string, model: string, year: number, code: string) {
  await s.call("taxArchive.add", { kind: "period", id: `p-${id}`, taxpayerId: "biz", year, code });
  await s.call("taxArchive.add", { kind: "document", id: `f-${id}`, periodId: `p-${id}`, name: `${model}.pdf`, contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  return s.call("taxArchive.add", { kind: "declaration", id, periodId: `p-${id}`, model, formVersion: "2026", documentId: `f-${id}`, filingYear: year,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
}

test("130 за II квартал: 30.06.2026 23:30 по Мадриду (21:30 UTC) — отказ, декларации нет", async t => {
  const s = await settlementStand(t, [], "2026-06-30T21:30:00Z");
  await assert.rejects(load(s, "d130", "130", 2026, "2T"), { code: "invalid",
    message: "Период 2T 2026 ещё не закончился (последний день — 30.06.2026): декларацию Modelo 130 за него не загрузить до 01.07.2026." });
  const db = s.bb.storage.database() as unknown as ImportDatabase;
  assert.equal(db.prepare("SELECT count(*) AS n FROM ledger_tax_archive WHERE kind='declaration'").get()!.n, 0);
});

test("130 за II квартал: 01.07.2026 00:30 по Мадриду (30.06 22:30 UTC) — принята", async t => {
  const s = await settlementStand(t, [], "2026-06-30T22:30:00Z");
  assert.equal((await load(s, "d130", "130", 2026, "2T")).id, "d130");
});

test("349 месячная (май 2026): 31.05.2026 — отказ", async t => {
  const s = await settlementStand(t, [], "2026-05-31T12:00:00Z");
  await assert.rejects(load(s, "d349", "349", 2026, "05"), { code: "invalid",
    message: "Период 05 2026 ещё не закончился (последний день — 31.05.2026): декларацию Modelo 349 за него не загрузить до 01.06.2026." });
});

test("349 месячная (май 2026): 01.06.2026 — принята", async t => {
  const s = await settlementStand(t, [], "2026-06-01T10:00:00Z");
  assert.equal((await load(s, "d349", "349", 2026, "05")).id, "d349");
});

test("уже лежащая декларация за незакончившийся период не трогается — «Периоды» называют её находкой", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  await load(s, "d303", "303", 2026, "2T");
  const db = s.bb.storage.database() as unknown as ImportDatabase & { exec(sql: string): void };
  // As an earlier build let it in: loaded on 15.06.2026.
  db.exec("UPDATE ledger_tax_archive SET recorded_at='2026-06-15T09:00:00.000Z' WHERE id='d303'");
  // Review of move 1, Important 1: a note at its quarter for the reconciliation, never a finding of the guard.
  assert.deepEqual(await s.call("periods.check"), { ok: true, findings: [] });
  const second = (await s.call("periods.view")).years.find((row: { year: number }) => row.year === 2026).quarters.find((row: { quarter: number }) => row.quarter === 2);
  assert.deepEqual(second.notes, ["Декларация Modelo 303 за 2T 2026 загружена в архив 15.06.2026, до конца периода (30.06.2026): квартал закрыт раньше срока — сверьте с поданной формой."]);
});

test("модель, которая квартал не закрывает (годовой режим, 999 за 2027), посреди года принимается, как раньше", async t => {
  const s = await settlementStand(t, [], "2027-04-20T10:00:00Z");
  assert.equal((await load(s, "d999", "999", 2027, "0A")).id, "d999");
});
