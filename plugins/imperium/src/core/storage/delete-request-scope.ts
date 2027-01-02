import { eraseOrigins } from "./intent-origin.ts";
import { sha256Hex } from "./hash-chain.ts";
import { JOURNAL_HIDDEN_PREFIX } from "./journal-visibility.ts";
import type { SqlReader } from "./sql-port.ts";
import { REQUEST_ERASURE_KEY } from "./migrations/0410-request-deletion.ts";
import type { Tx } from "./unit-of-work.ts";
import { REQUEST_JSON_REFS } from "./delete-request-json-refs.ts";
import { linksOf, tagged, type Owners } from "./delete-request-owners.ts";
import { commandsOf, effectsOf, eventsOf, extraRows, metaRows } from "./delete-request-records.ts";

type OwnedRow = { rid: number; owners: Owners };

function selectRows(rows: readonly OwnedRow[], campaign: string): number[] {
  return rows.filter(({ owners }) => owners.size === 1 && owners.has(campaign)).map(({ rid }) => rid);
}

const conflicting = (rows: readonly OwnedRow[], campaign: string) =>
  rows.some(({ owners }) => owners.has(campaign) && owners.size > 1);

/** Все владельцы определены по типу ссылки до какой-либо записи, включая связи с другими заявками. */
export function deletionScope(reader: SqlReader, campaign: string, selected: ReadonlySet<string> = new Set([campaign])) {
  const links = linksOf(reader);
  const { index, rows } = links;
  const facts = eventsOf(reader, index);
  const receipts = commandsOf(reader, index, facts);
  const allEffects = effectsOf(reader, index);
  const events = facts.map(event => ({
    ...event,
    owners: event.owners.size || !event.command ? event.owners : tagged(index, "command", event.command),
  }));
  const extra = extraRows(reader, index);
  for (const [table, records] of Object.entries(extra)) rows.set(table, records);
  rows.set("outbox", allEffects);
  // Общие записи журналов и тредов сами по себе не принадлежат удаляемой заявке.
  const outboxRefs = allEffects.filter(effect => effect.owners.size && effect.kind === "thread.spawn")
    .map(effect => ({ row: { kind: effect.kind, payload_json: effect.payload }, owners: effect.owners, fields: {}, json: REQUEST_JSON_REFS.outbox! }));
  const conflict = links.conflict(campaign, selected, outboxRefs) || [...rows.values()].some(records => conflicting(records, campaign));
  rows.set("meta", metaRows(reader, index));
  const targets = Object.fromEntries([...rows].map(([table, records]) => [table, selectRows(records, campaign)]));
  targets.command_log = receipts.filter(({ owners, read }) => owners.has(campaign) && (read || owners.size === 1)).map(({ rid }) => rid);
  const related = events.filter(event => event.owners.has(campaign));
  return {
    campaign, targets, conflict,
    // Без владельца незавершённый вызов треда может ещё относиться к этой заявке.
    effects: allEffects.filter(effect => effect.owners.has(campaign) || (effect.owners.size === 0 && effect.threadEffect)),
    hidden: related.filter(event => event.owners.size === 1).map(event => event.seq),
    redacted: related.filter(event => event.owners.size > 1).map(event => event.seq),
  };
}

