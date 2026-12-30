import { z } from "zod";
import { deleteRequest, deletionCandidates, describeRequestDeletion, type DeletionCandidate } from "../../core/storage/delete-request.ts";
import { canonicalJson, sha256Hex } from "../../core/storage/hash-chain.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { InvalidArgument } from "../../core/storage/unit-of-work.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { RpcMethod } from "./panel.ts";
import { permitted, transferOwner } from "./panel-permissions.ts";
import { archiveRequestThreads, hasSharedRequestThread, restoreRequestThreads } from "./request-delete-archive.ts";
import { holdRequestWork } from "./request-work-lock.ts";

const List = z.array(z.string().min(1).max(128)).min(1).max(100)
  .refine(ids => new Set(ids).size === ids.length);
const Preview = z.strictObject({ ids: List.optional(), projectId: z.string().optional(), projectIds: z.array(z.string()).max(1000).optional() });
const Apply = z.strictObject({ ids: List, fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const fail = (code: string) => ({ ok: false as const, code });
const success = <T>(value: T) => ({ ok: true as const, value });

type Selection = z.infer<typeof Apply>;
type Plan = { id: string; threads: string[] };

type Candidate = { row: DeletionCandidate; projects: readonly (string | null)[] };

const fingerprint = (rows: readonly Candidate[]) => sha256Hex(canonicalJson(
  [...rows].sort((a, b) => a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0),
));

function projectsOf(reader: SqlReader, row: DeletionCandidate): readonly (string | null)[] {
  if (row.project !== null) return [row.project];
  const projects = reader.all<{ project: string }>(`
    SELECT project_id AS project FROM task WHERE campaign_id=?
    UNION SELECT a.project_id FROM artifact a JOIN task t ON t.id=a.task_id WHERE t.campaign_id=?
    ORDER BY project`, [row.id, row.id]);
  return projects.length ? projects.map(({ project }) => project) : [null];
}

function candidates(reader: SqlReader, ids: readonly string[] | null, onlyClosed = true): Candidate[] {
  return deletionCandidates(reader, ids, onlyClosed).map(row => ({ row, projects: projectsOf(reader, row) }));
}

function allowed(context: TransportsContext, reader: SqlReader, candidate: Candidate) {
  return candidate.projects.every(project =>
    permitted(context, reader, "request.delete.apply", ["campaign.view", "request_stop"], project === null ? {} : { project }));
}

function collect(context: TransportsContext, reader: SqlReader, choice: Selection) {
  const actor = transferOwner(context, reader);
  if (!actor) return fail("permission_denied");
  const rows = candidates(reader, choice.ids, false);
  if (rows.some(row => !allowed(context, reader, row))) return fail("not_found");
  if (rows.length !== choice.ids.length || fingerprint(rows) !== choice.fingerprint) return fail("request_changed");
  const selected = new Set(choice.ids);
  const plans: Plan[] = [];
  for (const id of choice.ids) {
    const plan = describeRequestDeletion(reader, id, selected);
    if (!plan.ok) return plan;
    plans.push({ id, threads: plan.threads });
  }
  return success({ actor, plans });
}

function commit(context: TransportsContext, selection: Selection, expected: readonly Plan[], archived: ReadonlySet<string>) {
  const stored = context.storage.uow.run(tx => {
    if (hasSharedRequestThread(tx, selection.ids, archived)) return fail("request_changed");
    const checked = collect(context, tx, selection);
    if (!checked.ok) return checked;
    const { plans, actor } = checked.value;
    if (JSON.stringify(plans) !== JSON.stringify(expected)) return fail("request_changed");
    const selected = new Set(selection.ids);
    for (const { id } of plans) {
      const result = deleteRequest(tx, id, { now: context.clock.now(), actor, selected });
      if (!result.ok) throw new InvalidArgument("Состояние заявки изменилось во время удаления.", result.code);
    }
    return success({ deleted: plans.length });
  }, { immediate: true });
  return stored.ok ? stored.value : fail(stored.error.code);
}

function preview(context: TransportsContext): RpcMethod {
  return (input) => {
    const parsed = Preview.safeParse(input);
    if (!parsed.success) return fail("invalid_payload");
    const { ids, projectId, projectIds } = parsed.data;
    const subjects = projectIds ?? (projectId === undefined ? undefined : [projectId]);
    return context.storage.uow.read(reader => {
      if (!transferOwner(context, reader)) return fail("permission_denied");
      const rows = candidates(reader, ids ?? null).filter(candidate =>
        (!subjects || candidate.projects.some(project => subjects.includes(project ?? ""))) && allowed(context, reader, candidate));
      return success({ rows: rows.map(({ row }) => row), fingerprint: fingerprint(rows) });
    });
  };
}

async function settleArchiveRollback(
  context: TransportsContext, selection: Selection, result: ReturnType<typeof fail>, archived: ReadonlySet<string>,
) {
  if (!archived.size) return result;
  if (result.code === "outcome_unknown" || result.code === "transaction_aborted") {
    try {
      if (context.storage.uow.read(reader => deletionCandidates(reader, selection.ids, false).length) === 0) return fail("outcome_unknown");
    } catch { return fail("archive_rollback_failed"); }
  }
  return await restoreRequestThreads(context, archived) ? result : fail("archive_rollback_failed");
}

async function erase(context: TransportsContext, selection: Selection, signal: AbortSignal) {
  const cancelled = () => context.stopping() || signal.aborted;
  if (cancelled()) return fail("storage_unavailable");
  const checked = context.storage.uow.run(reader => collect(context, reader, selection));
  if (!checked.ok) return fail(checked.error.code);
  if (!checked.value.ok) return checked.value;
  const { plans } = checked.value.value;
  const archived = new Set<string>();
  const moved = await archiveRequestThreads(context, plans, signal, archived).catch(() => "thread_archive_pending" as const);
  if (moved !== "ok") return settleArchiveRollback(context, selection, fail(moved), archived);
  if (cancelled()) return settleArchiveRollback(context, selection, fail("storage_unavailable"), archived);
  let result;
  try { result = commit(context, selection, plans, archived); }
  catch { result = fail("outcome_unknown"); }
  return result.ok ? result : settleArchiveRollback(context, selection, result, archived);
}

function apply(context: TransportsContext): RpcMethod {
  return async (input, abort) => {
    const parsed = Apply.safeParse(input);
    if (!parsed.success) return fail("invalid_payload");
    const release = holdRequestWork(context.storage.uow, parsed.data.ids);
    if (!release) return fail("cleanup_busy");
    try { return await erase(context, parsed.data, abort ?? new AbortController().signal); }
    finally { release(); }
  };
}

export const requestDeletionRpc = (context: TransportsContext) => ({
  "request.delete.preview": preview(context), "request.delete.apply": apply(context),
});
