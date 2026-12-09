// K3c-1 review, item 6: the answer of «Периоды» does not grow with the lines «отказал бы» — a period carries its count and
// its 10 latest lines (newest first); the rest is read by period in portions (`periods.dry`, at most 50). Synthetic lines
// written straight into the table; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { periodDryDdl, periodDryTable } from "../../src/adapters/bb/periods/dry.ts";
import { settlementStand } from "../settlements/fixture.ts";

async function stand(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-08-05T10:00:00Z");
  await s.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-10-05");
  const db = s.bb.storage.database() as any;
  db.exec(periodDryDdl);
  const insert = db.prepare(`INSERT INTO ${periodDryTable} (id, body) VALUES (?, ?)`);
  for (let n = 1; n <= 120; n++) {
    const line = { id: `synthetic-${n}`, at: "2026-10-05T10:00:00.000Z", action: "expense.create", document: `expense:_general:s${n}`, day: "2026-09-10",
      period: "III квартал 2026", state: "closed", kind: "refuse", text: `Синтетика ${n}`, path: "Переоткрыть квартал" };
    insert.run(line.id, JSON.stringify(line));
  }
  const year = { id: "synthetic-year", at: "2026-10-05T10:00:00.000Z", action: "year.settings", document: "irpf:2026", day: "2026-01-01", period: "2026 год",
    state: "closed_year", kind: "refuse", text: "Синтетика года", path: "Решение владельца", preliminary: true };
  insert.run(year.id, JSON.stringify(year));
  return s;
}

test("periods.view: у квартала 120 строк — счётчик 120 и последние 10, новые сверху; у года — своя строка", async t => {
  const s = await stand(t);
  const view = await s.call("periods.view");
  const year = view.years.find((row: any) => row.year === 2026);
  const third = year.quarters.find((row: any) => row.quarter === 3);
  assert.equal(view.dryCount, 121);
  assert.equal(third.dryTotal, 120);
  assert.deepEqual(third.dry.map((row: any) => row.text), ["Синтетика 120", "Синтетика 119", "Синтетика 118", "Синтетика 117", "Синтетика 116",
    "Синтетика 115", "Синтетика 114", "Синтетика 113", "Синтетика 112", "Синтетика 111"]);
  assert.deepEqual([year.dryTotal, year.dry.map((row: any) => row.text)], [1, ["Синтетика года"]]);
});

test("periods.dry по курсору (K3c-3): порции после последней виденной строки; новая строка между порциями — ни повтора, ни пропуска; больше 200 за раз — нет", async t => {
  const s = await stand(t);
  const view = await s.call("periods.view");
  const shown = view.years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 3).dry;
  assert.equal(shown.at(-1).id, "synthetic-111");
  const first = await s.call("periods.dry", { year: 2026, quarter: 3, after: shown.at(-1).id, limit: 50 });
  assert.deepEqual([first.total, first.lines.length, first.lines[0].text, first.lines[49].text], [120, 50, "Синтетика 110", "Синтетика 61"]);
  // A line written between the portions (newer than all): the next portion goes on from the last line seen.
  const db = s.bb.storage.database() as any;
  db.prepare(`INSERT INTO ${periodDryTable} (id, body) VALUES (?, ?)`).run("synthetic-121", JSON.stringify({ id: "synthetic-121", at: "2026-10-05T11:00:00.000Z",
    action: "expense.create", document: "expense:_general:s121", day: "2026-09-10", period: "III квартал 2026", state: "closed", kind: "refuse", text: "Синтетика 121",
    path: "Переоткрыть квартал" }));
  const second = await s.call("periods.dry", { year: 2026, quarter: 3, after: first.lines.at(-1).id, limit: 50 });
  const third = await s.call("periods.dry", { year: 2026, quarter: 3, after: second.lines.at(-1).id, limit: 200 });
  assert.deepEqual([second.total, second.lines[0].text, third.lines.map((row: any) => row.text)], [121, "Синтетика 60", ["Синтетика 10", "Синтетика 9", "Синтетика 8",
    "Синтетика 7", "Синтетика 6", "Синтетика 5", "Синтетика 4", "Синтетика 3", "Синтетика 2", "Синтетика 1"]]);
  const seen = [...shown, ...first.lines, ...second.lines, ...third.lines].map((row: any) => row.text);
  assert.deepEqual([seen.length, new Set(seen).size], [120, 120]);
  const year = await s.call("periods.dry", { year: 2026, quarter: null, after: null, limit: 50 });
  assert.deepEqual([year.total, year.lines.map((row: any) => [row.text, row.preliminary])], [1, [["Синтетика года", true]]]);
  await assert.rejects(s.call("periods.dry", { year: 2026, quarter: 3, after: null, limit: 201 }));
  await assert.rejects(s.call("periods.dry", { year: 2026, quarter: 3, after: "no-such-line", limit: 50 }),
    { message: "Строка, после которой читать, не найдена у этого периода: обновите «Периоды»." });
});
