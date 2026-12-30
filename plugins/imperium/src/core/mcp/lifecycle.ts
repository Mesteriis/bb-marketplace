// P6A-05, пункт (4): отметка `stale`. Право не меняется; отметка — строка `tool_grant_stale`. Одна транзакция:
// строка отметки и событие `mcp.grant.stale` пишутся вместе (D345). Права с отметкой не трогаются; неполный или
// недостоверный снимок ничего не меняет; новые объекты прав не создают.
import { appendEvent, type EventActor } from "../storage/journal.ts";
import type { Tx, UnitOfWork } from "../storage/unit-of-work.ts";
import type { BindingSnapshot, SnapshotObject } from "./schema-snapshot.ts";

export interface MarkStaleInput {
  readonly binding_id: string;
  /** Ревизия строки привязки в `entity_refs` события. */
  readonly binding_rev: number;
  readonly snapshot: BindingSnapshot;
  readonly now: number;
  /** Идентификатор каждого события (по одному на отметку). */
  readonly event_ids: () => string;
  readonly base: {
    readonly originNodeId: string;
    readonly sourceTs: number;
    readonly receivedTs: number;
    readonly correlationId: string;
    readonly actor: EventActor;
  };
}

interface GrantRecord {
  readonly id: string;
  readonly rev: number;
  readonly kind: string;
  readonly name: string;
  readonly schema_hash: string | null;
}

interface Mark {
  readonly reason: "changed" | "removed";
  readonly observed_hash: string | null;
}

const keyOf = (kind: string, name: string): string => JSON.stringify([kind, name]);

/** Отметка для права или null, если право согласуется с объектом. */
function markFor(g: GrantRecord, object: SnapshotObject | undefined): Mark | null {
  if (object === undefined) return { reason: "removed", observed_hash: null };
  if (object.schema_hash === g.schema_hash) return null;
  return { reason: "changed", observed_hash: object.schema_hash };
}

function insertMark(tx: Tx, input: MarkStaleInput, g: GrantRecord, mark: Mark): void {
  tx.run(
    "INSERT INTO tool_grant_stale (grant_id, reason, observed_hash, at, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [g.id, mark.reason, mark.observed_hash, input.now, input.now, input.now, input.base.actor.id],
  );
  appendEvent(tx, {
    id: input.event_ids(),
    originNodeId: input.base.originNodeId,
    sourceTs: input.base.sourceTs,
    receivedTs: input.base.receivedTs,
    correlationId: input.base.correlationId,
    confidence: "observed",
    actor: input.base.actor,
    action: "mcp.grant.stale",
    result: "ok",
    entityRefs: [
      { type: "tool_grant", id: g.id, rev: g.rev },
      { type: "mcp_binding", id: input.binding_id, rev: input.binding_rev },
    ],
    payload: { reason: mark.reason, observed_hash: mark.observed_hash },
  });
}

function markInTx(tx: Tx, input: MarkStaleInput): number {
  if (input.snapshot.status !== "full" || input.snapshot.binding_id !== input.binding_id) return 0;
  const grants = tx.all<GrantRecord>("SELECT id, rev, kind, name, schema_hash FROM tool_grant WHERE binding_id = ? ORDER BY id", [input.binding_id]);
  const marked = new Set(
    tx.all<{ grant_id: string }>(
      "SELECT s.grant_id AS grant_id FROM tool_grant_stale s JOIN tool_grant g ON g.id = s.grant_id WHERE g.binding_id = ?",
      [input.binding_id],
    ).map((r) => r.grant_id),
  );
  const objects = new Map(input.snapshot.objects.map((o) => [keyOf(o.kind, o.name), o]));
  let inserted = 0;
  for (const g of grants) {
    if (marked.has(g.id)) continue;
    const mark = markFor(g, objects.get(keyOf(g.kind, g.name)));
    if (mark === null) continue;
    insertMark(tx, input, g, mark);
    inserted += 1;
  }
  return inserted;
}

/** Ставит отметки в одной транзакции; возвращает число новых отметок. */
export function markStale(uow: UnitOfWork, input: MarkStaleInput) {
  return uow.run((tx) => markInTx(tx, input));
}
