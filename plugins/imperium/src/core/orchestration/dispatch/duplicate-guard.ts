// Поиск кандидатов-тредов и страж дубликатов (P3D-03; ADR-0005 §2 п.1–3, п.6, §1а, §2а). Хост только читается: изменяющие вызовы
// (`stop`, `archive`) ставятся намерениями в outbox, исполняет диспетчер (ADR-0001 п.4). Метаданные тредов недоверенные (ADR-0005 §4):
// тред принадлежит записи только при полном наборе семи ключей, нашем `originPluginId` (фильтр списка) и совпавшем проекте.
import type { ThreadSnapshot } from "../../ports/index.ts";
import type { ThreadReadPort } from "../../ports/threads.ts";
import { enqueue, type OutboxState } from "../../storage/outbox.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { turnOver } from "../stop/previous.ts";
import { askBindingConflict, conflictSeen, MANY_THREADS, rivalsState, hasIssuedRetry, restoreDuplicateQuestion, supersedeQuestion, intentOf, metadataMismatch, readDispatch, recordDispatchEvent, refusal, storageRefusal, threadRefOf, type DispatchDeps, type DispatchResult, type DispatchRow, type RoundCandidate, type Verdict } from "./registry.ts";

export interface GuardDeps extends DispatchDeps {
  readonly threads: Pick<ThreadReadPort, "listThreads">;
  /** Наш `originPluginId`: фильтр списка тредов (его выставляет хост, подделать нельзя). */
  readonly pluginId: string;
}

export interface ThreadRef {
  readonly nodeId: string;
  readonly threadId: string;
}

export interface Candidates {
  /** Полный набор ключей, наш проект: тред принадлежит записи. */
  readonly owned: readonly ThreadSnapshot[];
  /** Заявляют `dispatchId` записи, но ключ или проект не совпали (подделка/копия): не привязываются. */
  readonly forged: readonly ThreadSnapshot[];
  /** Кандидаты из событий, которых нет среди наших тредов (чужой `originPluginId`, удалён, не существует). */
  readonly notOurs: readonly string[];
  /** Увиденные прежде свои треды, которые это чтение не подтвердило: их отсутствие не доказано. Могут пересекаться с `notOurs`. */
  readonly lost?: readonly string[];
}

/** Набор раунда из текущего чтения хоста. */
export function roundCandidates(nodeId: string, found: Candidates): RoundCandidate[] {
  const of = (verdict: Verdict) => (s: ThreadSnapshot): RoundCandidate => ({ node_id: nodeId, thread_id: s.id, verdict, deleted: s.deletedAt !== null });
  const unread = (verdict: Verdict) => (id: string): RoundCandidate => ({ node_id: nodeId, thread_id: id, verdict, deleted: false });
  const lost = found.lost ?? [];
  const foreign = found.notOurs.filter((id) => !lost.includes(id));
  return [...found.owned.map(of("owned")), ...found.forged.map(of("forged")), ...foreign.map(unread("not_ours")), ...lost.map(unread("recorded"))];
}

/** Событие по паре «узел:тред» уже записано (повторная сверка не плодит события; журнал только дописывается). */
export function hasThreadEvent(tx: Tx, correlationId: string, action: string, result: string, thread: ThreadRef): boolean {
  return tx.get(
    "SELECT 1 AS x FROM event WHERE correlation_id = ? AND action = ? AND result = ? AND instr(entity_refs_json, ?) > 0 LIMIT 1",
    [correlationId, action, result, `"id":${JSON.stringify(`${thread.nodeId}:${thread.threadId}`)}`],
  ) !== undefined;
}

/** Событие записывается один раз на (действие, результат, тред). */
export function recordThreadEventOnce(
  tx: Tx, deps: DispatchDeps, row: DispatchRow, e: { readonly action: string; readonly result: string; readonly confidence: "observed" | "reconciled"; readonly payload?: unknown }, thread: ThreadRef,
): boolean {
  if (hasThreadEvent(tx, row.correlation_id, e.action, e.result, thread)) return false;
  recordDispatchEvent(tx, deps, row, row.rev, { ...e, threads: [thread] });
  return true;
}

