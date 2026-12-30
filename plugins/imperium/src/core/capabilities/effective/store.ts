// Запись снимка (P6A-04): строка `effective_agent_config` и событие — одна функция внутри переданной транзакции.
// Строка неизменяема: функция умеет только вставлять. Тело события не несёт ничего из самого снимка.
import { appendEvent, type EventActor } from "../../storage/journal.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { EffectiveAgentConfig } from "./ports.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";

export interface RecordContext {
  readonly eventId: string;
  readonly originNodeId: string;
  readonly sourceTs: number;
  readonly receivedTs: number;
  readonly correlationId: string;
  readonly actor: EventActor;
}

export type RecordOutcome =
  | { readonly ok: true; readonly id: string; readonly created: boolean }
  | { readonly ok: false; readonly code: "snapshot_conflict" };

export function recordSnapshot(tx: Tx, context: RecordContext, snapshot: EffectiveAgentConfig): RecordOutcome {
  const { id, attempt_id, config_hash, requested, applied, diff } = snapshot;
  const whole = canonicalJson(snapshot);
  const known = tx.get<{ snapshot_json: string }>("SELECT snapshot_json FROM effective_agent_config WHERE id = ?", [id]);
  if (known) return known.snapshot_json === whole ? { ok: true, id, created: false } : { ok: false, code: "snapshot_conflict" };
  // Значения в снимке — только ссылки; хэш считается по нему, поэтому он не переписывается (P7-08b).
  cleanerOf(tx)?.guard(snapshot);
  const { eventId, originNodeId, sourceTs, receivedTs, correlationId, actor } = context;
  tx.run(
    "INSERT INTO effective_agent_config (id, attempt_id, config_hash, snapshot_json, requested_json, observed_json, diff_json, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, attempt_id, config_hash, whole, canonicalJson(requested), canonicalJson(applied), canonicalJson(diff), receivedTs, receivedTs, actor.id],
  );
  appendEvent(tx, {
    id: eventId, originNodeId, sourceTs, receivedTs, correlationId, actor,
    confidence: "observed", action: "effective_config.recorded", result: "ok",
    entityRefs: [{ type: "effective_agent_config", id, rev: 1 }],
    payload: { id, attempt_id, config_hash },
  });
  return { ok: true, id, created: true };
}
