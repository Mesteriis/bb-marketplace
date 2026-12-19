// Поиск кандидатов-тредов и страж дубликатов (P3D-03; ADR-0005 §2 п.1–3, п.6, §1а, §2а). Хост только читается: изменяющие вызовы
// (`stop`, `archive`) ставятся намерениями в outbox, исполняет диспетчер (ADR-0001 п.4). Метаданные тредов недоверенные (ADR-0005 §4):
// тред принадлежит записи только при полном наборе семи ключей, нашем `originPluginId` (фильтр списка) и совпавшем проекте.
import type { AdapterResult, CallOptions, QueuedMessage, ThreadEventsPage, ThreadEventsRequest, ThreadListFilter, ThreadSnapshot } from "../../ports/index.ts";
import { enqueue } from "../../storage/outbox.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { intentOf, metadataMismatch, readDispatch, recordDispatchEvent, refusal, storageRefusal, threadRefOf, type DispatchDeps, type DispatchResult, type DispatchRow } from "./registry.ts";

/**
 * Только чтение хоста: сверка не вызывает изменяющих методов (ADR-0001 п.4), поэтому типизируется своим узким интерфейсом, а не полным портом
 * потоков; адаптер структурно ему соответствует. Изменения — намерения outbox, исполняет диспетчер.
 */
export interface ThreadReadPort {
  getThread(request: { readonly threadId: string }, options?: CallOptions): Promise<AdapterResult<ThreadSnapshot>>;
  listThreads(filter: ThreadListFilter, options?: CallOptions): Promise<AdapterResult<readonly ThreadSnapshot[]>>;
  listThreadEvents(request: ThreadEventsRequest, options?: CallOptions): Promise<AdapterResult<ThreadEventsPage>>;
  listQueuedMessages(request: { readonly threadId: string }, options?: CallOptions): Promise<AdapterResult<readonly QueuedMessage[]>>;
}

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

/**
 * Кандидаты записи: все страницы списка наших тредов проекта (порядок не обещан — ранней остановки нет) плюс треды-кандидаты из
 * событий, проверенные **по id** с тем же фильтром `originPluginId`. Тред-зеркало (`state="mirror"`, ADR-0005 §1а) и треды без наших
 * ключей dispatch не кандидаты. Сбой чтения — отказ целиком: «не прочитано» не равно «не найдено».
 */
export async function collectCandidates(deps: GuardDeps, row: DispatchRow, projectId: string, eventThreadIds: readonly string[]): Promise<DispatchResult<Candidates>> {
  const listed = await deps.threads.listThreads({ originPluginId: deps.pluginId, projectId, includeHidden: true });
  if (!listed.ok) return refusal("host_read_failed", listed.error.code);
  const byId = new Map<string, ThreadSnapshot>(listed.value.map((s) => [s.id, s]));
  const extra = eventThreadIds.filter((id) => !byId.has(id)).slice(0, 200);
  const notOurs: string[] = [];
  if (extra.length > 0) {
    const checked = await deps.threads.listThreads({ originPluginId: deps.pluginId, threadIds: extra, includeHidden: true });
    if (!checked.ok) return refusal("host_read_failed", checked.error.code);
    for (const s of checked.value) byId.set(s.id, s);
    for (const id of extra) if (!byId.has(id)) notOurs.push(id);
  }
  const owned: ThreadSnapshot[] = [];
  const forged: ThreadSnapshot[] = [];
  for (const s of byId.values()) {
    if (s.imperium.state === "invalid") {
      // ADR-0005 §1а: `invalid` (в том числе kind=mirror с ключами dispatch) не исключается из сверки: заявляет наш dispatchId — подделка, не привязывается.
      const raw = s.imperium.raw;
      if (typeof raw === "object" && raw !== null && (raw as { dispatchId?: unknown }).dispatchId === row.dispatch_id) forged.push(s);
      continue;
    }
    if (s.imperium.state !== "dispatch" || s.imperium.value.dispatchId !== row.dispatch_id) continue;
    (metadataMismatch(s.imperium, row) === null && s.projectId === projectId ? owned : forged).push(s);
  }
  return { ok: true, value: { owned, forged, notOurs } };
}

