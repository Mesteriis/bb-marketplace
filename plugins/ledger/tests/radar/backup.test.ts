import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { lowValueLaw, radarProfile } from "./fixture.ts";

// Captured with the snapshot code of dc216800 from a synthetic profile: the family questionnaire (married 10.05.2025,
// resident spouse, no children) and a grocery limit of 400 € from November. No radar tables. The journal of the new copy:
// settings, start, the main chat created, findings, verdicts, finish.
const atDc216800 = readFileSync(new URL("./fixtures/snapshot-dc216800.json", import.meta.url));
const radarTables = ["ledger_radar_findings", "ledger_radar_proposals", "ledger_radar_runs", "ledger_radar_journal", "ledger_radar_settings"];

test("копии dc216800 восстанавливаются без радара; новая копия несёт находки, прогоны и настройки радара; испорченная находка отклоняется", async t => {
  const source = await radarProfile(t);
  const old = decode(atDc216800);
  const counts = preview(source.db, old);
  assert.deepEqual([counts.ledger_family_status, counts.ledger_budget_limits, ...radarTables.map(table => counts[table])], [1, 1, 0, 0, 0, 0, 0]);
  await restore(source.db, old);
  assert.deepEqual(await source.call("radar.findings"), { queue: [], decided: [] });
  assert.equal((await source.call("irpf.family")).stored, true);

  await source.configure({ weekday: 3, hour: 9, urgentDays: 14, domains: ["gencat.cat"] });
  await source.fullRun([lowValueLaw()]);
  const bytes = capture(source.db, "2026-12-15T12:00:00.000Z", 10_000_000);
  const snapshot = decode(bytes);

  const target = await radarProfile(t, null);
  assert.deepEqual(radarTables.map(table => preview(target.db, snapshot)[table]), [1, 1, 1, 6, 1]);
  await restore(target.db, snapshot);
  const { queue } = await target.call("radar.findings");
  assert.deepEqual(queue.map((row: any) => [row.finding.title, row.finding.legal.status, row.verdicts.length]),
    [["Порог escaso valor 600 € (синтетика)", "in_force", 1]]);
  const runs = await target.call("radar.runs");
  // Restored, the settings do not fall back to the defaults.
  // The copy's chosen project (`projectId`, before the threads moved to BB's personal project) is dropped on reading.
  assert.deepEqual([runs.runs.map((row: any) => row.status), "projectId" in runs.settings, runs.settings.weekday, runs.settings.hour,
    runs.settings.urgentDays, runs.settings.domains, runs.domains.at(-1)], [["done"], false, 3, 9, 14, ["gencat.cat"], "gencat.cat"]);

  // R3: domains stored before the public-suffix check are dropped on reading and in a copy; the rest of the settings stay.
  target.db.exec(`UPDATE ledger_radar_settings SET body=json_set(body, '$.domains', json('["gencat.cat","github.io","sede.boe.es"]'))`);
  const legacy = (await target.call("radar.runs")).settings;
  assert.deepEqual(["projectId" in legacy, legacy.weekday, legacy.domains], [false, 3, ["gencat.cat"]]);
  const again = await radarProfile(t, null);
  await restore(again.db, decode(capture(target.db, "2026-12-15T12:00:00.000Z", 10_000_000)));
  assert.deepEqual((await again.call("radar.runs")).settings.domains, ["gencat.cat"]);

  target.db.exec(`UPDATE ledger_radar_findings SET body=json_set(body, '$.legal.status', 'rumour')`);
  assert.throws(() => capture(target.db, "2026-12-15T12:00:00.000Z", 10_000_000), /целостность/u);
});
