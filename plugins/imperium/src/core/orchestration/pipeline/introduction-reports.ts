import { maskSecrets, safeReportPath } from "../../context/sensitive/mask.ts";
import { secretPath } from "../../context/sensitive/scan.ts";
import { PART_LINES, type Inventory } from "../../domain/introduction.ts";
import { parseRecheck, parseReview, parseReviewMerge, type Finding, type ReportParse } from "../../domain/introduction-review.ts";
import { mapReportValue, readReportValue } from "../../domain/introduction-map.ts";
import type { PlanCard } from "../../domain/pipeline-plan.ts";
import type { ExcludedFile, Part } from "../../domain/introduction.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { readIntroductionReports, type ReviewLocation } from "../../storage/introduction-reports.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { StageFile } from "./plans.ts";

export interface ReportContext {
  readonly parts: readonly (Part | PlanCard)[];
  readonly partKey: string | null;
  readonly excluded: readonly ExcludedFile[];
  readonly prior: unknown;
  readonly wishCount: number;
}

const layoutParts = (parts: ReportContext["parts"]): Part[] =>
  parts.map(({ key, title, paths }) => ({ key, title, paths: paths ?? [] }));

type Checked = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly field: string; readonly hint: string };

/** Проверяется и сохраняемый вид: негодный после скрытия значений отчёт сорвал бы закрытие заявки. */
function mapped(value: unknown, check: (value: unknown) => Checked): ReportParse<unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { ok: false, field: "$", hint: "нужен один JSON-объект" };
  const sent = check(value);
  const kept = sent.ok ? check(maskIntroductionReport(sent.value).report) : sent;
  if (!sent.ok) return sent;
  return kept.ok ? { ok: true, report: sent.value } : kept;
}

function readParser(value: unknown, { parts, partKey }: ReportContext): ReportParse<unknown> {
  const all = layoutParts(parts);
  const own = all.find(({ key }) => key === partKey);
  return own === undefined ? { ok: false, field: "$" } : mapped(value, one => readReportValue(one, own, all));
}

function checkedVerdicts(value: unknown, { prior }: ReportContext): ReportParse<unknown> {
  const parsed = parseRecheck(value);
  if (!parsed.ok) return parsed;
  const subjects = reviewFindings(prior);
  const supplied = parsed.report.verdicts;
  const byId = new Map(supplied.map(verdict => [verdict.id, verdict]));
  return { ok: true, report: { verdicts: subjects.map(({ id }) => byId.get(id) ?? { id, result: "unknown", reason: "Ответ отсутствует." }) } };
}

function checkedGroups(value: unknown, { prior }: ReportContext): ReportParse<unknown> {
  const packet = Array.isArray(prior) ? prior as readonly string[] : [];
  const numbers = new Map(packet.map((number, index) => [`n${index + 1}`, number]));
  const parsed = parseReviewMerge(value, [...numbers.keys()]);
  return parsed.ok ? { ok: true, report: { groups: parsed.report.groups.map(group => group.map(id => numbers.get(id)!)) } } : parsed;
}

const parsers: Readonly<Record<string, (value: unknown, context: ReportContext) => ReportParse<unknown>>> = {
  "ex-read": readParser,
  "ex-map": (value, { parts, excluded }) => mapped(value, one => mapReportValue(one, layoutParts(parts), excluded)),
  "ex-review": (value, { wishCount }) => {
    const parsed = parseReview(value);
    if (!parsed.ok) return parsed;
    const secret = parsed.report.findings.findIndex(item => maskSecrets(item.id).masked !== 0);
    if (secret !== -1) return { ok: false, field: `findings.${secret}.id` };
    // Номер несуществующего пожелания ничего не значит, а сама находка может быть верной.
    const wish = (number: number | null) => number !== null && number >= 1 && number <= wishCount ? number : null;
    return { ok: true, report: { findings: parsed.report.findings.map(item => ({ ...item, blocksWish: wish(item.blocksWish) })) } };
  },
  "ex-recheck": checkedVerdicts,
  "ex-merge": checkedGroups,
};

