import { z } from "zod";
import { INTRODUCTION_BINDING_LOST, INTRODUCTION_PIPELINE, type IntroductionOptions, type Inventory } from "../domain/introduction.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const Options = z.object({ bindingId: z.string().min(1).optional(), sourceKey: sha.optional(), refresh: z.literal(true).optional(), scheme: z.boolean().optional(), commit: sha, map: z.boolean(), review: z.boolean() });
const InventorySchema = z.strictObject({
  commit: sha, dirty: z.boolean(),
  files: z.array(z.strictObject({
    path: z.string().min(1), lines: z.number().int().nonnegative(), bytes: z.number().int().nonnegative(),
    kind: z.enum(["text", "binary", "symlink", "submodule"]),
  })),
});

const optionsKey = (runId: string): string => `pipeline:introduction:${runId}`;
const wishesKey = (runId: string): string => `pipeline:introduction-wishes:${runId}`;
const inventoryKey = (runId: string): string => `pipeline:introduction-inventory:${runId}`;

function read(reader: SqlReader, key: string): unknown {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key]);
  if (row === undefined) return undefined;
  try { return JSON.parse(row.value); } catch { return undefined; }
}

export const readIntroductionOptions = (reader: SqlReader, runId: string): IntroductionOptions | undefined =>
  Options.safeParse(read(reader, optionsKey(runId))).data;

export const readIntroductionInventory = (reader: SqlReader, runId: string): Inventory | undefined =>
  InventorySchema.safeParse(read(reader, inventoryKey(runId))).data;

export function saveIntroduction(tx: Tx, runId: string, input: IntroductionOptions & { readonly inventory?: Inventory }, now: number, by: string): void {
  const rows = [[optionsKey(runId), JSON.stringify(Options.parse(input))]];
  if (input.inventory !== undefined) rows.push([inventoryKey(runId), JSON.stringify(InventorySchema.parse(input.inventory))]);
  for (const [key, value] of rows) {
    tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?)", [key!, value!, now, now, by]);
  }
}


export const readIntroductionWishes = (reader: SqlReader, runId: string): readonly string[] =>
  z.array(z.string()).safeParse(read(reader, wishesKey(runId))).data ?? [];

export function saveIntroductionWishes(tx: Tx, runId: string, lines: readonly string[], now: number, by: string): void {
  if (lines.length === 0) return;
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?)",
    [wishesKey(runId), JSON.stringify(lines), now, now, by]);
}


/** Предикат для запросов с псевдонимами r (pipeline_run) и b (project_binding). */
export const INTRODUCTION_BINDING_MATCH = `(r.pipeline_id <> 'existing-project' OR (b.ref_state = 'ok' AND b.id = (
  SELECT CASE WHEN json_valid(m.value) THEN json_extract(m.value,'$.bindingId') END
  FROM meta m WHERE m.key='pipeline:introduction:' || r.campaign_id
)))`;

/** undefined — обычная заявка, null — у знакомства отсутствует закреплённая привязка. */
export function introductionBindingId(reader: SqlReader, runId: string): string | null | undefined {
  const run = reader.get<{ pipeline_id: string; options: string | null }>(
    `SELECT r.pipeline_id,m.value AS options FROM pipeline_run r
     LEFT JOIN meta m ON m.key='pipeline:introduction:' || r.campaign_id WHERE r.campaign_id=?`, [runId],
  );
  if (run?.pipeline_id !== INTRODUCTION_PIPELINE) return undefined;
  try {
    return Options.safeParse(JSON.parse(run.options ?? "null")).data?.bindingId ?? null;
  } catch {
    return null;
  }
}

export function activeRequestBinding(reader: SqlReader, runId: string, projectId: string | null, nodeId: string) {
  const bindingId = introductionBindingId(reader, runId);
  if (bindingId === null) return undefined;
  return reader.get<{ id: string; rev: number; bb_project_id: string }>(
    `SELECT id,rev,bb_project_id FROM project_binding WHERE project_id=? AND node_id=? AND state='active'
       AND (? IS NULL OR (id=? AND ref_state='ok'))`, [projectId, nodeId, bindingId ?? null, bindingId ?? null],
  );
}

export function introductionBindingLost(reader: SqlReader, runId: string): boolean {
  return reader.get("SELECT 1 FROM pipeline_run WHERE campaign_id=? AND wait_reason=?", [runId, INTRODUCTION_BINDING_LOST]) !== undefined;
}
