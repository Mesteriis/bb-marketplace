// Решение по кандидату (P8-05, `upstream_decision`): неизменяемо, отмена — новой записью. Здесь только запись решения
// с признаком миграции; права, копию, `OwnerProof` и остановленные кампании (D385) проверяет операция P8-05b.
import type { EntityRef } from "../storage/hash-chain.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { readCandidate } from "./candidate.ts";
import { readComponent, upstreamFail, upstreamOk, type ComponentInput, type UpstreamResult, type Write } from "./component.ts";
import { cleanerOf } from "../storage/sanitizer.ts";
import { isReleaseName } from "../storage/closed-id.ts";

export const DECISIONS = ["not_applicable", "deferred", "ported"] as const;
export type DecisionKind = (typeof DECISIONS)[number];

interface Target {
  readonly componentId: string;
  readonly candidateId: string;
}

export interface DecisionInput extends Target {
  readonly decisionId: string;
  readonly decision: DecisionKind;
  readonly analysis: string;
  readonly migration: boolean;
  readonly acceptedInRelease?: string;
}

export interface RevokeInput extends Target {
  readonly decisionId: string;
  readonly revocationId: string;
  readonly reason: string;
}

type Recorded = UpstreamResult<{ ref: EntityRef }>;

const blank = (value: unknown): boolean => typeof value !== "string" || value.trim() === "";

function revokes(json: string | null): string | null {
  try {
    const value = (JSON.parse(json ?? "null") as { revokes?: unknown } | null)?.revokes;
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/** Действующее решение кандидата: не отмена и не отменённое. */
export function activeDecision(reader: SqlReader, candidateId: string): { id: string; decision: DecisionKind } | null {
  const rows = reader.all<{ id: string; decision: DecisionKind; analysis_json: string | null }>(
    "SELECT id, decision, analysis_json FROM upstream_decision WHERE candidate_id = ? ORDER BY rowid", [candidateId],
  );
  const links = rows.map((row) => revokes(row.analysis_json));
  const active = rows.find((row, i) => links[i] === null && !links.includes(row.id));
  return active === undefined ? null : { id: active.id, decision: active.decision };
}

function targetComponent(tx: Tx, { componentId, candidateId }: Target): UpstreamResult<ComponentInput> {
  const component = readComponent(tx, componentId);
  if (component === null) return upstreamFail("upstream_component_not_found");
  return readCandidate(tx, candidateId)?.componentId === componentId ? upstreamOk(component) : upstreamFail("upstream_candidate_not_found");
}

// Любое решение и его отмена — одна защищённая операция (`upstream.accept`: только владелец), и пишет их только команда:
// права, `OwnerProof` и остановленные кампании проверяются в ней.
function ownerDenial(write: Write): UpstreamResult<never> | null {
  if (write.journal !== "command") return upstreamFail("upstream_port_requires_command");
  return write.actor.kind === "user" ? null : upstreamFail("upstream_owner_only");
}

const taken = (tx: Tx, id: string): boolean => tx.get("SELECT id FROM upstream_decision WHERE id = ?", [id]) !== undefined;

function badField(input: DecisionInput): string | null {
  if (!DECISIONS.includes(input.decision)) return "decision";
  if (blank(input.decisionId)) return "decisionId";
  if (typeof input.migration !== "boolean") return "migration";
  if (input.acceptedInRelease === undefined) return null;
  return input.decision !== "ported" || !isReleaseName(input.acceptedInRelease) ? "acceptedInRelease" : null;
}

interface Row {
  readonly id: string;
  readonly candidateId: string;
  readonly decision: DecisionKind;
  readonly analysis: object;
  readonly release: string | null;
}

// События функция не пишет: решение пишет только команда, и событие той же транзакции — у `execute`.
function insert(tx: Tx, row: Row, write: Write): EntityRef {
  cleanerOf(tx)?.literal(row.release);
  tx.run(
    "INSERT INTO upstream_decision (id, candidate_id, decision, analysis_json, decided_by, accepted_in_release, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [row.id, row.candidateId, row.decision, JSON.stringify(cleanerOf(tx)?.text(row.analysis) ?? row.analysis), write.actor.id, row.release, write.at, write.at, write.actor.id],
  );
  return { type: "upstream_decision", id: row.id, rev: 1 };
}

// Перенос кода: у clean_room его нет.
const portDenial = (component: ComponentInput, decision: DecisionKind): UpstreamResult<never> | null =>
  decision === "ported" && component.variant === "clean_room" ? upstreamFail("upstream_clean_room_port") : null;

export function recordDecision(tx: Tx, input: DecisionInput, write: Write): Recorded {
  const denied = ownerDenial(write);
  if (denied !== null) return denied;
  const field = badField(input);
  if (field !== null) return upstreamFail("upstream_invalid", field);
  const component = targetComponent(tx, input);
  if (!component.ok) return component;
  if (taken(tx, input.decisionId)) return upstreamFail("upstream_invalid", "decisionId");
  if (activeDecision(tx, input.candidateId) !== null) return upstreamFail("upstream_decision_exists");
  const port = portDenial(component.value, input.decision);
  if (port !== null) return port;
  const ref = insert(tx, {
    id: input.decisionId, candidateId: input.candidateId, decision: input.decision,
    analysis: { text: input.analysis, migration: input.migration }, release: input.acceptedInRelease ?? null,
  }, write);
  return upstreamOk({ ref });
}

/** Отмена — запись `deferred` со ссылкой на отменённую: принятой она не читается, а прежняя строка не меняется. */
export function revokeDecision(tx: Tx, input: RevokeInput, write: Write): Recorded {
  const denied = ownerDenial(write);
  if (denied !== null) return denied;
  if (blank(input.revocationId)) return upstreamFail("upstream_invalid", "revocationId");
  const component = targetComponent(tx, input);
  if (!component.ok) return component;
  if (taken(tx, input.revocationId)) return upstreamFail("upstream_invalid", "revocationId");
  if (activeDecision(tx, input.candidateId)?.id !== input.decisionId) return upstreamFail("upstream_decision_not_found");
  const ref = insert(tx, {
    id: input.revocationId, candidateId: input.candidateId, decision: "deferred",
    analysis: { text: input.reason, revokes: input.decisionId }, release: null,
  }, write);
  return upstreamOk({ ref });
}
