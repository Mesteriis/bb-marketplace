import { partLinks, type PartLink } from "../domain/code-graph.ts";
import type { ProjectGraph, ProjectGraphEdge } from "../storage/code-graph.ts";
import type { MapPart } from "../domain/introduction-map.ts";
import { size } from "../domain/utf8-size.ts";
import { readProjectMap, type SavedProjectMap } from "../storage/project-map.ts";
import { mapBriefSource, projectMapCheck, saveCardMapBrief } from "../storage/project-map-brief.ts";
import type { Tx } from "../storage/unit-of-work.ts";

import { MAP_BRIEF_BYTES } from "../ports/stage-brief.ts";
const PLANNERS: ReadonlySet<string> = new Set(["imperium-analyst", "imperium-architect", "imperium-lead"]);
const EXECUTORS: ReadonlySet<string> = new Set(["imperium-developer"]);

export interface MapBriefInput {
  readonly role: string;
  readonly paths?: readonly string[];
  readonly text: string;
  readonly checked?: boolean;
}

export interface MapBriefTarget extends MapBriefInput {
  readonly projectId: string;
  readonly runId: string;
  readonly taskId: string;
  readonly round: number;
  readonly bindingId?: string;
}

export const isMapBriefRole = (role: string): boolean => PLANNERS.has(role) || EXECUTORS.has(role);

interface BriefLink extends PartLink {
  readonly graphCommit?: string;
}

function graphLinks(map: SavedProjectMap, graph: ProjectGraph): readonly BriefLink[] {
  const byCommit = new Map<string, ProjectGraphEdge[]>();
  const current: ProjectGraphEdge[] = [];
  for (const edge of graph.files) {
    if (!edge.stale && edge.commit === map.commit) {
      current.push(edge);
      continue;
    }
    const group = byCommit.get(edge.commit) ?? [];
    group.push(edge);
    byCommit.set(edge.commit, group);
  }
  return [
    ...partLinks(map.map.parts, current),
    ...[...byCommit].flatMap(([graphCommit, files]) => partLinks(map.map.parts, files).map(link => ({ ...link, graphCommit }))),
  ];
}

const words = (text: string): readonly string[] =>
  text.normalize("NFC").toLocaleLowerCase("ru").match(/[\p{L}\p{N}_-]{3,}/gu) ?? [];

const inside = (file: string, path: string): boolean => file === path || file.startsWith(path.endsWith("/") ? path : path + "/");
const related = (part: MapPart, paths: readonly string[]): boolean =>
  paths.some(path => part.paths.some(file => inside(file, path)));

function mentions(part: MapPart, query: ReadonlySet<string>): boolean {
  return query.size > 0 && (words([part.key, part.title, part.purpose].join(" ")).some(token => query.has(token))
    || part.paths.some(path => words(path).some(token => query.has(token))));
}

function section(part: MapPart, stale: boolean, compact: boolean): string {
  const title = part.title + (stale ? " · устарела" : "");
  const files = compact || part.mainFiles.length === 0 ? "" : "\nГлавные файлы: " + part.mainFiles.join(", ");
  return "\n\n" + title + "\n" + part.purpose + files;
}

function overview(text: string, limit: number): string {
  if (size(text) <= limit) return text;
  let bytes = size("…");
  let end = 0;
  for (const point of text) {
    bytes += size(point);
    if (bytes > limit) break;
    end += point.length;
  }
  return text.slice(0, end) + "…";
}