/** Треды-кандидаты, названные событиями о привязке (`thread_candidate`, `binding_conflict`, `metadata_anomaly`): проверяются по id (Р2-4б). */
export function eventCandidateIds(tx: SqlReader, row: DispatchRow, nodeId: string): string[] {
  const rows = tx.all<{ entity_refs_json: string | null }>(
    "SELECT entity_refs_json FROM event WHERE correlation_id = ? AND action IN ('dispatch.thread_candidate', 'dispatch.binding_conflict', 'dispatch.metadata_anomaly', 'attempt.host_mismatch') ORDER BY seq",
    [row.correlation_id],
  );
  const own = ownThreadRefs(rows, row.dispatch_id).filter((ref) => ref.startsWith(`${nodeId}:`));
  return [...new Set(own.map((ref) => ref.slice(nodeId.length + 1)))];
}

/** Ссылки «узел:тред» из событий этой записи запуска: `correlation_id` у запуска не единствен (в схеме единственны попытка и сторона). */
function ownThreadRefs(rows: readonly { readonly entity_refs_json: string | null }[], dispatchId: string): string[] {
  return rows.flatMap((r) => {
    const refs = JSON.parse(r.entity_refs_json ?? "[]") as { type: string; id: string }[];
    return refs.some((x) => x.type === "remote_dispatch" && x.id === dispatchId) ? refs.filter((x) => x.type === "thread").map((x) => x.id) : [];
  });
}

/** Фиксированный предел `threadIds` одного запроса списка (`ThreadListFilter`). */
const IDS_PER_REQUEST = 200;

/** Читает по ID порциями; отказ порции возвращается вместе с тем, что прочитано до него. */
async function byIds(deps: GuardDeps, ids: readonly string[]): Promise<{ readonly found: readonly ThreadSnapshot[]; readonly failed?: string }> {
  const found: ThreadSnapshot[] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
    const page = await deps.threads.listThreads({ originPluginId: deps.pluginId, threadIds: ids.slice(i, i + IDS_PER_REQUEST), includeHidden: true });
    if (!page.ok) return { found, failed: page.error.code };
    found.push(...page.value);
  }
  return { found };
}

/**
 * Кандидаты записи: все страницы списка наших тредов проекта (порядок не обещан — ранней остановки нет) плюс треды-кандидаты из
 * событий, проверенные **по id** с тем же фильтром `originPluginId`. Тред-зеркало (`state="mirror"`, ADR-0005 §1а) и треды без наших
 * ключей dispatch не кандидаты. Сбой чтения — отказ целиком: «не прочитано» не равно «не найдено».
 */
export async function collectCandidates(deps: GuardDeps, row: DispatchRow, projectId: string, eventThreadIds: readonly string[], keep: (seen: Candidates) => DispatchResult<true> = () => ({ ok: true, value: true })): Promise<DispatchResult<Candidates>> {
  const listed = await deps.threads.listThreads({ originPluginId: deps.pluginId, projectId, includeHidden: true });
  if (!listed.ok) return refusal("host_read_failed", listed.error.code);
  const byId = new Map<string, ThreadSnapshot>(listed.value.map((s) => [s.id, s]));
  const extra = eventThreadIds.filter((id) => !byId.has(id));
  const checked = await byIds(deps, extra);
  for (const s of checked.found) byId.set(s.id, s);
  if (checked.failed !== undefined) {
    // Увиденное до отказа записывается сразу: следующее чтение этот тред может уже не назвать.
    const kept = keep({ ...classifyCandidates(row, projectId, byId.values()), notOurs: [] });
    return kept.ok ? refusal("host_read_failed", checked.failed) : kept;
  }
  const notOurs = extra.filter((id) => !byId.has(id));
  return { ok: true, value: { ...classifyCandidates(row, projectId, byId.values()), notOurs } };
}

/** Полученные свидетельства — в журнал одной единицей: после этого сбой следующего чтения хоста ссылок не теряет. */
function noteCandidates(tx: Tx, deps: DispatchDeps, row: DispatchRow, found: Candidates): void {
  const note = (action: string, result: string, threadId: string, payload?: unknown) =>
    recordThreadEventOnce(tx, deps, row, { action, result, confidence: "observed", ...(payload === undefined ? {} : { payload }) }, { nodeId: deps.nodeId, threadId });
  for (const s of found.owned) note("dispatch.thread_candidate", "observed", s.id);
  for (const s of found.forged) note("dispatch.metadata_anomaly", "forged_or_invalid", s.id, { field: "keys_or_project" });
  // Тред, прежде прочитанный как свой, не чужой: он пропал (удалён либо скрыт).
  for (const id of found.notOurs) {
    const mine = hasThreadEvent(tx, row.correlation_id, "dispatch.thread_candidate", "observed", { nodeId: deps.nodeId, threadId: id });
    note("dispatch.metadata_anomaly", mine ? "own_thread_gone" : "origin_not_ours", id);
  }
}

