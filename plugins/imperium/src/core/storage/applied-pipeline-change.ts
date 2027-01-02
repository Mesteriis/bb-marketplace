import { evidenceLevel } from "../domain/live.ts";
import { readAppliedChangeRecords } from "./applied-change-record.ts";
import { z } from "zod";
import { TERMINAL_ATTEMPT_STATES } from "../domain/attempt-machine.ts";
import { changeBasis } from "../domain/pipeline-change.ts";
import type { RequirementItem } from "../domain/pipeline-requirements.ts";
import { normalizePlanEstimate } from "../domain/pipeline-plan-estimates.ts";
import { PLAN_CARD } from "../domain/pipeline-plan.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { readJson } from "./json-read.ts";
import type { SqlReader } from "./sql-port.ts";

const Entry = z.object({ id: z.string(), title: z.string(), check: z.string().nullable(), expected: z.string().nullable(),
  level: evidenceLevel.optional(), notes: z.array(z.string()).default([]), missing: z.array(z.enum(["check", "expected"])).default([]) });
const Position = z.object({
  checks: z.array(z.string()).optional(), key: PLAN_CARD.shape.key, nextKey: PLAN_CARD.shape.key.optional(), reason: z.string(),
  effect: z.enum(["keep", "retest", "replace", "correct", "add", "remove", "compensate"]),
  fact: z.object({ taskId: z.string(), merged: z.enum(["included", "absent", "unknown"]),
    conflicts: z.array(z.string()), bundles: z.array(z.string()), evidence: z.array(z.string()) }).optional(),
});
const Card = PLAN_CARD.extend({
  role: z.string().nullable(), label: z.string().nullable(), commands: z.array(z.string()), covers: z.array(z.string()).optional(),
  // Карточка уже прошла разбор плана: её пробелы оценки считает чтение, а не строгая форма техлида.
  estimateGaps: z.array(z.string()).optional(),
}).transform(({ estimate, estimateGaps: _gaps, ...card }) => ({ ...card, ...(estimate === null ? {} : normalizePlanEstimate(estimate)) }));
const RequirementRef = z.object({ id: z.string() });
const RequirementEdit = z.object({ before: RequirementRef.nullable(), after: RequirementRef.nullable() });
const fields = {
  v: z.literal(1), previewHash: z.string(), requirements: z.array(Entry), changes: z.array(z.json()),
  scenarios: z.array(z.string()).optional(), interfaces: z.array(z.json()).optional(),
};
const Preview = z.discriminatedUnion("kind", [
  z.object({ ...fields, kind: z.literal("requirements"),
    preparations: z.array(z.object({ taskId: z.string(), stageKey: z.string() })).optional() }),
  z.object({ ...fields, kind: z.literal("plan"), plan: z.array(Card), positions: z.array(Position) }),
]);
export type ChangePreview = z.output<typeof Preview>;
export const changePreview = (value: unknown) => Preview.safeParse(value).data;

export const reviewKey = (id: string) => `pipeline:change-review:${id}`;
export const mergeKey = (id: string) => `pipeline:change-merge:${id}`;
export const replacedPreparationKey = (id: string) => `pipeline:change-preparation:${id}`;
export const revisionFileKey = (id: string) => `pipeline:change-file:${id}`;

export function affectedKeys(preview: ChangePreview): readonly string[] {
  return preview.kind === "plan" ? preview.positions.filter(row => row.effect !== "keep" && row.effect !== "add").map(row => row.key) : [];
}

/** Изменения независимых карточек и прогноз в отпечаток не входят. */
export function changeWorkFingerprint(reader: SqlReader, runId: string, preview: ChangePreview): string {
  const keys = JSON.stringify(affectedKeys(preview));
  const preparations = JSON.stringify(preview.kind === "requirements" ? preview.preparations?.map(row => row.taskId) ?? [] : []);
  const rows = reader.all(`SELECT c.task_id,c.plan_key,c.round,c.head_commit,c.merge_json,t.phase,t.current_attempt_id
    FROM pipeline_card c JOIN task t ON t.id = c.task_id
    WHERE c.campaign_id = ? AND (c.task_id IN (SELECT value FROM json_each(?)) OR c.plan_key IN (SELECT value FROM json_each(?))
      OR c.subject_task_id IN (SELECT task_id FROM pipeline_card WHERE campaign_id = ? AND plan_key IN (SELECT value FROM json_each(?))))
    ORDER BY c.task_id`, [runId, preparations, keys, runId, keys]);
  const run = reader.get<{ limits: string | null }>("SELECT limits_json AS limits FROM pipeline_run WHERE campaign_id = ?", [runId]);
  return sha256Hex(canonicalJson([run?.limits ?? null, rows]));
}

