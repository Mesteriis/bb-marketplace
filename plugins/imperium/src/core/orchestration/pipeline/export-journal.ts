import { visibleJournalEvent } from "../../storage/journal-visibility.ts";
import type { RequestSnapshot } from "../../domain/request-transfer.ts";
import { transferCode, transferIdentifier } from "../../domain/transfer-fields.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import { portableIdentifier } from "../../storage/export/clean.ts";
import { localReferences } from "../../storage/export/references.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";

type Entry = RequestSnapshot["journal"][number];
type Ref = Entry["refs"][number];
type Event = { seq: number; id: string; at: number; action: string; actor: string | null; refs: string | null };
const ACTORS = new Set<Entry["actor"]>(["user", "agent", "system", "service", "plugin", "remote", "unknown"]);
const keyOf = ({ type, id }: Ref) => type + ":" + id;

function parse(raw: string | null): unknown {
  if (raw === null) return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}

function portableEventId(id: string, action?: string): string {
  if (id.startsWith("stop.") || action?.startsWith("stop.")) return "stop-" + sha256Hex(id);
  return transferIdentifier.safeParse(id).data ?? "event-" + sha256Hex(id);
}

function refsOf(raw: string | null): Ref[] {
  const value = parse(raw);
  if (!Array.isArray(value)) return [];
  return value.flatMap((ref) => {
    const type = transferCode.safeParse(ref?.type).data;
    const id = typeof ref?.id === "string" ? (type === "event" ? portableEventId(ref.id) : portableIdentifier(ref.id)) : undefined;
    return type && id ? [{ type, id }] : [];
  });
}

function actorOf(raw: string | null): Entry["actor"] {
  const actor = (parse(raw) as { kind?: Entry["actor"] } | null)?.kind;
  return actor && ACTORS.has(actor) ? actor : "unknown";
}

function route(event: Event, index: ReadonlyMap<string, RequestSnapshot>): void {
  if (!transferCode.safeParse(event.action).success) return;
  const grouped = new Map<RequestSnapshot, Ref[]>();
  const refs = refsOf(event.refs);
  for (const ref of refs) {
    const request = index.get(keyOf(ref));
    if (!request) continue;
    const found = grouped.get(request) ?? [];
    found.push(ref);
    grouped.set(request, found);
  }
  if (grouped.size === 0) return;
  const id = portableEventId(event.id, event.action);
  const actor = actorOf(event.actor);
  const linked = refs.filter(({ type }) => type === "event");
  for (const [request, local] of grouped) request.journal.push({ id, at: event.at, action: event.action, actor, refs: [...local, ...linked] });
}

/** seq — первичный ключ журнала. По проекту проходим один диапазон, не повторяя его для каждой заявки. */
export async function readExportJournal(uow: UnitOfWork, requests: readonly RequestSnapshot[], high: number, pause: () => Promise<void>, cancelled: () => boolean) {
  const index = new Map(requests.flatMap((request) => localReferences(request).map((ref) => [keyOf(ref), request] as const)));
  let after = 0;
  while (after < high) {
    if (cancelled()) return false;
    const batch = uow.read((rd) => rd.all<Event>(`SELECT seq,id,received_ts AS at,action,actor_json AS actor,entity_refs_json AS refs
      FROM event WHERE seq>? AND seq<=? AND ${visibleJournalEvent("event")} ORDER BY seq LIMIT 200`, [after, high]));
    if (batch.length === 0) break;
    for (const row of batch) route(row, index);
    after = batch.at(-1)!.seq;
    await pause();
  }
  return true;
}