/** Ставит остановку и архив лишнего треда через outbox (идемпотентные намерения) и пишет событие `dispatch.duplicate_fenced` один раз. */
export function fenceDuplicate(tx: Tx, deps: DispatchDeps, row: DispatchRow, snap: ThreadSnapshot): boolean {
  const thread = { nodeId: deps.nodeId, threadId: snap.id };
  if (!recordThreadEventOnce(tx, deps, row, { action: "dispatch.duplicate_fenced", result: "duplicate_fenced", confidence: "reconciled", payload: { deleted: snap.deletedAt !== null } }, thread)) return false;
  // Удалённому треду останавливать и архивировать нечего; ресурсы не освобождаются никем до подтверждения остановки (ADR-0005 §2 п.3).
  if (snap.deletedAt !== null) return true;
  const now = deps.clock.now();
  const base = { effectClass: "idempotent" as const, payload: { threadId: snap.id }, correlationId: row.correlation_id, createdAt: now, createdBy: deps.createdBy };
  enqueue(tx, { ...base, id: deps.newId(), kind: "thread.stop", dedupeKey: `dispatch:stop:${row.dispatch_id}:${snap.id}` });
  enqueue(tx, { ...base, id: deps.newId(), kind: "thread.archive", dedupeKey: `dispatch:archive:${row.dispatch_id}:${snap.id}` });
  return true;
}

/** Идентификаторы тредов, которые владелец решает сам: «событие X, ответ Y» (ADR-0005 §1 п.6) — не останавливаются автоматически. */
function ownerDecided(tx: Tx, row: DispatchRow): ReadonlySet<string> {
  const rows = tx.all<{ entity_refs_json: string | null }>("SELECT entity_refs_json FROM event WHERE correlation_id = ? AND action = 'dispatch.binding_conflict' AND result = 'other_thread_bound'", [row.correlation_id]);
  const ids = new Set<string>();
  for (const r of rows) {
    for (const ref of JSON.parse(r.entity_refs_json ?? "[]") as { type: string; id: string }[]) {
      if (ref.type === "thread") ids.add(ref.id);
    }
  }
  return ids;
}

export interface GuardValue {
  readonly fenced: readonly ThreadRef[];
  readonly kept: ThreadRef | null;
}

/**
 * Страж дубликатов (ADR-0005 §2 п.6): после `bound` ищет другие треды с тем же `dispatchId` и полным набором ключей; лишние → `duplicate_fenced`
 * (событие + намерения `stop` и `archive`). Привязанный тред остаётся (ответ собственного `spawn` авторитетен, §1 п.6); тред из `binding_conflict`
 * «событие X, ответ Y» оставлен решению владельца. Повторный проход ничего не добавляет. Запись не в `bound` — хост не вызывается.
 */
export async function guardDuplicates(deps: GuardDeps, dispatchId: string): Promise<DispatchResult<GuardValue>> {
  const row = deps.uow.read((rd) => readDispatch(rd, dispatchId));
  if (row === undefined) return refusal("dispatch_not_found");
  const bound = threadRefOf(row);
  if (row.state !== "bound" || bound === null) return { ok: true, value: { fenced: [], kept: null } };
  const projectId = deps.uow.read((rd) => intentOf(rd, dispatchId)).projectId;
  if (projectId === undefined) return refusal("intent_not_found");
  const found = await collectCandidates(deps, row, projectId, []);
  if (!found.ok) return found;
  const res = deps.uow.run((tx): ThreadRef[] => {
    const fenced: ThreadRef[] = [];
    const conflicts = ownerDecided(tx, row);
    for (const s of found.value.forged) {
      recordThreadEventOnce(tx, deps, row, { action: "dispatch.metadata_anomaly", result: "forged_or_invalid", confidence: "observed", payload: { field: "keys_or_project" } }, { nodeId: deps.nodeId, threadId: s.id });
    }
    for (const s of found.value.owned) {
      if (s.id === bound.threadId || conflicts.has(`${deps.nodeId}:${s.id}`)) continue;
      if (fenceDuplicate(tx, deps, row, s)) fenced.push({ nodeId: deps.nodeId, threadId: s.id });
    }
    return fenced;
  });
  return res.ok ? { ok: true, value: { fenced: res.value, kept: bound } } : storageRefusal(res);
}