function eraseRows(tx: Tx, targets: Readonly<Record<string, readonly number[]>>) {
  const ids = (table: string) => [JSON.stringify(targets[table] ?? [])];
  eraseOrigins(tx, targets.outbox_origin ?? []);
  tx.run("DELETE FROM outbox WHERE rowid IN (SELECT value FROM json_each(?))", ids("outbox"));
  tx.run("DELETE FROM approval WHERE rowid IN (SELECT value FROM json_each(?))", ids("approval"));
  tx.run("DELETE FROM inbox WHERE rowid IN (SELECT value FROM json_each(?))", ids("inbox"));
  tx.run("DELETE FROM permission_grant WHERE rowid IN (SELECT value FROM json_each(?))", ids("permission_grant"));
  tx.run("DELETE FROM special_assignment WHERE rowid IN (SELECT value FROM json_each(?))", ids("special_assignment"));
  tx.run("DELETE FROM meta WHERE rowid IN (SELECT value FROM json_each(?))", ids("meta"));
  tx.run("DELETE FROM knowledge_link WHERE rowid IN (SELECT value FROM json_each(?))", ids("knowledge_link"));
  tx.run("DELETE FROM requirement_link WHERE rowid IN (SELECT value FROM json_each(?))", ids("requirement_link"));
  tx.run("DELETE FROM task_estimate WHERE rowid IN (SELECT value FROM json_each(?))", ids("task_estimate"));
  tx.run("DELETE FROM task_dependency WHERE rowid IN (SELECT value FROM json_each(?))", ids("task_dependency"));
  tx.run("DELETE FROM release_candidate_evidence WHERE rowid IN (SELECT value FROM json_each(?))", ids("release_candidate_evidence"));
  tx.run("DELETE FROM artifact_availability WHERE rowid IN (SELECT value FROM json_each(?))", ids("artifact_availability"));
  tx.run("DELETE FROM context_measure WHERE rowid IN (SELECT value FROM json_each(?))", ids("context_measure"));
  tx.run("DELETE FROM context_bundle_item WHERE rowid IN (SELECT value FROM json_each(?))", ids("context_bundle_item"));
  tx.run("DELETE FROM context_bundle_entry WHERE rowid IN (SELECT value FROM json_each(?))", ids("context_bundle_entry"));
  tx.run("DELETE FROM check_run_basis WHERE rowid IN (SELECT value FROM json_each(?))", ids("check_run_basis"));
  tx.run("DELETE FROM check_result WHERE rowid IN (SELECT value FROM json_each(?))", ids("check_result"));
  tx.run("DELETE FROM check_command_output WHERE rowid IN (SELECT value FROM json_each(?))", ids("check_command_output"));
  tx.run("DELETE FROM criterion_command WHERE rowid IN (SELECT value FROM json_each(?))", ids("criterion_command"));
  tx.run("DELETE FROM criterion_check WHERE rowid IN (SELECT value FROM json_each(?))", ids("criterion_check"));
  tx.run("DELETE FROM pipeline_check WHERE rowid IN (SELECT value FROM json_each(?))", ids("pipeline_check"));
  tx.run("DELETE FROM effective_agent_config WHERE rowid IN (SELECT value FROM json_each(?))", ids("effective_agent_config"));
  tx.run("DELETE FROM commissar_intervention WHERE rowid IN (SELECT value FROM json_each(?))", ids("commissar_intervention"));
  tx.run("DELETE FROM acceptance WHERE rowid IN (SELECT value FROM json_each(?))", ids("acceptance"));
  tx.run("DELETE FROM handoff WHERE rowid IN (SELECT value FROM json_each(?))", ids("handoff"));
  tx.run("DELETE FROM artifact WHERE rowid IN (SELECT value FROM json_each(?))", ids("artifact"));
  tx.run("DELETE FROM context_bundle WHERE rowid IN (SELECT value FROM json_each(?))", ids("context_bundle"));
  tx.run("DELETE FROM check_run WHERE rowid IN (SELECT value FROM json_each(?))", ids("check_run"));
  tx.run("DELETE FROM evidence WHERE rowid IN (SELECT value FROM json_each(?))", ids("evidence"));
  tx.run("DELETE FROM criterion WHERE rowid IN (SELECT value FROM json_each(?))", ids("criterion"));
  tx.run("DELETE FROM remote_dispatch WHERE rowid IN (SELECT value FROM json_each(?))", ids("remote_dispatch"));
  tx.run("DELETE FROM live_shot WHERE rowid IN (SELECT value FROM json_each(?))", ids("live_shot"));
  tx.run("DELETE FROM live_run WHERE rowid IN (SELECT value FROM json_each(?))", ids("live_run"));
  tx.run("DELETE FROM execution_attempt WHERE rowid IN (SELECT value FROM json_each(?))", ids("execution_attempt"));
  tx.run("DELETE FROM assignment WHERE rowid IN (SELECT value FROM json_each(?))", ids("assignment"));
  tx.run("DELETE FROM question WHERE rowid IN (SELECT value FROM json_each(?))", ids("question"));
  tx.run("DELETE FROM plan_revision WHERE rowid IN (SELECT value FROM json_each(?))", ids("plan_revision"));
  tx.run("DELETE FROM change_request WHERE rowid IN (SELECT value FROM json_each(?))", ids("change_request"));
  tx.run("DELETE FROM decision WHERE rowid IN (SELECT value FROM json_each(?))", ids("decision"));
  tx.run("DELETE FROM product_contract_revision WHERE rowid IN (SELECT value FROM json_each(?))", ids("product_contract_revision"));
  tx.run("DELETE FROM requirement WHERE rowid IN (SELECT value FROM json_each(?))", ids("requirement"));
  tx.run("DELETE FROM review_finding WHERE rowid IN (SELECT value FROM json_each(?))", ids("review_finding"));
  tx.run("DELETE FROM pipeline_card WHERE rowid IN (SELECT value FROM json_each(?))", ids("pipeline_card"));
  tx.run("DELETE FROM task WHERE rowid IN (SELECT value FROM json_each(?))", ids("task"));
  tx.run("DELETE FROM coordinator_session WHERE rowid IN (SELECT value FROM json_each(?))", ids("coordinator_session"));
  tx.run("DELETE FROM pipeline_run WHERE rowid IN (SELECT value FROM json_each(?))", ids("pipeline_run"));
  tx.run(`UPDATE command_log SET name='request_deleted', actor_json=NULL, expected_rev=NULL,
    outcome_json=json_object('request_hash', CASE WHEN json_valid(outcome_json) AND json_type(outcome_json,'$.request_hash')='text'
      THEN json_extract(outcome_json,'$.request_hash') ELSE '' END),
    created_at=0, updated_at=0, created_by='system' WHERE rowid IN (SELECT value FROM json_each(?))`, ids("command_log"));
}

export function eraseRequestRows(tx: Tx, scope: ReturnType<typeof deletionScope>, now: number, actor: string): void {
  if (scope.conflict) throw new Error("Среди записей удаления есть принадлежащие другой заявке.");
  tx.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,?)",
    [REQUEST_ERASURE_KEY, JSON.stringify(scope.targets), now, now, actor]);
  eraseRows(tx, scope.targets);
  tx.run("DELETE FROM meta WHERE key=?", [REQUEST_ERASURE_KEY]);
  const { hidden, redacted } = scope;
  if (hidden.length || redacted.length) tx.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,?)",
    [JOURNAL_HIDDEN_PREFIX + sha256Hex(scope.campaign), JSON.stringify({ hidden, redacted }), now, now, actor]);
}
