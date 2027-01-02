import { z } from "zod";
import { evidenceLevel } from "../domain/live.ts";
import type { RequirementsParse, RequirementsRevision } from "../domain/pipeline-requirements.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

type Head = Pick<RequirementsRevision, "taskId" | "round" | "head">;
type Stamp = { readonly actor: string; readonly now: number };
const modeKey = (runId: string) => `pipeline:requirements-version:${runId}`;
export const requirementVerdictKey = (verifyTaskId: string): string => `pipeline:requirement-verdict:${verifyTaskId}`;

export function removeRequirementVerdict(tx: Tx, verifyTaskId: string): void {
  tx.run("DELETE FROM meta WHERE key = ?", [requirementVerdictKey(verifyTaskId)]);
}

const editionKey = (runId: string, { taskId, round, head }: Head) =>
  `pipeline:requirements:${JSON.stringify([runId, taskId, round, head])}`;
const valueOf = (reader: SqlReader, key: string) => reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;

function insertOnce(tx: Tx, key: string, value: string, by: Stamp): void {
  tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,?) ON CONFLICT(key) DO NOTHING",
    [key, value, by.now, by.now, by.actor]);
}

export const requirementsVersion = (reader: SqlReader, runId: string): 1 | undefined =>
  valueOf(reader, modeKey(runId)) === "1" ? 1 : undefined;

/** У вызывающего уже закреплена подходящая версия конвейера. */
export function markRequirementsRun(tx: Tx, runId: string, by: Stamp): void {
  insertOnce(tx, modeKey(runId), "1", by);
}

const Revision = z.object({ taskId: z.string(), round: z.number().int().positive(), head: z.string(), path: z.string(), fileHash: z.string() });
const Item = z.object({
  id: z.string(), title: z.string(), check: z.string().nullable(), expected: z.string().nullable(), notes: z.array(z.string()),
  level: evidenceLevel.optional(), missing: z.array(z.enum(["check", "expected"])),
});
const Edition = z.object({ revision: Revision, result: z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), items: z.array(Item), assumptions: z.array(z.string()).optional() }),
  z.object({ ok: z.literal(false), code: z.enum(["missing_requirements", "empty_requirements", "duplicate_requirement", "untitled_requirement", "invalid_level", "product_choice_invalid", "product_choice_unapplied"]),
    ids: z.array(z.string()).optional(), detail: z.string().optional() }),
]) });

export function readRequirementsEdition(reader: SqlReader, runId: string, head: Head) {
  const raw = valueOf(reader, editionKey(runId, head));
  if (raw === undefined) return undefined;
  try { return Edition.safeParse(JSON.parse(raw)).data; }
  catch { return undefined; }
}

/** Неизменяемая запись только для той сдачи, чей blob читали. Чистится свободный текст, номера и признаки задаёт разбор. */
export function saveRequirementsEdition(tx: Tx, runId: string, revision: RequirementsRevision, result: RequirementsParse, by: Stamp): void {
  const live = tx.get("SELECT 1 FROM pipeline_card c JOIN task t ON t.id = c.task_id JOIN pipeline_run r ON r.campaign_id = c.campaign_id "
    + "WHERE c.campaign_id = ? AND c.task_id = ? AND c.round = ? AND c.head_commit = ? AND t.phase = 'review' AND r.state IN ('running','waiting_owner')",
    [runId, revision.taskId, revision.round, revision.head]);
  if (!live || requirementsVersion(tx, runId) !== 1) return;
  const cleaner = cleanerOf(tx);
  const ids = result.ok ? result.items.map((item) => item.id) : result.ids ?? [];
  for (const id of ids) cleaner?.literal(id);
  const safe = result.ok && cleaner ? { ok: true, items: result.items.map(({ id, level, missing, ...text }) => ({
    id, missing, ...(level === undefined ? {} : { level }), ...cleaner.record(text),
  })), ...(result.assumptions ? { assumptions: cleaner.text(result.assumptions) } : {}) } : result;
  insertOnce(tx, editionKey(runId, revision), JSON.stringify({ revision, result: safe }), by);
}

export function readRequirementAssumptions(reader: SqlReader, runId: string): readonly string[] {
  if (requirementsVersion(reader, runId) !== 1) return [];
  const card = reader.get<Head>(`SELECT c.task_id AS taskId,c.round,c.head_commit AS head FROM pipeline_card c
    JOIN task t ON t.id=c.task_id JOIN meta m ON m.key='pipeline:requirements:' || json_array(c.campaign_id,c.task_id,c.round,c.head_commit)
    WHERE c.campaign_id=? AND c.kind='work'
    AND c.head_commit IS NOT NULL AND t.phase IN ('review','accepted') ORDER BY c.no DESC LIMIT 1`, [runId]);
  const result = card && readRequirementsEdition(reader, runId, card)?.result;
  return result?.ok ? result.assumptions ?? [] : [];
}
