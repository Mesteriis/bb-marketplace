import { introductionBindingId } from "../../core/storage/pipeline-introduction.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { archiveCascade, idleArchiveThread } from "./pipeline-tidy.ts";
import { archiveSettledRequestThread, restoreArchivedRequestThread } from "./threads.ts";
import { tidyThread } from "./tidy-reconcile.ts";

function usedElsewhere(reader: SqlReader, included: string, thread: string): boolean {
  return reader.get(`WITH planned AS (SELECT value FROM json_each(?))
    SELECT 1 FROM pipeline_run WHERE main_thread=? AND campaign_id NOT IN planned
    UNION ALL SELECT 1 FROM coordinator_session WHERE thread_id=? AND campaign_id NOT IN planned
    UNION ALL SELECT 1 FROM execution_attempt a JOIN task t ON t.id=a.task_id WHERE a.thread_id=? AND t.campaign_id NOT IN planned
    UNION ALL SELECT 1 FROM remote_dispatch d JOIN execution_attempt a ON a.id=d.attempt_id
      JOIN task t ON t.id=a.task_id WHERE d.thread_id=? AND t.campaign_id NOT IN planned LIMIT 1`,
    [included, thread, thread, thread, thread]) !== undefined;
}

export function hasSharedRequestThread(reader: SqlReader, selected: readonly string[], threads: Iterable<string>): boolean {
  const included = JSON.stringify(selected);
  return [...threads].some(thread => usedElsewhere(reader, included, thread));
}

type Thread = NonNullable<Awaited<ReturnType<typeof tidyThread>>>;
type ArchiveResult = "ok" | "request_changed" | "thread_archive_pending";
const archived = (thread: Thread): boolean => thread.archivedAt !== null || thread.deletedAt !== null;
const available = (thread: Thread | null, pluginId: string): thread is Thread =>
  thread !== null && !archived(thread) && thread.originPluginId === pluginId;
const stillIdle = (fresh: Thread, previous: Thread) => fresh.updatedAt === previous.updatedAt && idleArchiveThread(fresh);

async function openCascade(bb: TransportsContext["bb"], id: string, own: ReadonlySet<string>, matches: (thread: Thread) => boolean, signal: AbortSignal) {
  const cascade = await archiveCascade(bb.sdk, id, signal);
  if (!cascade?.every(other => own.has(other))) return undefined;
  const open = new Set([id]);
  for (const child of cascade) {
    if (child === id) continue;
    const dependent = await tidyThread(bb, child, signal);
    if (!dependent || archived(dependent)) continue;
    if (dependent.originPluginId !== bb.pluginId || !matches(dependent) || !idleArchiveThread(dependent)) return undefined;
    open.add(child);
  }
  return open;
}

async function observeArchive(bb: TransportsContext["bb"], open: ReadonlySet<string>): Promise<string[]> {
  const signal = AbortSignal.timeout(5_000);
  const observed = await Promise.all([...open].map(async id => {
    const thread = await tidyThread(bb, id, signal).catch(() => null);
    return thread && thread.archivedAt !== null && thread.deletedAt === null ? id : null;
  }));
  return observed.filter(id => id !== null);
}

async function deliverArchive(bb: TransportsContext["bb"], id: string, open: ReadonlySet<string>, signal: AbortSignal, archivedByCall: Set<string>) {
  signal.throwIfAborted();
  const receipt = await archiveSettledRequestThread(bb.sdk, id, signal).catch(() => undefined);
  const moved = receipt?.archivedThreadIds ?? await observeArchive(bb, open);
  for (const thread of moved) archivedByCall.add(thread);
  return (receipt?.ok ?? [...open].every(thread => moved.includes(thread))) && moved.includes(id);
}

async function archiveOne(
  bb: TransportsContext["bb"], id: string, own: ReadonlySet<string>,
  shared: (threads: Iterable<string>) => boolean, matches: (thread: Thread) => boolean, signal: AbortSignal, archivedByCall: Set<string>,
): Promise<ArchiveResult> {
  const thread = await tidyThread(bb, id, signal);
  if (!available(thread, bb.pluginId)) return "ok";
  if (!matches(thread)) return "request_changed";
  if (!idleArchiveThread(thread)) return "thread_archive_pending";
  const open = await openCascade(bb, id, own, matches, signal);
  if (!open) return "thread_archive_pending";
  const fresh = await tidyThread(bb, id, signal);
  if (!fresh || archived(fresh)) return "ok";
  if (!matches(fresh)) return "request_changed";
  if (!stillIdle(fresh, thread)) return "thread_archive_pending";
  if (shared(open)) return "request_changed";
  return await deliverArchive(bb, id, open, signal, archivedByCall) ? "ok" : "thread_archive_pending";
}

/** Используем проверки действующей уборки тредов. Репозиторий и ветки здесь не открываем. */
export async function archiveRequestThreads(context: TransportsContext, plans: readonly { id: string; threads: string[] }[], signal: AbortSignal, archivedByCall: Set<string>): Promise<ArchiveResult> {
  const selection = plans.map(({ id }) => id);
  const included = JSON.stringify(selection);
  const all = new Set(plans.flatMap(({ threads }) => threads));
  const own = context.storage.uow.read(reader => new Set([...all].filter(id => !usedElsewhere(reader, included, id))));
  const shared = (threads: Iterable<string>) => context.storage.uow.read(reader => hasSharedRequestThread(reader, selection, threads));
  const pinned = context.storage.uow.read(reader => {
    const expected = new Map<string, Set<string | null>>();
    for (const plan of plans) {
      const pin = introductionBindingId(reader, plan.id);
      if (pin === undefined) continue;
      // Отвязка не стирает владельца уже созданного треда. Поиск по другой привязке здесь недопустим.
      const source = pin === null ? undefined : reader.get<{ bb_project_id: string }>(
        `SELECT b.bb_project_id FROM project_binding b JOIN campaign c ON c.project_id=b.project_id
         WHERE b.id=? AND c.id=?`, [pin, plan.id],
      );
      for (const id of plan.threads) {
        const choices = expected.get(id) ?? new Set();
        choices.add(source?.bb_project_id ?? null);
        expected.set(id, choices);
      }
    }
    return expected;
  });
  const matches = (thread: Thread) => {
    const expected = pinned.get(thread.id);
    return expected === undefined || (expected.size === 1 && expected.has(thread.projectId));
  };
  for (const id of own) {
    if (context.stopping() || signal.aborted) return "thread_archive_pending";
    const time = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
    const result = await archiveOne(context.bb, id, own, shared, matches, time, archivedByCall);
    if (result !== "ok") return result;
  }
  return "ok";
}

export async function restoreRequestThreads(context: TransportsContext, archived: ReadonlySet<string>): Promise<boolean> {
  let restored = true;
  for (const id of [...archived].reverse()) {
    const ok = await restoreArchivedRequestThread(context.bb.sdk, id, AbortSignal.timeout(5_000)).catch(() => false);
    if (!ok) restored = false;
  }
  return restored;
}