/** Для срока важен и ход независимых работ. Право принять показанную разницу этот отпечаток не определяет. */
export function changeProgressFingerprint(reader: SqlReader, runId: string): string {
  const cards = reader.all(`SELECT c.task_id,c.round,c.verdict,c.wait_reason,c.merge_json,t.phase,t.current_attempt_id,a.execution_state
    FROM pipeline_card c JOIN task t ON t.id=c.task_id LEFT JOIN execution_attempt a ON a.id=t.current_attempt_id
    WHERE c.campaign_id=? AND COALESCE(c.plan_key,'') NOT LIKE 'change:%' ORDER BY c.task_id`, [runId]);
  const checks = reader.all(`SELECT p.task_id,p.round,p.step,p.outcome FROM pipeline_check p
    JOIN pipeline_card c ON c.task_id=p.task_id AND c.round=p.round WHERE c.campaign_id=? ORDER BY p.task_id,p.step`, [runId]);
  return sha256Hex(canonicalJson([cards, checks]));
}

const Impact = z.object({ v: z.literal(1), proposal: Preview, basis: changeBasis });
type Applied = { readonly id: string; readonly revNo: number; readonly preview: ChangePreview;
  readonly origin: z.output<typeof changeBasis>["plan"]; readonly file: string | null; readonly at: number };

function appliedRevisions(reader: SqlReader, runId: string, asOfMs: number | null) {
  const revisions: Applied[] = [];
  for (const row of readAppliedChangeRecords(reader, runId)) {
    if ("damaged" in row) return { damaged: row.damaged, revisions: [] };
    const { impact, digest: _, ...record } = row.saved;
    const saved = Impact.safeParse(impact).data;
    if (!saved) return { damaged: { id: record.id, revNo: record.revNo }, revisions: [] };
    if (asOfMs === null || record.at <= asOfMs) {
      revisions.push({ ...record, preview: saved.proposal, origin: saved.basis.plan });
    }
  }
  return { damaged: undefined, revisions };
}

export const damagedChange = (reader: SqlReader, runId: string) => appliedRevisions(reader, runId, null).damaged;

type PlanChange = Extract<ChangePreview, { kind: "plan" }>;
type PlanSource = NonNullable<Applied["origin"]>;
type Hold = { readonly taskId?: string; readonly filePending: boolean };

function applyPositions(positions: PlanChange["positions"], state: {
  readonly retired: Set<string>; readonly holds: Map<string, Hold[]>; readonly retests: Map<string, string[]>;
  readonly introductions: Map<string, PlanChange["positions"][number][]>;
}, filePending: boolean) {
  for (const row of positions) {
    if (["replace", "correct", "remove", "compensate"].includes(row.effect)) state.retired.add(row.key);
    if (row.effect === "retest") state.retests.set(row.key, [...new Set([...(state.retests.get(row.key) ?? []), ...row.checks ?? []])]);
    const next = row.nextKey ?? (row.effect === "add" ? row.key : undefined);
    if (!next) continue;
    // Объединённые карточки ведут в одну новую: предшественники, остановки и проверки складываются.
    state.introductions.set(next, [...(state.introductions.get(next) ?? []), ...(next === row.key ? [] : state.introductions.get(row.key) ?? []), row]);
    const previousChecks = state.retests.get(row.key);
    if (previousChecks && next !== row.key) state.retests.set(next, [...new Set([...(state.retests.get(next) ?? []), ...previousChecks])]);
    const inherited = state.holds.get(row.key) ?? [];
    state.holds.set(next, [...(next === row.key ? [] : state.holds.get(next) ?? []), ...inherited, { ...(row.fact ? { taskId: row.fact.taskId } : {}), filePending }]);
  }
}

function sameOrigin(a: PlanSource | null | undefined, b: { taskId: string; round: number; head: string | null }) {
  return a?.taskId === b.taskId && a.round === b.round && a.head === b.head;
}