/** Общий поиск старта, сверки и стража: по известным ссылкам и списку, свидетельства — сразу в журнал. */
export async function searchCandidates(deps: GuardDeps, row: DispatchRow, projectId: string): Promise<DispatchResult<Candidates>> {
  const seen = deps.uow.read((rd) => eventCandidateIds(rd, row, deps.nodeId));
  const keep = (found: Candidates): DispatchResult<true> => {
    const noted = deps.uow.run((tx) => noteCandidates(tx, deps, row, found));
    return noted.ok ? { ok: true, value: true } : storageRefusal(noted);
  };
  const found = await collectCandidates(deps, row, projectId, seen, keep);
  if (!found.ok) return found;
  const value = withLost(deps, row, seen, found.value);
  const kept = keep(value);
  return kept.ok ? { ok: true, value } : kept;
}

/** Увиденный свой тред, которого это чтение не назвало ни своим, ни подделкой: пропавший. */
function withLost(deps: GuardDeps, row: DispatchRow, seen: readonly string[], found: Candidates): Candidates {
  const read = new Set([...found.owned, ...found.forged].map((s) => s.id));
  const unread = seen.filter((id) => !read.has(id));
  if (unread.length === 0) return found;
  const mine = new Set(deps.uow.read((rd) => journaledOwned(rd, row)));
  const lost = unread.filter((id) => mine.has(`${deps.nodeId}:${id}`));
  return { ...found, lost };
}

function classifyCandidates(row: DispatchRow, projectId: string, snapshots: Iterable<ThreadSnapshot>) {
  const owned: ThreadSnapshot[] = [];
  const forged: ThreadSnapshot[] = [];
  for (const s of snapshots) {
    if (s.imperium.state === "invalid") {
      // ADR-0005 §1а: `invalid` (в том числе kind=mirror с ключами dispatch) не исключается из сверки: заявляет наш dispatchId — подделка, не привязывается.
      const raw = s.imperium.raw;
      if (typeof raw === "object" && raw !== null && (raw as { dispatchId?: unknown }).dispatchId === row.dispatch_id) forged.push(s);
      continue;
    }
    if (s.imperium.state !== "dispatch" || s.imperium.value.dispatchId !== row.dispatch_id) continue;
    (metadataMismatch(s.imperium, row) === null && s.projectId === projectId ? owned : forged).push(s);
  }
  return { owned, forged };
}

/** Ставит остановку и архив лишнего треда через outbox (идемпотентные намерения) и пишет событие `dispatch.duplicate_fenced` один раз. */
export function fenceDuplicate(tx: Tx, deps: DispatchDeps, row: DispatchRow, snap: ThreadSnapshot): boolean {
  const thread = { nodeId: deps.nodeId, threadId: snap.id };
  if (!recordThreadEventOnce(tx, deps, row, { action: "dispatch.duplicate_fenced", result: "duplicate_fenced", confidence: "reconciled", payload: { deleted: snap.deletedAt !== null } }, thread)) return false;
  // Удалённому треду останавливать и архивировать нечего; ресурсы не освобождаются никем до подтверждения остановки (ADR-0005 §2 п.3).
  if (snap.deletedAt !== null) return true;
  const now = deps.clock.now();
  const base = { effectClass: "idempotent" as const, payload: { threadId: snap.id }, correlationId: row.correlation_id, createdAt: now, createdBy: deps.createdBy };
  const origin = { kind: "internal" as const, nodeId: deps.nodeId, step: "fence_duplicate" };
  enqueue(tx, { ...base, origin, id: deps.newId(), kind: "thread.stop", dedupeKey: `dispatch:stop:${row.dispatch_id}:${snap.id}` });
  enqueue(tx, { ...base, origin, id: deps.newId(), kind: "thread.archive", dedupeKey: `dispatch:archive:${row.dispatch_id}:${snap.id}` });
  return true;
}

/** Свои треды записи, когда-либо увиденные чтением хоста или ответом spawn (журнал): могут быть живы, даже если из списка пропали. */
export function journaledOwned(tx: Tx | SqlReader, row: DispatchRow): string[] {
  return ownThreadRefs(tx.all<{ entity_refs_json: string | null }>(
    "SELECT entity_refs_json FROM event WHERE correlation_id = ? AND action = 'dispatch.thread_candidate' ORDER BY seq", [row.correlation_id]), row.dispatch_id);
}