/** Заголовок и обзор помещаются всегда. Описание выбранной части входит целиком. */
function mapBriefBlocks(saved: SavedProjectMap | undefined, input: MapBriefInput, links: readonly BriefLink[] = []): readonly string[] | undefined {
  if (saved === undefined) return undefined;
  const planner = PLANNERS.has(input.role);
  if (!planner && !EXECUTORS.has(input.role)) return undefined;
  const paths = input.paths ?? [];
  const query = new Set(words(input.text));
  const selected = saved.map.parts.filter(part => related(part, paths) || (planner && mentions(part, query)));
  const compact = planner && selected.length === 0;
  if (!planner && selected.length === 0) return undefined;

  const header = "При расхождении верь коду.\nКоммит: " + saved.commit
    + (input.checked === false ? " · не проверено" : "")
    + (saved.stale.size > 0 ? " · есть устаревшие части" : "")
    + (saved.incomplete ? " · карта неполна" : "");
  const blocks = [header];
  let remaining = MAP_BRIEF_BYTES - size(header);
  const add = (block: string) => {
    const bytes = size(block);
    if (bytes > remaining) return false;
    blocks.push(block);
    remaining -= bytes;
    return true;
  };
  if (planner) {
    add("\n\n" + overview(saved.map.overview, remaining - 2));
    const { build, run, check, install } = saved.map.howTo;
    const common = [["Сборка", build], ["Запуск", run], ["Проверка", check], ["Установка", install], ["Внешние зависимости", saved.map.external.join(", ")]];
    for (const [label, value] of common) {
      if (!value) continue;
      add(`\n${label}: ${value}`);
    }
  }
  const included = new Set<string>();
  for (const part of compact ? saved.map.parts : selected) {
    if (add(section(part, saved.stale.has(part.key), compact)) && !compact) included.add(part.key);
  }
  if (included.size > 0 && links.length > 0) {
    const titles = new Map(saved.map.parts.map(part => [part.key, part.title]));
    let linkBytes = 1024;
    for (const { from, to, count, graphCommit } of links) {
      if ((!included.has(from) && !included.has(to)) || !titles.has(from) || !titles.has(to)) continue;
      const source = graphCommit === undefined ? "" : ` по коммиту ${graphCommit.slice(0, 7)}`;
      const line = `\nСвязь из кода${source}: ${titles.get(from)} → ${titles.get(to)} (${count})`;
      const bytes = size(line);
      if (bytes <= linkBytes && add(line)) linkBytes -= bytes;
    }
  }
  return blocks;
}

export const mapBrief = (saved: SavedProjectMap | undefined, input: MapBriefInput, links?: readonly BriefLink[]): string | undefined =>
  mapBriefBlocks(saved, input, links)?.join("");

const UNCHECKED = " · не проверено";
const unchecked = (text: string): string => text.replace(/^(Коммит: [a-f0-9]+)(?![a-f0-9]| · не проверено)/m, "$1" + UNCHECKED);

/** Пуск читает и закрепляет справку в одной транзакции с попыткой. */
export function pinMapBrief(tx: Tx, target: MapBriefTarget | undefined, now: number,
  source?: ReturnType<typeof mapBriefSource>, graph?: ProjectGraph): { readonly projectMap?: string; readonly projectMapBlocks?: readonly string[] } {
  if (target === undefined || !isMapBriefRole(target.role)) return {};
  const { hasMap, pinned } = source ?? mapBriefSource(tx, target.projectId, target.taskId, target.round);
  if (pinned?.text === null) return {};
  if (pinned !== undefined) {
    const sameBinding = pinned.checkedBinding !== undefined && pinned.checkedBinding === target.bindingId;
    const blocks = pinned.blocks;
    const chunks = blocks !== undefined && !sameBinding ? [unchecked(blocks[0]!), ...blocks.slice(1)] : blocks;
    const projectMap = chunks?.join("") ?? (sameBinding ? pinned.text : unchecked(pinned.text));
    return { projectMap, ...(chunks === undefined ? {} : { projectMapBlocks: chunks }) };
  }
  if (!hasMap) return {};
  const map = readProjectMap(tx, target.projectId);
  if (map === undefined) return {};
  const check = projectMapCheck(tx, target.runId);
  const checked = check?.status === "checked" && map.commit === check.commit && map.bindingId === check.bindingId
    && map.bindingId !== null && map.bindingId === target.bindingId && map.sourceKey !== null && map.sourceKey === check.sourceKey;
  const links = graph !== undefined && graph.bindingId === target.bindingId && graph.bindingId === map.bindingId &&
    graph.sourceKey !== null && graph.sourceKey === map.sourceKey ? graphLinks(map, graph) : undefined;
  const blocks = mapBriefBlocks(map, { ...target, checked }, links);
  if (blocks === undefined) return {};
  const text = blocks.join("");
  saveCardMapBrief(tx, target.taskId, { round: target.round, text, blocks,
    ...(checked && target.bindingId !== undefined ? { checkedBinding: target.bindingId } : {}) }, now);
  return { projectMap: text, projectMapBlocks: blocks };
}

/** Сборка цели может читать план и заявку. Без карты и снимка она не нужна. */
export function pinAvailableMapBrief(tx: Tx, projectId: string, card: {
  readonly kind: string; readonly task_id: string; readonly round: number;
} | undefined, now: number, target: () => MapBriefTarget | undefined, graph?: (focus: MapBriefTarget) => ProjectGraph | undefined): ReturnType<typeof pinMapBrief> {
  if (card?.kind !== "work") return {};
  const source = mapBriefSource(tx, projectId, card.task_id, card.round);
  if (!source.hasMap && source.pinned === undefined) return {};
  const focus = target();
  return focus?.projectId === projectId ? pinMapBrief(tx, focus, now, source, source.pinned === undefined && isMapBriefRole(focus.role) ? graph?.(focus) : undefined) : {};
}
