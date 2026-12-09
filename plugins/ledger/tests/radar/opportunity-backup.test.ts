import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { radarProfile } from "./fixture.ts";
import { questionnaire, scholarship } from "./opportunity-fixture.ts";

// Captured with the snapshot code of ec626479 from a synthetic profile: the family questionnaire (married 10.05.2025),
// radar settings (Wednesday 09:00, urgency 14 days) and one watch run with a confirmed escaso valor finding. No
// opportunity tables.
const atEc626479 = readFileSync(new URL("./fixtures/snapshot-ec626479.json", import.meta.url));
const tables = ["ledger_radar_runs", "ledger_radar_settings", "ledger_radar_opportunities", "ledger_radar_opportunity_proposals", "ledger_radar_questionnaire"];

test("копии ec626479 восстанавливаются без возможностей и с настройками по умолчанию для них; новая копия несёт анкету, возможности и предложения", async t => {
  const source = await radarProfile(t, "2026-10-20T10:00:00Z");
  const old = decode(atEc626479);
  assert.deepEqual(tables.map(table => preview(source.db, old)[table]), [1, 1, 0, 0, 0]);
  await restore(source.db, old);
  const restored = await source.call("radar.runs");
  assert.deepEqual([restored.runs.map((row: any) => [row.kind, row.status]), restored.settings.weekday, restored.settings.urgentDays,
    restored.settings.opportunityWeekday, restored.settings.opportunityUrgentDays, restored.settings.opportunityOpeningDays],
  [[["watch", "done"]], 3, 14, 4, 21, 7]);
  assert.deepEqual(await source.call("radar.opportunities"), { queue: [], inProgress: [], missed: [], decided: [] });
  assert.deepEqual([(await source.call("radar.questionnaire")).stored, (await source.call("radar.findings")).queue.length], [false, 1]);

  await source.call("radar.saveQuestionnaire", questionnaire());
  const run = await source.call("radar.runOpportunities");
  await source.tool("ledger_radar_opportunities", { requestId: source.requestOf(0), opportunities: [scholarship()], final: true }, source.spawned[0].id);
  const proposal = (await source.call("radar.runs")).runs.find((row: any) => row.id === run.id).proposals[0];
  await source.tool("ledger_radar_opportunity_verdicts", { requestId: source.requestOf(1), final: true, verdicts: [{ proposalId: proposal.id,
    verdict: "confirmed", note: "", sources: [{ url: scholarship().sources[0].url, opened: true, confirms: true, note: "" }],
    conditions: [0, 1, 2].map(index => ({ index, confirms: true, note: "" })) }] }, source.spawned[1].id);
  const snapshot = decode(capture(source.db, "2026-10-20T12:00:00.000Z", 10_000_000));

  const target = await radarProfile(t, null);
  assert.deepEqual(tables.map(table => preview(target.db, snapshot)[table]), [2, 1, 1, 1, 1]);
  await restore(target.db, snapshot);
  const lists = await target.call("radar.opportunities");
  assert.deepEqual(lists.queue.map((row: any) => [row.opportunity.title, row.verdicts.length]), [["Стипендия на обучение (синтетика)", 1]]);
  assert.deepEqual((await target.call("radar.questionnaire")).questionnaire, questionnaire());

  target.db.exec(`UPDATE ledger_radar_questionnaire SET body=json_set(body, '$.region', 'XX')`);
  assert.throws(() => capture(target.db, "2026-10-20T12:00:00.000Z", 10_000_000), /целостность/u);
});