/** Свидетельства конкуренции привязанному треду: чтение хоста, журнал, конфликты и открытый вопрос. */
export function rivalRefs(tx: SqlReader, nodeId: string, row: DispatchRow, owned: readonly ThreadSnapshot[]): string[] {
  const bound = `${row.thread_node_id}:${row.thread_id}`;
  const all = new Set([...owned.map((s) => `${nodeId}:${s.id}`), ...journaledOwned(tx, row), ...ownerDecided(tx, row)]);
  return [...all].filter((ref) => ref !== bound);
}

/** Идентификаторы тредов, которые владелец решает сам: «событие X, ответ Y» (ADR-0005 §1 п.6) — не останавливаются автоматически. */
function ownerDecided(tx: SqlReader, row: DispatchRow): ReadonlySet<string> {
  const rows = tx.all<{ entity_refs_json: string | null }>("SELECT entity_refs_json FROM event WHERE correlation_id = ? AND action = 'dispatch.binding_conflict' AND result = 'other_thread_bound' AND EXISTS (SELECT 1 FROM json_each(entity_refs_json) ref WHERE json_extract(ref.value,'$.type')='remote_dispatch' AND json_extract(ref.value,'$.id')=?)", [row.correlation_id, row.dispatch_id]);
  const ids = new Set<string>();
  for (const r of rows) {
    for (const ref of JSON.parse(r.entity_refs_json ?? "[]") as { type: string; id: string }[]) {
      if (ref.type === "thread") ids.add(ref.id);
    }
  }
  const question = tx.get<{ options_json: string }>("SELECT options_json FROM question WHERE id=?", [`question:duplicate_thread_needs_owner:${row.dispatch_id}`]);
  if (question) for (const ref of JSON.parse(question.options_json).detail.threads) ids.add(ref);
  return ids;
}

export interface GuardValue {
  readonly fenced: readonly ThreadRef[];
  readonly kept: ThreadRef | null;
}

/**
 * Страж дубликатов (ADR-0005 §2 п.6): после `bound` ищет другие треды с тем же `dispatchId` и полным набором ключей; лишние → `duplicate_fenced`
 * (событие + намерения `stop` и `archive`). Привязанный тред остаётся (ответ собственного `spawn` авторитетен, §1 п.6); тред из `binding_conflict`
 * «событие X, ответ Y» оставлен решению владельца. Повторный проход ничего не добавляет. Для выданного повтора проверяются кандидаты и до привязки. Оба возможных треда передаются владельцу.
 */
export async function guardDuplicates(deps: GuardDeps, dispatchId: string): Promise<DispatchResult<GuardValue>> {
  const row = deps.uow.read((rd) => readDispatch(rd, dispatchId));
  if (row === undefined) return refusal("dispatch_not_found");
  if (row.state !== "bound" && !deps.uow.read(rd => hasIssuedRetry(rd, row))) return { ok: true, value: { fenced: [], kept: null } };
  const projectId = deps.uow.read((rd) => intentOf(rd, dispatchId)).projectId;
  if (projectId === undefined) return refusal("intent_not_found");
  const found = await searchCandidates(deps, row, projectId);
  if (!found.ok) return found;
  const res = deps.uow.run(tx => guardInTx(tx, deps, dispatchId, found.value));
  return res.ok ? { ok: true, value: res.value } : storageRefusal(res);
}

function guardInTx(tx: Tx, deps: GuardDeps, dispatchId: string, candidates: Candidates): GuardValue {
  const current = readDispatch(tx, dispatchId);
  const kept = current ? threadRefOf(current) : null;
  if (!current) return { fenced: [], kept: null };
  const value = actOnCandidates(tx, deps, current, kept, candidates);
  if (kept) settleRivals(tx, deps, current, kept, candidates);
  return value;
}

function actOnCandidates(tx: Tx, deps: GuardDeps, current: DispatchRow, kept: ThreadRef | null, candidates: Candidates): GuardValue {
  if (hasIssuedRetry(tx, current)) {
    // После ответа второй кандидат может оказаться запоздалым оригиналом.
    const refs = new Set([...ownerDecided(tx, current), ...journaledOwned(tx, current)]);
    for (const candidate of candidates.owned) refs.add(`${deps.nodeId}:${candidate.id}`);
    if (kept) refs.add(`${kept.nodeId}:${kept.threadId}`);
    if (refs.size > 1) restoreDuplicateQuestion(tx, deps, current, [...refs], roundCandidates(deps.nodeId, candidates));
    return { fenced: [], kept };
  }
  if (!kept) return { fenced: [], kept: null };
  return { fenced: fenceCandidates(tx, deps, current, kept, candidates), kept };
}

