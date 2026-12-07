// Small slice 7, item 12 (review of the personal workspace, H2): the main chat opened before in bb-main is replaced by one
// in the personal project. The note «открыт заново в личном проекте» and the journal's «moved» are written after BB has
// opened the new chat; when it fails, the run says why, and nothing claims a move. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { personalProjectId, standardProjectId } from "../support/bb-projects.ts";
import { radarProfile } from "../radar/fixture.ts";

const moved = "Основной чат радара открыт заново в личном проекте BB; прежний тред остался в проекте, где был открыт.";

async function earlierMain(t: Parameters<typeof radarProfile>[0], failMain: boolean) {
  const radar = await radarProfile(t);
  await radar.configure();
  radar.db.exec(`UPDATE ledger_radar_settings SET body=json_set(body, '$.mainThreadId', 'old-main')`);
  radar.harness.inspection.sdk.stub("threads.get", ((args: any) => ({ id: args.threadId, status: "idle", archivedAt: null, deletedAt: null,
    projectId: args.threadId === "old-main" ? standardProjectId : personalProjectId })) as never);
  if (failMain) radar.harness.inspection.sdk.stub("threads.spawn", ((args: any) => {
    if (args.pluginMetadata?.radar?.role === "main") throw new Error("BB refused");
    return { id: "thread-1", projectId: args.projectId };
  }) as never);
  const run = await radar.call("radar.runNow");
  const notes = (await radar.call("radar.runs")).runs.find((row: any) => row.id === run.id).notes;
  const journal = radar.db.prepare("SELECT action FROM ledger_radar_journal WHERE action LIKE 'radar.mainThread.%'").all().map((row: any) => row.action);
  return { notes, journal };
}

test("переезд основного чата удался: заметка «открыт заново» и запись moved", { timeout: 60_000 }, async t => {
  const { notes, journal } = await earlierMain(t, false);
  assert.deepEqual([notes.includes(moved), journal.includes("radar.mainThread.moved")], [true, true]);
});

test("переезд не удался: нет ни «открыт заново», ни moved; в прогоне — причина", { timeout: 60_000 }, async t => {
  const { notes, journal } = await earlierMain(t, true);
  // Was: «открыт заново» and «moved» before the failed start, the reason lost.
  assert.deepEqual({ notes, moved: journal.includes("radar.mainThread.moved") },
    { notes: ["Основной чат радара не создан: тред открыт без него, следующий прогон попробует снова."], moved: false });
});
