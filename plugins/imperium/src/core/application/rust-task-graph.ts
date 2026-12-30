import { findCycle, validateDependencyEdges, type DependencyEdge, type RustCorePort } from "../domain/dependencies.ts";
import { compareAndSetMeta, type MetaWriteContext } from "../storage/meta.ts";
import { ImmediateRequiredError, StorageBusyError } from "../storage/sql-port.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx, UnitOfWork } from "../storage/unit-of-work.ts";

interface GraphContext extends MetaWriteContext {
  readonly core: RustCorePort;
}

interface GraphInput {
  readonly campaignId: string;
  readonly edges: readonly DependencyEdge[];
  readonly expectedRev?: string;
}

function refusal(code: string, params: { path?: string[]; index?: number; reason?: string } = {}) {
  const status = code === "rev_conflict" ? "conflict" : code === "transaction_aborted" ? "unknown" : "rejected";
  const retryable = ["storage_busy", "rev_conflict", "core_unavailable", "transaction_aborted", "safe_mode"].includes(code);
  return { ok: false, status, error: { code, params, retryable } } as const;
}

function checkGraph(core: RustCorePort, existing: DependencyEdge[], edges: readonly DependencyEdge[], base = existing) {
  const scan = findCycle(core, existing);
  if (!scan.ok) return refusal(scan.error.code);
  if (scan.value.path.length) return refusal("task_graph_corrupt", { path: scan.value.path });
  const decision = validateDependencyEdges(core, base, edges);
  if (decision.ok) return decision;
  const { code, ...params } = decision.error;
  return refusal(code, params);
}

function insert(tx: Tx, edge: DependencyEdge, ctx: MetaWriteContext) {
  tx.run(`INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?)`, [edge.task, edge.dependsOn, edge.kind ?? "blocks", ctx.now, ctx.now, ctx.createdBy]);
}

function inCampaign(tx: Tx, campaignId: string, edges: readonly DependencyEdge[]) {
  const tasks = new Set(tx.all<{ id: string }>("SELECT id FROM task WHERE campaign_id=?", [campaignId]).map(row => row.id));
  return edges.every(edge => tasks.has(edge.task) && tasks.has(edge.dependsOn));
}

export function recordTaskDependencies(tx: Tx, { campaignId, edges, expectedRev }: GraphInput, ctx: GraphContext) {
  if (tx.immediate !== true) return refusal("invalid_argument", { reason: "immediate_required" });
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(campaignId)) return refusal("invalid_argument", { reason: "meta_task_graph_key" });
  const key = `task_graph_rev:${campaignId}`;
  const current = tx.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [key])?.value ?? "0";
  const existing = tx.all<DependencyEdge>(`SELECT d.task_id AS task, d.depends_on_task_id AS dependsOn, d.kind
    FROM task_dependency d JOIN task t ON t.id = d.task_id WHERE t.campaign_id = ?
    ORDER BY d.task_id, d.depends_on_task_id, d.kind`, [campaignId]);
  const decision = checkGraph(ctx.core, existing, edges);
  if (!decision.ok) return decision;
  const { pending, already_exists } = decision.value;
  if (pending.length) {
    if (!inCampaign(tx, campaignId, pending)) return refusal("invalid_id");
    const expected = expectedRev ?? current;
    if (!compareAndSetMeta(tx, key, expected, String(Number(expected) + 1), ctx)) return refusal("rev_conflict");
    for (const edge of pending) insert(tx, edge, ctx);
  }
  return { ok: true, status: "ok", value: { recorded: pending.length, already_exists } } as const;
}

const revisionKey = (campaignId: string) => `task_graph_rev:${campaignId}`;

/** Версия графа кампании строкой, как она лежит в `meta`; нет ключа — «0». */
export const graphRevision = (reader: SqlReader, campaignId: string) =>
  reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [revisionKey(campaignId)])?.value ?? "0";

interface Replacement {
  readonly campaignId: string;
  readonly task: string;
  readonly from: string;
  /** `null` — зависимость только снимается. */
  readonly to: string | null;
  readonly expectedRev?: string;
}

