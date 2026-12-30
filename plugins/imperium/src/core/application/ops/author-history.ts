// T879 §2. Границы локального журнала и цепочки контроллера независимы.
// События команд и их исходы должны образовать взаимно однозначное соответствие.
import { z } from "zod";
import { CHANGE_WORK_PREFIX } from "../../domain/pipeline-change.ts";
import { canonicalJson, scanChain } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { nonEmpty } from "./shared.ts";

const refs = z.array(z.object({ type: nonEmpty, id: nonEmpty, rev: z.number().int().nonnegative() }).strict());
const outcome = z.object({ result: z.object({
  status: z.string(), event_id: nonEmpty.nullable(), entity_refs: refs,
}) });
const actor = z.object({ id: nonEmpty, kind: nonEmpty }).passthrough();
const changeReport = z.object({ change_id: nonEmpty, attempt_id: nonEmpty, proposal_hash: z.string().regex(/^[0-9a-f]{64}$/) });
type Refs = z.infer<typeof refs>;
interface Entry {
  id: string; action: string; command_id: string | null; result: string;
  payload_json: string; actor_json: string; entity_refs_json: string;
}
interface Command { command_id: string; name: string; actor_json: string; outcome_json: string }
interface Cut { controller: string; origin: number; local: number }

function boundary(reader: SqlReader, controller: string): Cut | undefined {
  const local = reader.get<{ last: number }>("SELECT MAX(seq) last FROM event")?.last;
  const chain = scanChain(reader, controller);
  if (!chain.ok || !chain.last || !local) return undefined;
  return { controller, origin: chain.last.seq, local };
}

function refersTo(entities: Refs, id: string) {
  return entities.some(ref => ref.type === "task" && ref.id === id);
}

/** Чтение только проверенного среза. Команды сверяются в той же Tx. */
export function historySlice(reader: SqlReader, id: string, cut: Cut) {
  const rows = reader.all<Entry>(`
    SELECT id, command_id, action, result, payload_json, actor_json, entity_refs_json FROM event
    WHERE action IN ('task.transition','task.accept','review.request','review.reject','result.report','executor.assigned')
      AND origin_node_id = ? AND origin_seq <= ? AND seq <= ? ORDER BY origin_seq`,
  [cut.controller, cut.origin, cut.local]);
  return rows.filter(row => {
    const entities = refs.parse(JSON.parse(row.entity_refs_json));
    const exact = refersTo(entities, id);
    const payload = z.record(z.string(), z.unknown()).parse(JSON.parse(row.payload_json));
    if (payload.task_id === id && !exact) throw new Error("Противоречивая ссылка задачи");
    if (exact && entities.filter(r => r.type === "task").length !== 1) throw new Error("Неоднозначная ссылка задачи");
    // D122: субъект закрепления может отличаться от исполнителя в payload.
    if (exact && row.action === "executor.assigned") actor.parse(JSON.parse(row.actor_json));
    return exact;
  });
}

function reportEvidence(reader: SqlReader, id: string, entities: Refs, executor: string) {
  const evidence = entities.filter(r => r.type === "evidence");
  if (evidence.length !== 1) return false;
  return !!reader.get("SELECT 1 FROM evidence WHERE id=? AND task_id=? AND executor=?", [evidence[0]!.id, id, executor]);
}

/** У текстового предложения отдельно проверяется связь карточки, попытки и запроса изменения. */
function reportChange(reader: SqlReader, id: string, row: Entry, entities: Refs): boolean {
  const change = entities.find(ref => ref.type === "change_request");
  if (!change || entities.length !== 2) return false;
  const reported = changeReport.safeParse(JSON.parse(row.payload_json)).data;
  return reported?.change_id === change.id && reader.get(`SELECT 1 FROM pipeline_card c
    JOIN change_request r ON r.campaign_id=c.campaign_id AND c.plan_key=? || r.id
    JOIN execution_attempt a ON a.task_id=c.task_id WHERE c.task_id=? AND c.kind='work' AND r.id=? AND a.id=?`,
  [CHANGE_WORK_PREFIX, id, change.id, reported.attempt_id]) !== undefined;
}

function matches(reader: SqlReader, id: string, row: Entry, cmd: Command, entities: Refs) {
  if (row.command_id !== nonEmpty.parse(cmd.command_id) || row.action !== cmd.name) return false;
  const subject = actor.parse(JSON.parse(cmd.actor_json));
  if (canonicalJson(subject) !== canonicalJson(actor.parse(JSON.parse(row.actor_json)))) return false;
  if (canonicalJson(entities) !== canonicalJson(JSON.parse(row.entity_refs_json))) return false;
  if (row.action !== "result.report") return true;
  return entities.some(ref => ref.type === "change_request")
    ? reportChange(reader, id, row, entities)
    : reportEvidence(reader, id, entities, subject.id);
}

function completeCommands(reader: SqlReader, taskId: string, rows: Entry[]) {
  const commands = reader.all<Command>(`
    SELECT command_id, name, actor_json, outcome_json FROM command_log WHERE name IN ('result.report','task.transition','task.accept','review.request','review.reject')`);
  const events = new Map(rows.filter(r => r.action !== "executor.assigned").map(r => [nonEmpty.parse(r.id), r]));
  for (const cmd of commands) {
    const { result } = outcome.parse(JSON.parse(cmd.outcome_json));
    if (result.status === "rejected" && result.event_id === null) continue;
    if (!refersTo(result.entity_refs, taskId)) continue;
    if (result.status !== "ok" || !result.event_id) return false;
    const event = events.get(result.event_id);
    if (!event || !matches(reader, taskId, event, cmd, result.entity_refs)) return false;
    events.delete(result.event_id);
  }
  return events.size === 0;
}

export function checkedHistory(reader: SqlReader, id: string, controller: string) {
  const cut = boundary(reader, controller);
  if (!cut) return undefined;
  const rows = historySlice(reader, id, cut);
  if (rows.some(row => row.result !== "ok")) return undefined;
  return completeCommands(reader, id, rows) ? rows : undefined;
}