export function parseIntroductionReport(stage: string, file: StageFile, context: ReportContext): ReportParse<unknown> {
  if (file.kind !== "text") return { ok: false, field: "$" };
  let value: unknown;
  try { value = JSON.parse(file.text); } catch { return { ok: false, field: "$", hint: "файл не разбирается как JSON" }; }
  // Скрываем до разбора: укороченный на границе поля секрет маска уже не узнаёт. Пути сверяются как есть и скрываются при сохранении.
  const { report, masked } = maskIntroductionReport(value, false);
  const parsed = parsers[stage]?.(report, context) ?? { ok: false, field: "$" };
  return parsed.ok && masked > 0 ? { ...parsed, masked } : parsed;
}

export const reviewFindings = (report: unknown): readonly Finding[] =>
  typeof report === "object" && report !== null && "findings" in report && Array.isArray(report.findings) ? report.findings : [];

export function reviewSubjects(reader: SqlReader, runId: string, round: number, partKey: string | null) {
  const prior = readIntroductionReports(reader, runId, "ex-review", round).find(row => row.partKey === partKey);
  return reviewFindings(prior?.report).map(({ id, title, path, line }) => ({ id, title, path: safeReportPath(path), line }));
}

interface SourceLines {
  readonly pathHash: string;
  readonly lines: readonly string[];
  readonly before: readonly (string | null)[];
  readonly after: readonly (string | null)[];
}

function sourceLines(path: string, text: string): SourceLines {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n").map(line => line.trim());
  const before = Array<string | null>(lines.length);
  const after = Array<string | null>(lines.length);
  let nearest: string | null = null;
  for (const [index, line] of lines.entries()) {
    before[index] = nearest;
    if (line !== "") nearest = line;
  }
  nearest = null;
  for (let index = lines.length - 1; index >= 0; index--) {
    after[index] = nearest;
    if (lines[index] !== "") nearest = lines[index]!;
  }
  return { pathHash: sha256Hex(path), lines, before, after };
}

/** Отпечатку нужны только выбранная строка и её ближайшие непустые соседи. */
export async function reviewLocations(
  report: unknown, { parts, partKey }: ReportContext, inventory: Inventory, blob: (path: string) => Promise<StageFile | undefined>,
): Promise<{ report: unknown; anchors: Record<string, ReviewLocation> } | undefined> {
  const allowed = new Set(parts.filter(part => partKey === "whole" || part.key === partKey).flatMap(part => part.paths ?? []));
  const locations = new Map(inventory.files.filter(file => file.kind === "text" && file.lines <= PART_LINES && allowed.has(file.path))
    .map(file => [file.path, file.lines]));
  const valid: Finding[] = [];
  const sources = new Map<string, SourceLines | null>();
  const anchors = new Map<string, ReviewLocation>();
  const findings = reviewFindings(report);
  for (const finding of findings) {
    const { path, line } = finding;
    if (line < 1 || line > (locations.get(path) ?? 0) || secretPath(path)) continue;
    if (!sources.has(path)) {
      const file = await blob(path);
      if (file === undefined) return undefined;
      sources.set(path, file.kind === "text" ? sourceLines(path, file.text) : null);
    }
    const source = sources.get(path);
    if (!source || line > source.lines.length) continue;
    const at = line - 1;
    anchors.set(finding.id, { pathHash: source.pathHash, anchor: sha256Hex(canonicalJson([source.before[at], source.lines[at], source.after[at]])) });
    valid.push(finding);
  }
  return { report: { findings: valid, invalidLocations: findings.length - valid.length }, anchors: Object.fromEntries(anchors) };
}

export function maskIntroductionReport(report: unknown, maskPaths = true): { report: unknown; masked: number } {
  const masked = maskSecrets(JSON.stringify(report), maskPaths);
  return { report: JSON.parse(masked.text), masked: masked.masked };
}
