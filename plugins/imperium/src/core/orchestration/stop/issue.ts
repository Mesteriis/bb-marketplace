import { canonicalJson } from "../../storage/hash-chain.ts";
import type { OutboxRow } from "../../storage/outbox.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import { binding, current, type Target } from "./address.ts";
import { delivery, historical, issued, marker, originOf, proven, valid } from "./delivery.ts";

const stale = "stop_binding_stale";
const invalid = "stop_target_invalid";

export function invalidStopBody(row:OutboxRow,kind:string,payload:unknown) {
  const body = payload as {ref?:unknown;envelope?:{kind:string}};
  const signal = body?.envelope?.kind === "attempt.stop" || (kind === "thread.stop" && !!body?.ref);
  return signal && !row.dedupeKey?.startsWith("attempt.stop:");
}

function readSignal(row:OutboxRow) {
  const body = row.payload as {ref?: Target; envelope?: {kind:string; payload:string}};
  const remote = body?.envelope?.kind === "attempt.stop";

  return parseSignal(remote ? body.envelope!.payload : body?.ref,row.dedupeKey);
}

function parseSignal(source:unknown,key:string) {
  try {
    const ref: Target = typeof source === "string" ? JSON.parse(source) : source as Target;
    if (typeof ref?.attempt_id !== "string" || !ref.thread_id?.trim()) return null;
    if (!key.startsWith("attempt.stop:"+JSON.stringify(binding(ref)))) return null;
    return ref;
  } catch { return null; }
}

function eligible(tx:Tx,a:Target) {
  if (a.execution_state === "stopped") return historical(tx,a);
  return ["stop_requested","lost","unknown"].includes(a.execution_state);
}

function authorize(tx:Tx,row:OutboxRow,ref:Target,now:number) {
  const a = current(tx,ref.attempt_id);
  if (!a || !eligible(tx,a) || canonicalJson(binding(a)) !== canonicalJson(binding(ref))) return stale;
  const sent = delivery(tx,a);
  if (sent?.id !== row.id || proven(tx,a,sent)) return stale;
  if (sent.state !== "inflight" || sent.attempts !== row.attempts) throw new Error(stale);
  return verifyIntent(tx,a,row,sent,now);
}

function verifyIntent(tx:Tx,a:Target,row:OutboxRow,sent:OutboxRow,now:number) {
  const origin = originOf(tx,a);
  if (!origin || !valid(tx,a,sent,origin) || !valid(tx,a,row,origin)) return invalid;
  return issue(tx,a,row,origin,now);
}

function issue(tx:Tx,a:Target,row:OutboxRow,origin:string,now:number) {
  // Единственный вызов на взятие: повторный допуск той же строки и попытки claim запрещён.
  if (issued(tx,a,row,origin)) return stale;
  marker(tx,a,origin,now,"stop.issued",row.id,{...binding(a),attempts:row.attempts});
}

/** Вызывается синхронно в тике, до входа в порт. Ошибка чтения прерывает тик. */
export function guardStop(
  uow: UnitOfWork, row: OutboxRow, clock: { now(): number },
  dedupeKey: string | null = "dedupeKey" in row ? row.dedupeKey ?? null : null,
) {
  if (!dedupeKey?.startsWith("attempt.stop:")) return;
  const ref = readSignal(row);
  if (ref === null) return invalid;
  const now = clock.now();
  const checked = uow.run(tx => authorize(tx,row,ref,now));
  if (!checked.ok) throw new Error(checked.error.code);
  return checked.value;
}
