import { HOST_EVENT_NAMES } from "../ports/events.ts";
import { GRAPH_REV_PREFIX } from "./meta.ts";
import type { SqlReader } from "./sql-port.ts";
import { attach, combined, ownedFields, tagged, type Owners } from "./delete-request-owners.ts";

type Index = Parameters<typeof tagged>[0];
type JsonRecord = Readonly<Record<string, unknown>>;
type RecordRow = { rid: number; owners: Owners };

export function jsonValue(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try { return JSON.parse(raw); } catch { return undefined; }
}

const object = (value: unknown): JsonRecord => value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
const field = (row: unknown, key: string) => object(row)[key];

function fromRefs(index: Index, value: unknown): Owners {
  if (!Array.isArray(value)) return new Set();
  return combined(...value.map(ref => {
    const type = field(ref, "type");
    return typeof type === "string" ? tagged(index, type, field(ref, "id")) : new Set<string>();
  }));
}

const SCOPE = { campaign: "campaign", task: "task", attempt: "execution_attempt" };
const ATTEMPT = { task_id: "task", attempt_id: "execution_attempt", assignment_id: "assignment" };
const THREAD = { threadId: "thread" };
const OBSERVED = { ...THREAD, attemptId: "execution_attempt", attempt_id: "execution_attempt" };
const RUN_THREAD = { campaignId: "campaign", threadId: "thread" };

export function eventsOf(reader: SqlReader, index: Index) {
  const events = reader.all<{ id: string; seq: number; command: string | null; refs: string | null; historyTask: string | null }>(
    `SELECT id,seq,command_id AS command,entity_refs_json AS refs,
      CASE WHEN action='view.history' AND json_valid(payload_json) THEN json_extract(payload_json,'$.task') END AS historyTask FROM event`,
  ).map(({ id, seq, command, refs, historyTask }) => ({
    id, seq, command, owners: combined(fromRefs(index, jsonValue(refs)), tagged(index, "task", historyTask)),
  }));
  for (const { id, owners } of events) attach(index, "event", id, owners);
  return events;
}

export function commandsOf(reader: SqlReader, index: Index, events: ReturnType<typeof eventsOf>) {
  for (const event of events) attach(index, "command", event.command, event.owners);
  const receipts = reader.all<{ rid: number; id: string; name: string; receipt: string | null; actor: string | null }>(
    "SELECT rowid AS rid,command_id AS id,name,outcome_json AS receipt,actor_json AS actor FROM command_log WHERE name<>'request_deleted'",
  );
  for (const { id, receipt, name } of receipts) {
    const saved = object(jsonValue(receipt));
    const refs = fromRefs(index, field(saved.result, "entity_refs"));
    const scope = ownedFields(index, object(saved.scope), SCOPE);
    const readHistory = name === "view.history" ? tagged(index, "event", field(saved.result, "event_id")) : new Set<string>();
    const owners = combined(refs, scope, readHistory);
    attach(index, "command", id, owners);
  }
  return receipts.map(({ id, rid, name, actor }) => {
    const owners = tagged(index, "command", id);
    const subject = object(jsonValue(actor));
    const fromThread = subject.kind === "agent" ? tagged(index, "thread", field(subject.thread_ref, "localId")) : new Set<string>();
    const owned = owners.size ? owners : fromThread;
    attach(index, "command", id, owned);
    return { rid, owners: owned, read: name.startsWith("view.") };
  });
}

function effectPayload(index: Index, kind: string, body: JsonRecord): Owners {
  switch (kind) {
    case "thread.spawn":
      return ownedFields(index, object(body.metadata), { runId: "campaign", attemptId: "execution_attempt", assignmentId: "assignment", dispatchId: "remote_dispatch" });
    case "thread.stop":
      return combined(ownedFields(index, body, THREAD), ownedFields(index, object(body.ref), ATTEMPT));
    case "thread.archive":
      return ownedFields(index, body, RUN_THREAD);
    case "thread.get":
    case "thread.send":
      return ownedFields(index, body, THREAD);
    case "node.send": {
      const envelope = object(body.envelope);
      return envelope.kind === "attempt.stop" ? ownedFields(index, object(jsonValue(envelope.payload)), ATTEMPT) : new Set();
    }
    case "request_stop":
      return ownedFields(index, body, ATTEMPT);
    default:
      return new Set();
  }
}

