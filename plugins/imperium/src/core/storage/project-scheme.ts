import { z } from "zod";
import { partLinks } from "../domain/code-graph.ts";
import { INTRODUCTION_PIPELINE } from "../domain/introduction.ts";
import { SCHEME_PIPELINE, applyChanges, isSchemeTestEdge, resolveScheme, schemeDiff, schemeLinks, schemeShape, type BlockLink, type ResolvedScheme, type Scheme, type SchemeChange } from "../domain/project-scheme.ts";
import { changeKeys, changeReasons, changesOf, schemeConflicts, type SchemeConflict } from "../domain/scheme-proposal.ts";
import { touchRun } from "./pipeline-seq.ts";
import { readGraph } from "./code-graph.ts";
import { readProjectMap, type SavedProjectMap } from "./project-map.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import { InvalidArgument, type Tx } from "./unit-of-work.ts";

const partKeys = (map: SavedProjectMap | undefined): ReadonlySet<string> => new Set(map?.map.parts.map(part => part.key));

export function storedScheme(reader: SqlReader, projectId: string): Scheme | undefined {
  const row = reader.get<{ scheme_json: string }>("SELECT scheme_json FROM project_scheme WHERE project_id=?", [projectId]);
  return row === undefined ? undefined : schemeShape.safeParse(JSON.parse(row.scheme_json)).data;
}

export function composingScheme(reader: SqlReader, projectId: string): boolean {
  return reader.get(`SELECT 1 FROM pipeline_run r JOIN campaign c ON c.id=r.campaign_id
    LEFT JOIN meta m ON m.key='pipeline:introduction:' || r.campaign_id
    WHERE c.project_id=? AND r.state IN ('backlog','running','paused','waiting_owner')
      AND (r.pipeline_id=? OR (r.pipeline_id=? AND
        CASE WHEN json_valid(m.value) THEN json_extract(m.value,'$.scheme') END = 1))
    LIMIT 1`, [projectId, SCHEME_PIPELINE, INTRODUCTION_PIPELINE]) !== undefined;
}

export function readScheme(reader: SqlReader, projectId: string): ResolvedScheme | undefined {
  const scheme = storedScheme(reader, projectId);
  return scheme === undefined ? undefined : resolveScheme(scheme, partKeys(readProjectMap(reader, projectId)));
}

export function saveScheme(tx: Tx, projectId: string, scheme: Scheme, now: number): void {
  const parsed = schemeShape.safeParse({ blocks: scheme.blocks, rules: scheme.rules });
  if (!parsed.success) throw new InvalidArgument("Неверный формат схемы проекта.");
  const validated = applyChanges(parsed.data, [], partKeys(readProjectMap(tx, projectId)));
  if (!validated.ok) throw new InvalidArgument(validated.problems.join("\n"));
  cleanerOf(tx)?.guard(parsed.data);
  tx.run(`INSERT INTO project_scheme (project_id,scheme_json,updated_at) VALUES (?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET scheme_json=excluded.scheme_json,updated_at=excluded.updated_at`,
  [projectId, JSON.stringify(parsed.data), now]);
}

export function readSchemeLinks(reader: SqlReader, projectId: string): readonly BlockLink[] | undefined {
  const scheme = storedScheme(reader, projectId);
  return scheme && readLinksForScheme(reader, projectId, scheme);
}

export function readLinksForScheme(reader: SqlReader, projectId: string, scheme: Scheme): readonly BlockLink[] | undefined {
  const map = readProjectMap(reader, projectId);
  if (map === undefined) return undefined;
  const graph = readGraph(reader, projectId);
  if (graph === undefined || graph.bindingId !== map.bindingId || graph.sourceKey === null || graph.sourceKey !== map.sourceKey ||
      !graph.builders.some(builder => builder.files !== undefined)) return undefined;
  const links = partLinks(map.map.parts, graph.files.filter(edge => !isSchemeTestEdge(edge)));
  return schemeLinks(resolveScheme(scheme, partKeys(map)), links);
}

const shapeOfProposal = schemeShape.extend({
  conflicts: z.array(z.strictObject({ place: z.string(), title: z.string() })).optional(),
  reasons: z.record(z.string(), z.string()).optional(),
});
const rowsOf = (reader: SqlReader, runId: string) => reader.get<{ project_id: string; base_json: string; scheme_json: string }>(
  "SELECT project_id,base_json,scheme_json FROM project_scheme_proposal WHERE campaign_id=?", [runId]);

const removedProposalKey = (runId: string): string => `pipeline:scheme-map-deleted:${runId}`;
export const schemeProposalRemoved = (reader: SqlReader, runId: string): boolean =>
  reader.get("SELECT 1 FROM meta WHERE key=?", [removedProposalKey(runId)]) !== undefined;

