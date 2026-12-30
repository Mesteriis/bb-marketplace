import { canonicalJson } from "../../storage/hash-chain.ts";
import { appendStopEvent } from "../../storage/journal.ts";
import { cancelInTx, type OutboxRow } from "../../storage/outbox.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { binding, keys, parent, prefix, repeats, requirement, type Target } from "./address.ts";

export function intent(a: Target, id: string, origin: string) {
  const ref = binding(a);
  return a.node_id === origin
    ? { kind: "thread.stop", effectClass: "idempotent" as const, payload: { threadId: a.thread_id, ref } }
    : { kind: "node.send", effectClass: "mutating" as const, payload: { envelope: { kind: "attempt.stop", payload: JSON.stringify({ ...ref, correlation_id: id,
        fence: { epoch: a.fence_epoch, attempt: a.fence_attempt }, reason: "request_stop" }) } } };
}

export function marker(tx: Tx, a: Target, origin: string, now:number, action:string, correlationId:string, payload:object) {
  const id = action+":"+JSON.stringify([correlationId,payload]);
  if (tx.get("SELECT 1 FROM event WHERE id=?",[id])) return;
  appendStopEvent(tx,{id,originNodeId:origin,sourceTs:now,receivedTs:now,correlationId,
    actor:{kind:"system",id:"orchestration"},confidence:"observed",action,result:"unconfirmed",payload,
    entityRefs:[{type:"execution_attempt",id:a.attempt_id,rev:a.rev}]});
}

export function originOf(tx:Tx,a:Target) {
  return tx.get<{origin_node_id:string}>("SELECT origin_node_id FROM event WHERE action='stop.requested' AND payload_json=?",
    [canonicalJson(requirement(a))])?.origin_node_id;
}

export function delivery(tx:Tx, a:Target) {
  const pair = keys(tx,a);
  if (!pair) return;
  const row = tx.get<Omit<OutboxRow,"payload"> & {body:string}>(`SELECT id,state,kind,attempts,payload_json AS body,
    correlation_id AS correlationId, causation_id AS causationId, dedupe_key AS dedupeKey,
    target_node_id AS targetNodeId, effect_class AS effectClass,next_at AS nextAt
    FROM outbox WHERE dedupe_key IN (?,?) OR (dedupe_key>=? AND dedupe_key<?) ORDER BY rowid DESC LIMIT 1`,
    [pair.stop,pair.cancel,repeats(pair.stop),repeats(pair.stop).slice(0,-1)+";"]);
  if (row) return {...row,payload:bodyOf(row.body)};
}

/** Порченое тело (D748) разбор не роняет: такая выдача не проходит `valid` и не доказывает ничего. */
function bodyOf(body:string): unknown {
  try { return JSON.parse(body); } catch { return null; }
}

export function valid(tx:Tx, a:Target, row:OutboxRow, origin:string) {
  const expected = intent(a,row.id,origin);
  const p = parent(tx,a.task_id);
  if (a.phase === "cancelled" && !p) return false;
  const cause = row.dedupeKey === keys(tx,a)?.cancel ? p?.id : null;
  return row.causationId === cause && row.correlationId === row.id && row.targetNodeId === a.node_id &&
    row.kind === expected.kind && row.effectClass === expected.effectClass && canonicalJson(row.payload) === canonicalJson(expected.payload);
}

export function issued(tx:Tx,a:Target,row:OutboxRow,origin:string) {
  return !!tx.get(`SELECT 1 FROM event WHERE action='stop.issued' AND correlation_id=? AND origin_node_id=?
    AND payload_json=?`,[row.id,origin,canonicalJson({...binding(a),attempts:row.attempts})]);
}

export function proven(tx:Tx,a:Target,row:OutboxRow) {
  return !!tx.get(`SELECT 1 FROM event WHERE action='thread_status' AND result='confirmed'
    AND confidence IN ('observed','reported','reconciled') AND correlation_id=?
    AND json_remove(payload_json,'$.status')=?`,[row.id,canonicalJson(binding(a))]);
}

/**
 * P3D-03f (D858): сверка увидела, что треда этой привязки нет, и записала подтверждение — строка выдачи для него не нужна.
 * Новое избрание того же адреса (`dispatch.bound` позже доказательства) открывает требование снова, как и в разборе остановок.
 */
export function reconciledStop(tx:Tx,a:Target) {
  const proof = tx.get<{seq:number|null}>(`SELECT MAX(seq) AS seq FROM event WHERE action='thread_status' AND result='confirmed'
    AND confidence='reconciled' AND json_remove(payload_json,'$.status')=?`,[canonicalJson(binding(a))])?.seq;
  if (proof === null || proof === undefined) return false;
  return !tx.get(`SELECT 1 FROM event e, json_each(e.entity_refs_json) r JOIN remote_dispatch d ON d.dispatch_id=json_extract(r.value,'$.id')
    WHERE e.action='dispatch.bound' AND json_extract(r.value,'$.type')='remote_dispatch' AND d.attempt_id=? AND e.seq>?`,[a.attempt_id,proof]);
}

export function historical(tx:Tx,a:Target) {
  return tx.all<{body:string}>(`SELECT e.payload_json AS body FROM event e JOIN outbox o ON o.id=e.correlation_id
    WHERE e.action='thread_status' AND e.result='confirmed' AND instr(o.dedupe_key,?)=1`,[prefix(a)])
    .some(({body}) => {
      const ref = JSON.parse(body);
      return ref?.thread_id?.trim() && canonicalJson({...ref,thread_id:null,status:null}) === canonicalJson({...requirement(a),status:null});
    });
}

export function retire(tx:Tx, start:string, now:number, keep?:string) {
  const pending = tx.all<{id:string}>("SELECT id FROM outbox WHERE state='pending' AND instr(dedupe_key,?)=1 AND id IS NOT ?",[start,keep ?? null]);
  for (const row of pending) cancelInTx(tx,row.id,{now,error:"stop_binding_stale"});
}
