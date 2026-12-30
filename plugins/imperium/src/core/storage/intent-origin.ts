// Происхождение намерения outbox (P3D-05c): от чьего имени оно поставлено либо что оно внутреннее. Таблица `outbox_origin`
// служебная, как `outbox` (D526): строку пишет `enqueue` той же транзакцией, что намерение. Чтение нужно отзыву полномочий
// (P3D-05d): `unknown` и `ambiguous` — «субъект не установлен».
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

/** `command` — только там, где команда с этим `command_id` записывается в `command_log` той же транзакцией. */
export type IntentOrigin = { readonly nodeId: string } & (
  | { readonly kind: "command"; readonly subjectKind: string; readonly subjectId: string; readonly commandId: string }
  | { readonly kind: "derived"; readonly parentOutboxId: string }
  | { readonly kind: "internal"; readonly step: string }
);

export type OriginRead =
  | { readonly subject_kind: string; readonly subject_id: string; readonly command_id: string }
  | { readonly step: string }
  | "unknown"
  | "ambiguous";

/** Сколько шагов к родителю читатель делает до корня. */
const MAX_PARENT_STEPS = 8;

export function writeOrigin(tx: Tx, outboxId: string, origin: IntentOrigin, audit: { readonly createdAt: number; readonly createdBy: string }): void {
  const command = origin.kind === "command" ? [origin.subjectKind, origin.subjectId, origin.commandId] : [null, null, null];
  tx.run(
    "INSERT INTO outbox_origin (outbox_id, origin_kind, subject_kind, subject_id, command_id, parent_outbox_id, step, node_id, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [
      outboxId, origin.kind, ...command, origin.kind === "derived" ? origin.parentOutboxId : null, origin.kind === "internal" ? origin.step : null,
      origin.nodeId, audit.createdAt, audit.createdAt, audit.createdBy,
    ],
  );
}

interface OriginRow {
  origin_kind: "command" | "derived" | "internal";
  subject_kind: string;
  subject_id: string;
  command_id: string;
  parent_outbox_id: string;
  step: string;
}

/** Для `derived` — исход корня цепочки; обрыв, цикл и глубина сверх предела — `ambiguous`. */
export function originOf(reader: SqlReader, outboxId: string): OriginRead {
  let id = outboxId;
  for (let steps = 0; steps <= MAX_PARENT_STEPS; steps += 1) {
    const row = reader.get<OriginRow>("SELECT origin_kind, subject_kind, subject_id, command_id, parent_outbox_id, step FROM outbox_origin WHERE outbox_id = ?", [id]);
    if (row === undefined) return steps === 0 ? "unknown" : "ambiguous";
    if (row.origin_kind === "command") return { subject_kind: row.subject_kind, subject_id: row.subject_id, command_id: row.command_id };
    if (row.origin_kind === "internal") return { step: row.step };
    id = row.parent_outbox_id;
  }
  return "ambiguous";
}

export function eraseOrigins(tx: Tx, rows: readonly number[]) {
  tx.run("DELETE FROM outbox_origin WHERE rowid IN (SELECT value FROM json_each(?))", [JSON.stringify(rows)]);
}
