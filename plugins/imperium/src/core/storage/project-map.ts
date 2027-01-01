import { removeSchemeProposals } from "./project-scheme.ts";
import { queueGraph } from "./code-graph.ts";
import { unassignedMapFiles } from "../domain/project-map-refresh.ts";
import { cancelProjectMapRefresh } from "./project-map-refresh.ts";
import type { ExcludedFile, IntroductionOptions, Part } from "../domain/introduction.ts";
import { mapReportValue, projectMapShape, readReportValue, type ProjectMap, type ReadReport } from "../domain/introduction-map.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

interface MapRow {
  readonly commit_sha: string;
  readonly binding_id: string | null;
  readonly source_key: string | null;
  readonly created_at: number;
  readonly map_json: string;
  readonly stale_json: string;
  readonly incomplete: number;
}

export interface SavedProjectMap {
  readonly commit: string;
  readonly bindingId: string | null;
  readonly sourceKey: string | null;
  readonly createdAt: number;
  readonly map: ProjectMap;
  readonly stale: ReadonlySet<string>;
  readonly incomplete: boolean;
}

interface NewProjectMap {
  readonly projectId: string;
  readonly runId: string;
  readonly bindingId?: string;
  readonly sourceKey?: string;
  readonly commit: string;
  readonly map: ProjectMap;
  readonly incomplete?: boolean;
  readonly now: number;
}

function checkedMapJson(map: ProjectMap): string {
  const checked = projectMapShape.safeParse(map);
  if (!checked.success) throw new ProjectMapReportError(checked.error.issues[0]?.path.join(".") || "map");
  return JSON.stringify(checked.data);
}

export function saveProjectMap(tx: Tx, { projectId, runId, bindingId, sourceKey, commit, map, now, incomplete = false }: NewProjectMap): void {
  tx.run(`INSERT INTO project_map (project_id,source_run_id,binding_id,source_key,commit_sha,created_at,map_json,incomplete)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET source_run_id=excluded.source_run_id,binding_id=excluded.binding_id,source_key=excluded.source_key,
    commit_sha=excluded.commit_sha, created_at=excluded.created_at, map_json=excluded.map_json, stale_json='[]', incomplete=excluded.incomplete`,
  [projectId, runId, bindingId ?? null, sourceKey ?? null, commit, now, checkedMapJson(map), Number(incomplete)]);
}

export function readProjectMap(reader: SqlReader, projectId: string): SavedProjectMap | undefined {
  const row = reader.get<MapRow>("SELECT commit_sha,binding_id,source_key,created_at,map_json,stale_json,incomplete FROM project_map WHERE project_id=?", [projectId]);
  if (row === undefined) return undefined;
  return { commit: row.commit_sha, bindingId: row.binding_id, sourceKey: row.source_key, createdAt: row.created_at, map: projectMapShape.parse(JSON.parse(row.map_json)),
    stale: new Set<string>(JSON.parse(row.stale_json) as string[]), incomplete: row.incomplete === 1 };
}

/** В карте остаётся источник исходных отчётов. Новая ревизия Git обходится без отдельной заявки. */
export function advanceProjectMap(tx: Tx, projectId: string, commit: string, map: ProjectMap, incomplete: boolean): void {
  const saved = tx.get<{ created_at: number }>("UPDATE project_map SET commit_sha=?, map_json=?, stale_json='[]', incomplete=? WHERE project_id=? RETURNING created_at",
    [commit, checkedMapJson(map), Number(incomplete), projectId]);
  if (saved !== undefined) queueGraph(tx, projectId, commit, saved.created_at);
}

/** Список путей сравнивают с исходным коммитом карты. Null означает отсутствующий коммит. */
export function markStaleParts(tx: Tx, projectId: string, head: string, changedPaths: readonly string[] | null): void {
  const found = readProjectMap(tx, projectId);
  if (found === undefined) return;
  const stale: string[] = [];
  let incomplete = unassignedMapFiles(found.map.unread);
  if (head !== found.commit) {
    const changed = new Set(changedPaths);
    const known = new Set(found.map.unread.map(({ path }) => path));
    for (const part of found.map.parts) {
      for (const path of part.paths) known.add(path);
      if (changedPaths === null || part.paths.some(path => changed.has(path))) stale.push(part.key);
    }
    incomplete ||= changedPaths === null || [...changed].some(path => !known.has(path));
  }
  if (incomplete === found.incomplete && stale.length === found.stale.size && stale.every(key => found.stale.has(key))) return;
  tx.run("UPDATE project_map SET stale_json=?, incomplete=? WHERE project_id=?", [JSON.stringify(stale), Number(incomplete), projectId]);
}

