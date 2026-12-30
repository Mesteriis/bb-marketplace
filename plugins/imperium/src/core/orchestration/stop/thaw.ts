import type { FreezeScope } from "../../ports/stop.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { patchCard, touchRun } from "../pipeline/store.ts";
import { freezeKey, isFrozen } from "./freeze.ts";

/** Старая заморозка могла записать вопрос как отказ шага. Снятие касается только таких вопросов. */
const FROZEN_WAIT = `SELECT task_id FROM pipeline_card WHERE campaign_id = ? AND wait_reason = 'step_refused'
  AND json_extract(wait_params_json, '$.code') = 'frozen'`;

const LIVE_RUNS = `SELECT r.campaign_id FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
  WHERE r.state IN ('running', 'paused', 'waiting_owner')`;

function affected(tx: Tx, scope: FreezeScope, localNode: string): readonly { campaign_id: string }[] {
  switch (scope.kind) {
    case "campaign": return tx.all(`${LIVE_RUNS} AND r.campaign_id = ?`, [scope.id]);
    case "project": return tx.all(`${LIVE_RUNS} AND c.project_id = ?`, [scope.id]);
    case "node": return scope.id === localNode ? tx.all(LIVE_RUNS) : [];
  }
}

/** Удаление прежнего ключа идемпотентно. Изменение заявки будит её штатный такт. */
export function unfreeze(tx: Tx, scope: FreezeScope, nodeId: string, now: number): void {
  if (tx.run("DELETE FROM meta WHERE key = ?", [freezeKey(scope)]).changes === 0) return;
  for (const { campaign_id } of affected(tx, scope, nodeId)) {
    for (const { task_id } of tx.all<{ task_id: string }>(FROZEN_WAIT, [campaign_id])) {
      if (isFrozen(tx, task_id, nodeId)) continue;
      patchCard(tx, task_id, { wait_reason: null, wait_params: null, wait_since: null, asked_round: null }, { actor: "pipeline", now });
    }
    touchRun(tx, campaign_id);
  }
}