// В старых назначениях первого хода заявка восстанавливается по записанной привязке треда.
function previousMainThreads(reader: SqlReader, index: Index) {
  const prior: Index = new Map();
  for (const { key, value } of reader.all<{ key: string; value: string }>(
    "SELECT key,value FROM meta WHERE key GLOB 'pipeline:change-intake:*' OR key GLOB 'main:quiet:*'",
  )) {
    const stem = key.startsWith("main:quiet:") ? "main:quiet:" : "pipeline:change-intake:";
    const owners = tagged(index, "campaign", key.slice(stem.length));
    const cursors = field(jsonValue(value), "cursors");
    const threads = stem === "main:quiet:" ? [value] : Array.isArray(cursors) ? cursors.map(cursor => field(cursor, "threadId")) : [];
    for (const thread of threads) attach(prior, "thread", thread, owners);
  }
  return prior;
}

function mainEffectOwners(index: Index, prior: Index, step: string | null, kind: string, dedupe: string, body: JsonRecord) {
  if (kind !== "thread.stop" && kind !== "thread.archive") return new Set<string>();
  if (step?.startsWith("main_thread:")) return tagged(index, "campaign", step.slice("main_thread:".length));
  if (step !== "main_thread" || !/^main:(?:quiet|extra):/.test(dedupe)) return new Set<string>();
  return tagged(prior, "thread", body.threadId);
}

export function effectsOf(reader: SqlReader, index: Index) {
  const rows = reader.all<{ rid: number; id: string; kind: string; state: string; dedupe: string; payload: string; origin: string | null;
    originType: string | null; command: string | null; parent: string | null; step: string | null }>(
    `SELECT o.rowid AS rid,o.id,o.kind,o.state,o.dedupe_key AS dedupe,o.payload_json AS payload,
      b.subject_id AS origin,b.subject_kind AS originType,b.command_id AS command,b.parent_outbox_id AS parent,b.step
     FROM outbox o LEFT JOIN outbox_origin b ON b.outbox_id=o.id`,
  );
  const prior = previousMainThreads(reader, index);
  const byId = new Map(rows.map(row => [row.id, row]));
  const result = rows.map(row => {
    const body = object(jsonValue(row.payload));
    const threadEffect = row.kind.startsWith("thread.") || (row.kind === "node.send" && field(body.envelope, "kind") === "attempt.stop");
    const primary = combined(effectPayload(index, row.kind, body), tagged(index, row.originType ?? "", row.origin),
      tagged(index, "command", row.command), mainEffectOwners(index, prior, row.step, row.kind, row.dedupe, body));
    return { id: row.id, rid: row.rid, kind: row.kind, state: row.state, dedupe: row.dedupe, payload: row.payload, threadEffect, primary, parent: row.parent };
  });
  const primary = new Map(result.map(row => [row.id, row.primary]));
  return result.map(({ parent, primary: owners, ...row }) => {
    const inherited: Owners[] = [owners];
    let cursor = parent;
    const visited = new Set([row.id]);
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      inherited.push(primary.get(cursor) ?? new Set());
      cursor = byId.get(cursor)?.parent ?? null;
    }
    const owned = combined(...inherited);
    attach(index, "outbox", row.id, owned);
    return { ...row, owners: owned };
  });
}

const BB_OBSERVATIONS = new Set<string>(HOST_EVENT_NAMES);