export function deleteProjectMap(tx: Tx, projectId: string): void {
  cancelProjectMapRefresh(tx, projectId);
  tx.run("DELETE FROM project_map WHERE project_id=?", [projectId]);
  // Схема собрана из частей этой карты и без неё ничего не значит.
  removeSchemeProposals(tx, projectId);
  tx.run("DELETE FROM project_scheme WHERE project_id=?", [projectId]);
}

export type ReadIntroductionReports = (reader: SqlReader, runId: string, stageKey: string, planRound: number) =>
  readonly { readonly partKey: string | null; readonly report: unknown }[];

interface RecordProjectMap {
  readonly projectId: string;
  readonly runId: string;
  readonly options: IntroductionOptions;
  readonly planRound: number;
  readonly now: number;
  readonly parts: readonly Part[];
  readonly excluded: readonly ExcludedFile[];
  readonly readIntroductionReports: ReadIntroductionReports;
}

const excludedReasons: Record<ExcludedFile["reason"], string> = {
  generated: "Сгенерированный файл", vendored: "Сторонние файлы", binary: "Исключён при разметке",
  too_large: "Превышен размер части", beyond_limit: "За пределами знакомства",
};

export class ProjectMapReportError extends Error {
  constructor(readonly field: string) { super(`introduction_map_report_invalid: ${field}`); }
}

/** Только принятые отчёты текущей разметки. Ошибка откатывает транзакцию и сохраняет прежнюю карту. */
export function recordProjectMap(tx: Tx, input: RecordProjectMap): void {
  const { projectId, runId, options, planRound, now, parts, excluded, readIntroductionReports } = input;
  if (!options.map) return;
  const rows = readIntroductionReports(tx, runId, "ex-read", planRound);
  const reports = new Map(rows.map(({ partKey, report }) => [partKey, report]));
  if (rows.length !== parts.length || reports.size !== parts.length) throw new ProjectMapReportError("read");
  const unread = new Map<string, string>();
  const accepted = new Map<string, Omit<ReadReport, "unread">>();
  for (const part of parts) {
    const parsed = readReportValue(reports.get(part.key), part, parts);
    if (!parsed.ok) throw new ProjectMapReportError(`read.${part.key}.${parsed.field}`);
    const { unread: missing, ...detail } = parsed.value;
    accepted.set(part.key, detail);
    for (const { path, reason } of missing ?? []) unread.set(path, reason);
  }
  const mapRows = readIntroductionReports(tx, runId, "ex-map", planRound);
  if (mapRows.length !== 1 || mapRows[0]?.partKey !== null) throw new ProjectMapReportError("map");
  const report = mapReportValue(mapRows[0].report, parts, excluded);
  if (!report.ok) throw new ProjectMapReportError(report.field);
  for (const { path, reason } of report.value.unread ?? []) unread.set(path, reason);
  for (const { path, reason } of excluded) unread.set(path, excludedReasons[reason]);
  const materialized = parts.map(part => {
    const detail = Object.hasOwn(report.value.parts, part.key) ? report.value.parts[part.key] : accepted.get(part.key);
    if (detail === undefined) throw new ProjectMapReportError(`parts.${part.key}`);
    return { ...detail, key: part.key, title: part.title, paths: [...part.paths] };
  });
  const map = { ...report.value, parts: materialized, unread: [...unread].map(([path, reason]) => ({ path, reason })) };
  saveProjectMap(tx, { projectId, runId, commit: options.commit, now, map,
    ...(options.bindingId === undefined ? {} : { bindingId: options.bindingId }),
    ...(options.sourceKey === undefined ? {} : { sourceKey: options.sourceKey }) });
}
