import { OCCUPIED_ATTEMPT_STATES } from "../../ports/launch.ts";
import type { RunStamp } from "../../ports/pipeline-runs.ts";
import { mainIntentPrefix } from "../../storage/main-thread-intents.ts";
import { cancelInTx } from "../../storage/outbox.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { forgetStall } from "./stall.ts";
import { setRunState } from "./store.ts";
import { forgetWholeAsIs } from "./whole-check.ts";

function liveAttempts(tx: Tx, campaignId: string): readonly string[] {
  const marks = OCCUPIED_ATTEMPT_STATES.map(() => "?").join(", ");
  return tx.all<{ id: string }>(
    `SELECT a.id FROM pipeline_card c JOIN task t ON t.id = c.task_id JOIN execution_attempt a ON a.id = t.current_attempt_id AND a.task_id = t.id
      WHERE c.campaign_id = ? AND a.execution_state IN (${marks}) ORDER BY a.id`, [campaignId, ...OCCUPIED_ATTEMPT_STATES],
  ).map((row) => row.id);
}

export function stopPipelineRun(tx: Tx, campaignId: string, by: RunStamp): readonly string[] {
  const live = liveAttempts(tx, campaignId);
  forgetStall(tx, campaignId, by);
  forgetWholeAsIs(tx, campaignId);
  setRunState(tx, campaignId, "stopped", by);
  const prefix = mainIntentPrefix(campaignId);
  for (const { id } of tx.all<{ id: string }>(
    "SELECT id FROM outbox WHERE kind = 'thread.spawn' AND state = 'pending' AND substr(dedupe_key, 1, length(?)) = ?",
    [prefix, prefix],
  )) cancelInTx(tx, id, { now: by.now, error: "stop_requested" });
  return live;
}