function inboxOwners(index: Index, source: string, key: string, raw: string): Owners {
  if (source !== "bb") return new Set();
  const body = object(jsonValue(raw));
  if (typeof body.kind === "string" && BB_OBSERVATIONS.has(body.kind)) return ownedFields(index, body, OBSERVED);
  if (key.startsWith("bb:thread.created:")) return ownedFields(index, body, { dispatchId: "remote_dispatch", threadId: "thread" });
  return new Set();
}

export function extraRows(reader: SqlReader, index: Index): Record<string, RecordRow[]> {
  const inbox = reader.all<{ rid: number; source: string; key: string; body: string }>(
    "SELECT rowid AS rid,source,source_key AS key,payload_json AS body FROM inbox",
  ).map(({ rid, source, key, body }) => ({ rid, owners: inboxOwners(index, source, key, body) }));
  const permission_grant = reader.all<{ rid: number; scope: string }>("SELECT rowid AS rid,scope_json AS scope FROM permission_grant")
    .map(({ rid, scope }) => ({ rid, owners: ownedFields(index, object(jsonValue(scope)), SCOPE) }));
  const special_assignment = reader.all<{ rid: number; subject: string }>("SELECT rowid AS rid,subject_json AS subject FROM special_assignment")
    .map(({ rid, subject }) => ({ rid, owners: ownedFields(index, object(jsonValue(subject)), SCOPE) }));
  const approval = reader.all<{ rid: number; id: string }>("SELECT rowid AS rid,command_id AS id FROM approval")
    .map(({ rid, id }) => ({ rid, owners: tagged(index, "command", id) }));
  const outbox_origin = reader.all<{ rid: number; id: string }>("SELECT rowid AS rid,outbox_id AS id FROM outbox_origin")
    .map(({ rid, id }) => ({ rid, owners: tagged(index, "outbox", id) }));
  const check_run_basis = reader.all<{ rid: number; subject: string; kind: string; run: string }>(
    "SELECT rowid AS rid,subject_id AS subject,subject_kind AS kind,run_id AS run FROM check_run_basis",
  ).map(({ rid, subject, kind, run }) => ({ rid, owners: combined(
    tagged(index, "check_run", run), tagged(index, kind === "review" ? "command" : "acceptance", subject),
  ) }));
  return { inbox, permission_grant, special_assignment, approval, outbox_origin, check_run_basis };
}