/** Единственное чтение применённых редакций. План хранится полным снимком, остановки, проверки и история номеров накапливаются. */
export function appliedChanges(reader: SqlReader, runId: string, asOfMs: number | null = null) {
  const { revisions, damaged } = appliedRevisions(reader, runId, asOfMs);
  const state = { retired: new Set<string>(), holds: new Map<string, Hold[]>(),
    introductions: new Map<string, PlanChange["positions"][number][]>(),
    retests: new Map<string, string[]>(), preparations: new Map<string, Hold[]>(),
    changedAt: new Map<string, number>(), requirementIds: new Set<string>(), planKeys: new Set<string>() };
  for (const { preview, file, at } of revisions) {
    for (const { id } of preview.requirements) state.requirementIds.add(id);
    for (const diff of preview.changes) {
      const row = RequirementEdit.safeParse(diff).data;
      const id = (row?.after ?? row?.before)?.id;
      if (id) { state.requirementIds.add(id); state.changedAt.set(id, Math.max(at, state.changedAt.get(id) ?? 0)); }
    }
    if (preview.kind === "plan") {
      for (const { key } of preview.plan) state.planKeys.add(key);
      for (const { key, nextKey } of preview.positions) {
        state.planKeys.add(key);
        if (nextKey !== undefined) state.planKeys.add(nextKey);
      }
      applyPositions(preview.positions, state, file === null);
    } else for (const { taskId, stageKey } of preview.preparations ?? []) {
      state.preparations.set(stageKey, [...state.preparations.get(stageKey) ?? [], { taskId, filePending: file === null }]);
    }
  }
  const latest = revisions.at(-1);
  return { ...state, latest, damaged, requirementsFrom: (original: readonly RequirementItem[]) => damaged ? undefined : effectiveRequirementsOf(latest, state.changedAt, original), pending: revisions.find(row => row.file === null),
    planFor: (origin: { taskId: string; round: number; head: string | null }): PlanChange | undefined | null => {
      if (damaged) return null;
      const preview = revisions.filter(row => row.preview.kind === "plan" && sameOrigin(row.origin, origin)).at(-1)?.preview;
      return preview?.kind === "plan" ? preview : undefined;
    } };
}

export const pendingChangeRevision = (reader: SqlReader, runId: string) => appliedChanges(reader, runId).pending;
export const appliedPlan = (reader: SqlReader, runId: string, origin: { taskId: string; round: number; head: string | null }, asOfMs?: number) =>
  appliedChanges(reader, runId, asOfMs).planFor(origin);

export function hasOpenProposal(reader: SqlReader, runId: string): boolean {
  return reader.get(`SELECT 1 FROM change_request WHERE campaign_id = ? AND kind = 'proposal'
    AND state IN ('received','analyzing','awaiting_decision','clarifying')
    AND COALESCE(json_extract(impact_json,'$.failure.code'),'') <> 'requirements_unavailable'
    AND NOT (state = 'clarifying' AND json_type(impact_json,'$.failure') IS 'object') LIMIT 1`, [runId]) !== undefined;
}

/** Порядок запуска замены определяется известным исходом всех остановок предшественника. */
export function changeLaunchHeld(reader: SqlReader, runId: string, key: string | null, stage?: string): boolean {
  const state = appliedChanges(reader, runId);
  if (state.damaged) return true;
  const held = [...(key === null ? [] : state.holds.get(key) ?? []), ...(stage === undefined ? [] : state.preparations.get(stage) ?? [])];
  return held.some(row => row.filePending || (row.taskId !== undefined && unconfirmedStop(reader, runId, row.taskId)));
}

function unconfirmedStop(reader: SqlReader, runId: string, taskId: string): boolean {
  return reader.get(`WITH RECURSIVE affected(id) AS (
    SELECT ? UNION SELECT c.task_id FROM pipeline_card c JOIN affected a ON c.subject_task_id = a.id WHERE c.campaign_id = ?)
    SELECT 1 FROM affected JOIN task t USING (id) JOIN execution_attempt a ON a.task_id = t.id
    WHERE t.phase = 'cancelled' AND a.execution_state NOT IN (SELECT value FROM json_each(?)) LIMIT 1`,
    [taskId, runId, JSON.stringify(TERMINAL_ATTEMPT_STATES)]) !== undefined;
}

const File = z.object({ path: z.string(), head: z.string(), fileHash: z.string() });
export const changeRevisionFile = (reader: SqlReader, runId: string) => File.safeParse(readJson(appliedChanges(reader, runId).latest?.file)).data;


export const changedRequirementTimes = (reader: SqlReader, runId: string): ReadonlyMap<string, number> =>
  appliedChanges(reader, runId).changedAt;

export const retiredPlanKeys = (reader: SqlReader, runId: string): ReadonlySet<string> =>
  appliedChanges(reader, runId).retired;

/** Перевыпущенный анализ может дополнить редакцию, но не отменить уже выбранные владельцем условия. */
function effectiveRequirementsOf(change: Applied | undefined, retired: ReadonlyMap<string, number>, original: readonly RequirementItem[]): readonly RequirementItem[] {
  if (!change) return original;
  if (change.preview.kind === "plan") return change.preview.requirements;
  const chosen = new Set(change.preview.requirements.map(row => row.id));
  return [...change.preview.requirements, ...original.filter(row => !chosen.has(row.id) && !retired.has(row.id))];
}

export const effectiveRequirements = (reader: SqlReader, runId: string, original: readonly RequirementItem[]) =>
  appliedChanges(reader, runId).requirementsFrom(original);
