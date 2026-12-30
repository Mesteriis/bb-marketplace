import { z } from "zod";
import { recommendationsOf, resourceReports, roleCatalogObservation, type AttemptRoleObservation, type ResourceReport } from "../domain/role-observation.ts";
import type { RoleSelection } from "../domain/role-resources.ts";
import type { AttemptRoleVersion } from "../domain/role-versions.ts";
import { putMeta } from "./meta.ts";
import { touchRun } from "./pipeline-seq.ts";
import { attemptRoleKey, parseAttemptRoleVersion, readAttemptRoleVersion, readHistoricalRoleSelections, readRoleVersion } from "./role-versions.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const prefix = "attempt-role-pending:";
const catalogKey = (id: string) => "attempt-role-catalog:" + id;
const reportKey = (id: string) => "attempt-role-report:" + id;
const binding = { threadId: z.string(), nodeId: z.string(), at: z.number(), effectiveConfigId: z.string() };
const catalogEntry = roleCatalogObservation.extend({ ...binding, source: z.literal("bb"), late: z.boolean().optional() });
const reportEntry = z.strictObject({ ...binding, source: z.literal("agent"), resources: resourceReports });
type CatalogEntry = z.infer<typeof catalogEntry>;
const LATE_AFTER_MS = 10_000;

export interface RoleObservationTarget {
  readonly id: string;
  readonly taskId: string;
  readonly threadId: string;
  readonly nodeId: string;
  readonly effectiveConfigId: string;
}
export type PendingRoleObservation = RoleObservationTarget & { readonly boundAt: number };

const targetColumns = "a.id, a.task_id AS taskId, a.thread_id AS threadId, a.thread_node_id AS nodeId, a.effective_config_id AS effectiveConfigId";
const raw = (reader: SqlReader, key: string) => reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;
const stamp = (now: number) => ({ now, createdBy: "role-observation" });

function stored<T>(reader: SqlReader, key: string, schema: z.ZodType<T>): T | undefined {
  return parseStored(raw(reader, key), schema);
}

function parseStored<T>(value: string | null | undefined, schema: z.ZodType<T>): T | undefined {
  if (value == null) return undefined;
  try { return schema.safeParse(JSON.parse(value)).data; }
  catch { return undefined; }
}

type Binding = Pick<RoleObservationTarget, "threadId" | "nodeId" | "effectiveConfigId">;

function sameBinding(a: Binding, b: Binding): boolean {
  return a.threadId === b.threadId && a.nodeId === b.nodeId && a.effectiveConfigId === b.effectiveConfigId;
}

const current = (reader: SqlReader, id: string) => reader.get<RoleObservationTarget>(
  `SELECT ${targetColumns} FROM execution_attempt a WHERE a.id = ? AND a.thread_id IS NOT NULL AND a.thread_node_id IS NOT NULL AND a.effective_config_id IS NOT NULL`, [id],
);

export function selectionAt(reader: SqlReader, pin: AttemptRoleVersion) {
  if (pin.selected !== undefined) return pin.selected;
  const version = readRoleVersion(reader, pin.roleId, pin.version);
  return version?.hash === pin.roleHash ? version.selected : undefined;
}

export function validResourceIndices(reader: SqlReader, attemptId: string | undefined, items: readonly ResourceReport[]): boolean {
  if (items.length === 0) return true;
  const pin = attemptId === undefined ? undefined : readAttemptRoleVersion(reader, attemptId);
  const selection = pin === undefined ? undefined : selectionAt(reader, pin);
  const count = selection === undefined ? 0 : selection.skills.length + selection.servers.length;
  return items.every(({ index }) => index >= 1 && index <= count);
}

export function queueRoleObservation(tx: Tx, id: string, now: number): void {
  if (raw(tx, "attempt-role:" + id) === undefined || current(tx, id) === undefined) return;
  putMeta(tx, prefix + id, id, stamp(now));
}

export function pendingRoleObservations(reader: SqlReader, limit: number, active: readonly string[]): PendingRoleObservation[] {
  return reader.all<PendingRoleObservation>(
    `SELECT ${targetColumns}, m.updated_at AS boundAt FROM meta m JOIN execution_attempt a ON a.id = m.value
      WHERE m.key >= 'attempt-role-pending:' AND m.key < 'attempt-role-pending;' AND a.thread_id IS NOT NULL
       AND a.thread_node_id IS NOT NULL AND a.effective_config_id IS NOT NULL
       AND a.id NOT IN (SELECT value FROM json_each(?)) ORDER BY m.updated_at, m.key LIMIT ?`, [JSON.stringify(active), limit],
  );
}

function touchTaskRun(tx: Tx, taskId: string): void {
  const card = tx.get<{ campaign_id: string }>("SELECT campaign_id FROM pipeline_card WHERE task_id = ?", [taskId]);
  if (card) touchRun(tx, card.campaign_id);
}

export function saveRoleCatalog(tx: Tx, target: PendingRoleObservation, observed: z.infer<typeof roleCatalogObservation>, at: number): boolean {
  const bound = current(tx, target.id);
  if (!bound || !sameBinding(target, bound)) return false;
  const prior = stored(tx, catalogKey(target.id), catalogEntry);
  const fresh = !prior || !sameBinding(target, prior);
  if (fresh) {
    const { id, taskId, boundAt, ...link } = target;
    putMeta(tx, catalogKey(id), JSON.stringify({ ...observed, ...link, at, source: "bb", late: at - boundAt > LATE_AFTER_MS }), stamp(at));
    touchTaskRun(tx, taskId);
  }
  tx.run("DELETE FROM meta WHERE key = ?", [prefix + target.id]);
  return fresh;
}