// Первый идентификатор после префикса, полный хвост либо структурированный первый элемент.
export const REQUEST_META_RULES = [
  ["campaign", "exact", ["forecast:", "main:reset:", "main:quiet:", "main:closed:", "main:unread:",
    "run-link:", "run-decision:", "run-choice-write:", "idea:", "review-idea:", "review-origin:", `${GRAPH_REV_PREFIX}:`, "pipeline:change-intake:", "pipeline:change-index:",
    "pipeline:whole-check:replaced:", "pipeline:requirements-version:", "pipeline:introduction:", "pipeline:introduction-inventory:", "pipeline:introduction-wishes:", "pipeline:map-check:", "pipeline:map-refresh-plan:", "pipeline:requirement-accepted:",
    "pipeline:requirement-claim:", "pipeline:requirement-choice:", "pipeline:scope-grants:", "pipeline:performance-plan:", "pipeline:outside-seat:",
    "pipeline:outside-seat-wait:", "pipeline:stall:", "pipeline:seat-queue:", "pipeline:merge-until:", "pipeline:merge-observed:", "pipeline:scheme-base:", "pipeline:scheme-whole:", "pipeline:scheme-map-deleted:",
    "freeze_new:campaign:"]],
  ["campaign", "part", ["pipeline:tidy-refs:request:", "pipeline:usage:main:", "pipeline:tidy:left:", "pipeline:whole-check:",
    "pipeline:change-digest:", "pipeline:check-starts:run:", "pipeline:card-check-baseline:", "watch:limit:"]],
  ["campaign", "tuple", ["stage-note:", "pipeline:change-root:", "pipeline:requirements:", "pipeline:requirement-snapshot:", "pipeline-refusal:"]],
  ["campaign", "quoted", ["forecast:wait:"]],
  ["task", "exact", ["specialist:", "pipeline:stripped:", "pipeline:card-scope:", "pipeline:prior-branches:",
    "pipeline:prior-copy:", "pipeline:skipped:", "pipeline:change-merge:", "pipeline:requirement-plan-work:", "pipeline:requirement-verdict:", "pipeline:map-brief:", "pipeline:scheme-check:", "pipeline:compose-basis:", "pipeline:live-plan:", "pipeline:card-check-base:", "pipeline:card-check-reviewed:"]],
  ["task", "part", ["watch:tries:", "watch:tries:failed:", "watch:tries:gone:", "watch:tries:restart:", "watch:tries:launch:", "pipeline:tidy-refs:card:", "pipeline:check-starts:card:", "pipeline:check-command:", "pipeline-check-copy:", "pipeline:scheme-advice:"]],
  ["execution_attempt", "exact", ["usage:v1:", "watch:work-time:", "watch:limit-answer:", "watch:queued:",
    "watch:blind:", "watch:failed:", "watch:idle:", "watch:manual:", "pipeline:seat:", "attempt-role:",
    "attempt-role-pending:", "attempt-role-catalog:", "attempt-role-report:", "attempt-toolset:", "attempt.thread_gone:",
    "dispatch_block:", "gone_held:", "pipeline:live-launch:", "dispatch_retry_from:"]],
  ["execution_attempt", "part", ["pipeline:tidy-refs:attempt:"]],
  ["change_request", "part", ["pipeline:change-question:"]],
  ["change_request", "exact", ["pipeline:change-task:", "pipeline:change-review:", "pipeline:change-file:", "pipeline:change-preparation:"]],
  ["remote_dispatch", "exact", ["dispatch_read_fail:", "dispatch.reconcile_stuck:", "binding_conflict:",
    "duplicate_thread_needs_owner:", "dispatch_first_miss:", "dispatch_retried:", "dispatch_card_absence:", "dispatch_card_list:"]],
  ["outbox", "exact", ["watch:manual-delivered:", "send_block:", "send_first_miss:", "send_retried:", "send.reconciliation_required:"]],
  ["thread", "exact", ["pipeline:tidy:delivery:", "pipeline:tidy:checked-v2:", "pipeline:env:", "imperium-thread:"]],
] as const;

function metaId(shape: "exact" | "part" | "tuple" | "quoted", tail: string): unknown {
  if (shape === "exact") return tail;
  if (shape === "part") return tail.split(":", 1)[0];
  if (shape === "quoted") return jsonValue(/^("(?:[^"\\]|\\.)*"):/.exec(tail)?.[1]);
  // У ключа повтора может быть технический суффикс после закрывающей скобки.
  const value = jsonValue(tail.replace(/(\]):(?:measurement|quality-policy)$/, "$1"));
  return Array.isArray(value) ? value[0] : undefined;
}

function metaOwner(index: Index, key: string): Owners {
  for (const [type, shape, prefixes] of REQUEST_META_RULES) {
    for (const prefix of prefixes) {
      if (!key.startsWith(prefix)) continue;
      const owners = tagged(index, type, metaId(shape, key.slice(prefix.length)));
      if (owners.size) return owners;
    }
  }
  return new Set();
}

// След от находки принадлежит проекту. Удаляем только ссылку на исчезнувшую карточку.
export function metaRows(reader: SqlReader, index: Index): RecordRow[] {
  return reader.all<{ rid: number; key: string; origin: string | null }>(
    "SELECT rowid AS rid,key,CASE WHEN key GLOB 'review-origin:*' THEN value END AS origin FROM meta",
  ).flatMap(({ rid, key, origin }) => {
    const idea = { rid, owners: metaOwner(index, key) };
    if (origin === null) return [idea];
    // Ссылка исчезает с любой из двух заявок; след проекта записан отдельно.
    const source = { rid, owners: ownedFields(index, object(jsonValue(origin)), { runId: "campaign", cardId: "task" }) };
    return [idea, source];
  });
}