/** Архивный дубль держит вопрос до подтверждённого конца хода и разбора остановки. */
function archivedStopUnsettled(tx: Tx, row: DispatchRow, thread: ThreadSnapshot): boolean {
  if (!turnOver(thread.status)) return true;
  const stop = tx.get<{ state: OutboxState; attempts: number }>(
    "SELECT state, attempts FROM outbox WHERE dedupe_key = ?",
    [`dispatch:stop:${row.dispatch_id}:${thread.id}`],
  );
  if (stop === undefined) return false;
  switch (stop.state) {
    case "pending":
    case "inflight": return stop.attempts > 0;
    case "failed": {
      const duplicate = questionStatus(tx, `question:duplicate_thread_needs_owner:${row.dispatch_id}`);
      return (duplicate ?? questionStatus(tx, `question:binding_conflict:${row.dispatch_id}`)) !== "answered";
    }
    case "unknown": return true;
    default: return false;
  }
}

function liveSeconds(tx: Tx, nodeId: string, row: DispatchRow, keptId: string, candidates: Candidates): ThreadSnapshot[] {
  const mine = new Set(journaledOwned(tx, row));
  return [...candidates.owned, ...candidates.forged.filter((s) => mine.has(`${nodeId}:${s.id}`))]
    .filter((s) => s.id !== keptId && s.deletedAt === null)
    .filter((s) => s.archivedAt === null || archivedStopUnsettled(tx, row, s));
}

const questionStatus = (tx: Tx, id: string): string | undefined => tx.get<{ status: string }>("SELECT status FROM question WHERE id = ?", [id])?.status;

/** Снятый или закрытый вопрос открывается снова; открытый не переписывается, поэтому событий проходы не прибавляют. */
function reopenQuestion(tx: Tx, deps: GuardDeps, row: DispatchRow, refs: readonly string[], candidates: Candidates): void {
  const duplicate = questionStatus(tx, `question:duplicate_thread_needs_owner:${row.dispatch_id}`);
  const status = duplicate ?? questionStatus(tx, `question:binding_conflict:${row.dispatch_id}`);
  if (status === "open") return;
  const round = roundCandidates(deps.nodeId, candidates);
  if (duplicate === undefined) return askBindingConflict(tx, deps, row, MANY_THREADS, round);
  restoreDuplicateQuestion(tx, deps, row, refs, round, true);
}

/**
 * D1027, только после удачного полного чтения: виден живой второй тред — вопрос о нём открыт и попытка не оживает; не виден —
 * вопрос о конфликте снимается. Вопрос о дубле после повтора чтением не снимается. В журнал пишется только смена состояния.
 */
function settleRivals(tx: Tx, deps: GuardDeps, row: DispatchRow, kept: ThreadRef, candidates: Candidates): void {
  if (!conflictSeen(tx, row)) return;
  const seconds = liveSeconds(tx, deps.nodeId, row, kept.threadId, candidates);
  const state = seconds.length > 0 ? "dispatch.rivals_seen" : "dispatch.rivals_gone";
  if (rivalsState(tx, row) !== state) {
    recordDispatchEvent(tx, deps, row, row.rev, { action: state, result: seconds.length > 0 ? "multiple_threads" : "single_thread", confidence: "reconciled", threads: [kept] });
  }
  if (seconds.length === 0) return supersedeQuestion(tx, deps, row, `question:binding_conflict:${row.dispatch_id}`, "rivals_gone");
  reopenQuestion(tx, deps, row, [kept, ...seconds.map((s) => ({ nodeId: deps.nodeId, threadId: s.id }))].map((t) => `${t.nodeId}:${t.threadId}`), candidates);
}

function fenceCandidates(tx: Tx, deps: GuardDeps, row: DispatchRow, bound: ThreadRef, candidates: Candidates): ThreadRef[] {
  const fenced: ThreadRef[] = [];
  const conflicts = ownerDecided(tx, row);
  restoreDuplicateQuestion(tx, deps, row, [...conflicts], roundCandidates(deps.nodeId, candidates));
  for (const s of candidates.owned) {
    if (s.id === bound.threadId || conflicts.has(`${deps.nodeId}:${s.id}`)) continue;
    if (fenceDuplicate(tx, deps, row, s)) fenced.push({ nodeId: deps.nodeId, threadId: s.id });
  }
  return fenced;
}