export function removeSchemeProposals(tx: Tx, projectId: string): void {
  const active = tx.all<{ id: string; updated_at: number }>(`SELECT r.campaign_id AS id,r.updated_at
    FROM project_scheme_proposal p JOIN pipeline_run r ON r.campaign_id=p.campaign_id
    WHERE p.project_id=? AND r.state IN ('backlog','running','paused','waiting_owner')`, [projectId]);
  for (const { id, updated_at } of active) {
    tx.run("INSERT OR IGNORE INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,'1',?,?,'pipeline')",
      [removedProposalKey(id), updated_at, updated_at]);
    touchRun(tx, id);
  }
  tx.run("DELETE FROM project_scheme_proposal WHERE project_id=?", [projectId]);
}

export function beginSchemeProposal(tx: Tx, runId: string, projectId: string, now: number): void {
  if (schemeProposalRemoved(tx, runId)) return;
  const scheme = storedScheme(tx, projectId);
  if (!scheme) return;
  cleanerOf(tx)?.guard(scheme);
  const body = JSON.stringify(scheme);
  tx.run(`INSERT INTO project_scheme_proposal(campaign_id,project_id,base_json,scheme_json,updated_at)
    VALUES (?,?,?,?,?) ON CONFLICT(campaign_id) DO NOTHING`, [runId, projectId, body, body, now]);
}

export function readSchemeProposal(reader: SqlReader, runId: string) {
  const row = rowsOf(reader, runId);
  if (!row) return undefined;
  const base = schemeShape.safeParse(JSON.parse(row.base_json)).data;
  const proposal = shapeOfProposal.safeParse(JSON.parse(row.scheme_json)).data;
  if (!base || !proposal) return undefined;
  const keys = partKeys(readProjectMap(reader, row.project_id));
  const { conflicts, reasons, ...scheme } = proposal;
  return { projectId: row.project_id, base: resolveScheme(base, keys), scheme: resolveScheme(scheme, keys), keys,
    conflicts: conflicts ?? [], reasons: reasons ?? {} };
}

export const proposedScheme = (reader: SqlReader, runId: string): Scheme | undefined => readSchemeProposal(reader, runId)?.scheme;

export function proposalDiff(reader: SqlReader, runId: string) {
  const row = readSchemeProposal(reader, runId);
  if (!row) return undefined;
  const diff = schemeDiff(row.base, row.scheme);
  const ids = changeKeys(diff);
  return ids.length || row.conflicts.length ? { diff, ids, conflicts: row.conflicts, reasons: row.reasons } : undefined;
}

export function proposeScheme(tx: Tx, runId: string, changes: readonly SchemeChange[], now: number, extend = false) {
  const row = readSchemeProposal(tx, runId);
  if (row === undefined) return { ok: false as const, problems: ["У заявки нет принятой схемы для изменения."] };
  const proposed = applyChanges(extend ? row.scheme : row.base, changes, row.keys);
  if (!proposed.ok) return proposed;
  if (cleanerOf(tx)?.dirty(changes)) return { ok: false as const, problems: ["В изменениях схемы обнаружены защищённые данные."] };
  const payload = { ...proposed.scheme, reasons: { ...(extend ? row.reasons : {}), ...changeReasons(changes) } };
  tx.run("UPDATE project_scheme_proposal SET scheme_json=?,updated_at=? WHERE campaign_id=?", [JSON.stringify(payload), now, runId]);
  return proposed;
}

function keepConflicts(tx: Tx, runId: string, row: NonNullable<ReturnType<typeof readSchemeProposal>>, conflicts: SchemeConflict[], now: number): SchemeConflict[] {
  const { blocks, rules } = row.scheme;
  tx.run("UPDATE project_scheme_proposal SET scheme_json=?,updated_at=? WHERE campaign_id=?",
    [JSON.stringify({ blocks, rules, reasons: row.reasons, conflicts }), now, runId]);
  return conflicts;
}

export function acceptProposedScheme(tx: Tx, runId: string, now: number): SchemeConflict[] {
  const row = readSchemeProposal(tx, runId);
  if (!row) return [];
  const edits = changesOf(schemeDiff(row.base, row.scheme));
  if (!edits.length) return [];
  const current = readScheme(tx, row.projectId);
  if (!current) return keepConflicts(tx, runId, row, [{ place: "scheme", title: "Принятая схема исчезла" }], now);
  const conflicts = [...schemeConflicts(row.base, current, edits)];
  if (conflicts.length) return keepConflicts(tx, runId, row, conflicts, now);
  const next = applyChanges(current, edits, row.keys);
  if (!next.ok) return keepConflicts(tx, runId, row, next.problems.map(title => ({ place: "scheme", title })), now);
  saveScheme(tx, row.projectId, next.scheme, now);
  return [];
}
