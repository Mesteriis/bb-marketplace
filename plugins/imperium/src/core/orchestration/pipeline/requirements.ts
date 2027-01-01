import { isResearch } from "../../domain/pipeline-research.ts";
import { evidenceLevel, type EvidenceLevel } from "../../domain/live.ts";
import type { RequirementsFault, RequirementsParse } from "../../domain/pipeline-requirements.ts";
import type { PipelineDefinition, Stage, WorkStage } from "./types.ts";

const SECTION = /^##\s+Требования(?:\s+#+)?$/;
const H2 = /^##\s/;
const ITEM = /^###\s+(R[1-9][0-9]*)(?:\s+(.*))?$/;
const FIELD = /^(Проверка|Ожидается)(?:\s*[—–:-]\s*|$)(.*)$/;
const LEVEL = /^Доказательство(?:\s*[—–:-]\s*|$)(.*)$/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;

/** Код в Markdown остаётся текстом, заголовок внутри блока не начинает пункт. */
export function* markdown(source: string) {
  let fence: string | undefined;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    const indented = /^(?: {4}| {0,3}\t)/.test(raw);
    const marker = indented ? null : FENCE.exec(line);
    if (fence !== undefined) {
      yield { line, heading: false };
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = undefined;
    } else {
      if (marker) fence = marker[1];
      yield { line, heading: !indented && marker === null };
    }
  }
}

type Draft = { id: string; title: string; check: string | null; expected: string | null; notes: string[]; level?: EvidenceLevel };

function addLine(item: Draft | undefined, line: string, fieldAllowed: boolean): RequirementsFault | undefined {
  if (!item || !line) return;
  const level = fieldAllowed ? LEVEL.exec(line) : null;
  if (level) {
    const read = evidenceLevel.safeParse(level[1]!.trim());
    if (!read.success || item.level !== undefined) return { ok: false, code: "invalid_level", ids: [item.id],
      detail: `Допустимые уровни: ${evidenceLevel.options.join(", ")}.` };
    item.level = read.data;
    return;
  }
  const field = fieldAllowed ? FIELD.exec(line) : null;
  const value = field?.[2]?.trim();
  if (value && field?.[1] === "Проверка" && item.check === null) item.check = value;
  else if (value && field?.[1] === "Ожидается" && item.expected === null) item.expected = value;
  else item.notes.push(line);
}

export function parseRequirements(source: string): RequirementsParse {
  let opened = false;
  const items = new Map<string, Draft>();
  let item: Draft | undefined;
  for (const { line, heading } of markdown(source)) {
    if (!opened) { opened = heading && SECTION.test(line); continue; }
    if (heading && H2.test(line)) break;
    const match = heading ? ITEM.exec(line) : null;
    if (!match) {
      const fault = addLine(item, line, heading);
      if (fault) return fault;
      continue;
    }
    const [, id, rawTitle = ""] = match;
    const title = rawTitle.replace(/(?:^|\s)#+$/, "").trim();
    if (items.has(id!)) return { ok: false, code: "duplicate_requirement", ids: [id!] };
    if (!title) return { ok: false, code: "untitled_requirement", ids: [id!] };
    item = { id: id!, title, check: null, expected: null, notes: [] };
    items.set(item.id, item);
  }
  return parsedItems(opened, [...items.values()], source);
}

function assumptionsOf(source: string): string[] {
  const lines: string[] = [];
  let reading = false;
  for (const { line, heading } of markdown(source)) {
    if (heading && H2.test(line)) {
      if (reading) break;
      reading = /^##\s+Что решил сам(?:\s+#+)?$/.test(line);
    } else if (reading && line) lines.push(line);
  }
  return lines;
}

function parsedItems(opened: boolean, items: Draft[], source: string): RequirementsParse {
  if (!opened) return { ok: false, code: "missing_requirements" };
  if (!items.length) return { ok: false, code: "empty_requirements" };
  const assumptions = assumptionsOf(source);
  return { ok: true, ...(assumptions.length ? { assumptions } : {}), items: items.map((item) => ({
    ...item, missing: [...(item.check === null ? ["check" as const] : []), ...(item.expected === null ? ["expected" as const] : [])],
  })) };
}

const analystStage = (stage: Stage): stage is WorkStage => stage.kind === "agent" && stage.roles[0]?.role === "imperium-analyst"
  && /(?:^|\/)requirements\.md$/.test(stage.produces ?? "");

/** Роль и файл берутся из закреплённой версии, между аналитиком и планом возможен архитектор. */
export function requirementsRoute(version: PipelineDefinition) {
  if (isResearch(version)) return undefined;
  const stages = version.stages;
  const analystAt = stages.findIndex(analystStage);
  if (analystAt < 0) return undefined;
  const planAt = stages.findIndex((stage, at) => at > analystAt && stage.kind === "plan" && stages[at + 1]?.kind === "fanout");
  if (planAt < 0) return undefined;
  const analyst = stages.slice(analystAt, planAt).reverse().find(analystStage)!;
  return { analyst, plan: stages[planAt]!, fanout: stages[planAt + 1]! };
}