/** Коды ядра вне перечня операции замены (P3B-04g): предел элементов запроса, негодный id, негодный вид ребра в графе. */
const REPLACE_CODES: Readonly<Record<string, string>> = {
  invalid_request: "limit_exceeded", invalid_id: "dependency_target_invalid", unsupported_value: "task_graph_corrupt",
};

/** Всё до первой записи: `undefined` — ребро `task → from` вида `blocks` вправе смениться на `added`. */
function replacementRefusal(tx: Tx, change: Replacement, core: RustCorePort | undefined, added: DependencyEdge | undefined) {
  const existing = tx.all<DependencyEdge>(`SELECT d.task_id AS task, d.depends_on_task_id AS dependsOn, d.kind
    FROM task_dependency d JOIN task t ON t.id = d.task_id WHERE t.campaign_id = ?
    ORDER BY d.task_id, d.depends_on_task_id, d.kind`, [change.campaignId]);
  const rest = existing.filter(edge => edge.task !== change.task || edge.dependsOn !== change.from || edge.kind !== "blocks");
  if (rest.length === existing.length) return refusal("dependency_not_found");
  // Снятие цикл создать не может: ядро не вызывается.
  if (added === undefined) return undefined;
  if (core === undefined) return refusal("core_unavailable");
  const decision = checkGraph(core, existing, [added], rest);
  if (!decision.ok) return refusal(REPLACE_CODES[decision.error.code] ?? decision.error.code, decision.error.params);
  // Ребро уже есть — прежнее не снимается молча; цель вне кампании не вставляется.
  const fits = decision.value.pending.length === 1 && inCampaign(tx, change.campaignId, [added]);
  return fits ? undefined : refusal("dependency_target_invalid");
}

/** Замена цели одной блокирующей зависимости либо её снятие; единица работы — `BEGIN IMMEDIATE`. */
export function replaceTaskDependency(tx: Tx, change: Replacement, ctx: Omit<GraphContext, "core"> & { readonly core?: RustCorePort }) {
  if (tx.immediate !== true) return refusal("invalid_argument", { reason: "immediate_required" });
  const added = change.to === null ? undefined : { task: change.task, dependsOn: change.to, kind: "blocks" };
  const refused = replacementRefusal(tx, change, ctx.core, added);
  if (refused) return refused;
  const before = change.expectedRev ?? graphRevision(tx, change.campaignId);
  const after = Number(before) + 1;
  if (!compareAndSetMeta(tx, revisionKey(change.campaignId), before, String(after), ctx)) return refusal("rev_conflict");
  tx.run("DELETE FROM task_dependency WHERE task_id=? AND depends_on_task_id=? AND kind='blocks'", [change.task, change.from]);
  if (added) insert(tx, added, ctx);
  return { ok: true, status: "ok", value: { graph_rev_before: Number(before), graph_rev_after: after } } as const;
}

type GraphOutcome = ReturnType<typeof recordTaskDependencies>;

class GraphRejected extends Error {
  constructor(readonly outcome: GraphOutcome) { super(); }
}

/** Владелец включает в callback проверку повтора, подготовку, запись графа и журнал успеха.
 * Отказ возвращается только за границей отката. Журнал отказа по Q10 ведётся отдельно. */
export function runGraphCommand(unit: UnitOfWork, command: (tx: Tx) => GraphOutcome): GraphOutcome {
  try {
    const result = unit.run(tx => {
      const outcome = command(tx);
      if (!outcome.ok) throw new GraphRejected(outcome);
      return outcome;
    }, { immediate: true });
    if (result.ok) return result.value;
    const { code, reason } = result.error;
    return refusal(code, code === "invalid_argument" && reason ? { reason } : {});
  } catch (error) {
    if (error instanceof GraphRejected) return error.outcome;
    if (error instanceof StorageBusyError) return refusal("storage_busy");
    if (error instanceof ImmediateRequiredError) return refusal("invalid_argument", { reason: "immediate_required" });
    throw error;
  }
}