export function saveResourceReport(tx: Tx, id: string, thread: { nodeId: string; localId: string }, items: readonly ResourceReport[], at: number): void {
  const bound = current(tx, id);
  const pin = readAttemptRoleVersion(tx, id);
  if (!bound || !pin || bound.threadId !== thread.localId || bound.nodeId !== thread.nodeId) return;
  const selection = selectionAt(tx, pin);
  if (!selection) return;
  const allowed = new Set(recommendationsOf(selection).map(({ index }) => index));
  const accepted = items.filter(({ index }) => allowed.has(index));
  if (accepted.length === 0) return;
  const prior = stored(tx, reportKey(id), reportEntry);
  const previous = prior && sameBinding(bound, prior) ? prior.resources : [];
  const resources = [...new Map([...previous, ...accepted].map((item) => [item.index, item])).values()].sort((a, b) => a.index - b.index);
  const { id: _id, taskId, ...link } = bound;
  putMeta(tx, reportKey(id), JSON.stringify({ ...link, source: "agent", at, resources }), stamp(at));
  touchTaskRun(tx, taskId);
}

function catalogOf(entry: CatalogEntry | undefined): AttemptRoleObservation["catalog"] {
  if (!entry) return null;
  const { at, source, skills, servers, late } = entry;
  return { at, source, skills, servers, ...(late === undefined ? {} : { late }) };
}

function storedFor<T extends Binding>(bound: Binding | undefined, value: string | null | undefined, schema: z.ZodType<T>): T | undefined {
  if (!bound) return undefined;
  const entry = parseStored(value, schema);
  return entry && sameBinding(bound, entry) ? entry : undefined;
}

function observationOf(selection: RoleSelection, requested: AttemptRoleObservation["requested"], bound: Binding | undefined,
  rawCatalog: string | null | undefined, rawReport: string | null | undefined): AttemptRoleObservation {
  const catalog = storedFor(bound, rawCatalog, catalogEntry);
  const reported = storedFor(bound, rawReport, reportEntry);
  return { delivery: bound ? "sent" : "prepared", recommendations: recommendationsOf(selection), requested,
    observed: catalog?.observed ?? null, catalog: catalogOf(catalog), reported: reported?.resources ?? [], reportedAt: reported?.at ?? null };
}

export function readRoleObservation(reader: SqlReader, id: string, pin: AttemptRoleVersion, requested: AttemptRoleObservation["requested"]): AttemptRoleObservation | undefined {
  const selection = selectionAt(reader, pin);
  if (!selection) return undefined;
  const bound = current(reader, id);
  return observationOf(selection, requested, bound, bound && raw(reader, catalogKey(id)), bound && raw(reader, reportKey(id)));
}

interface AttemptRoleRow {
  readonly id: string;
  readonly pin: string;
  readonly catalog: string | null;
  readonly report: string | null;
  readonly threadId: string | null;
  readonly nodeId: string | null;
  readonly effectiveConfigId: string | null;
  readonly providerId: string | null;
  readonly model: string | null;
}

function bindingOf({ threadId, nodeId, effectiveConfigId }: AttemptRoleRow): Binding | undefined {
  return threadId === null || nodeId === null || effectiveConfigId === null ? undefined : { threadId, nodeId, effectiveConfigId };
}

type AttemptRoleFacts = { readonly roleVersion: AttemptRoleVersion; readonly roleObservation?: AttemptRoleObservation };

/** Снимки страницы читаются вместе, включая текущую попытку вне страницы. */
export function readAttemptRoleFacts(reader: SqlReader, ids: readonly string[]): ReadonlyMap<string, AttemptRoleFacts> {
  if (ids.length === 0) return new Map();
  const rows = reader.all<AttemptRoleRow>(
    `SELECT a.id, pin.value AS pin, catalog.value AS catalog, report.value AS report,
            a.thread_id AS threadId, a.thread_node_id AS nodeId, a.effective_config_id AS effectiveConfigId,
            a.provider_id AS providerId, a.model
     FROM execution_attempt a
     JOIN meta pin ON pin.key = ? || a.id
     LEFT JOIN meta catalog ON catalog.key = ? || a.id
     LEFT JOIN meta report ON report.key = ? || a.id
     WHERE a.id IN (SELECT value FROM json_each(?))`,
    [attemptRoleKey(""), catalogKey(""), reportKey(""), JSON.stringify(ids)],
  );
  const pinned = rows.map((row) => ({ row, roleVersion: parseAttemptRoleVersion(row.pin) }));
  const historical = readHistoricalRoleSelections(reader, pinned.map(({ roleVersion }) => roleVersion).filter(({ selected }) => selected === undefined));
  return new Map(pinned.map(({ row, roleVersion }) => {
    const selection = roleVersion.selected ?? historical.get(roleVersion);
    if (selection === undefined) return [row.id, { roleVersion }];
    const roleObservation = observationOf(selection, { providerId: row.providerId, model: row.model }, bindingOf(row), row.catalog, row.report);
    return [row.id, { roleVersion, roleObservation }];
  }));
}
