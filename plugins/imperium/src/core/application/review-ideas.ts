import type { Finding, Verdict } from "../domain/introduction-review.ts";
import type { IntroductionRecordInput } from "../domain/introduction.ts";
import { parseReviewMerge } from "../domain/introduction-review.ts";
import { isTestFile } from "../domain/test-files.ts";
import { confirmedFindings, type ConfirmedFinding } from "../storage/introduction-findings.ts";
import { readIntroductionReports } from "../storage/introduction-reports.ts";
import { knownReviewPrint, linkReviewIdea, reviewPrintTitle } from "../storage/review-ideas.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { pipelineFor, writeBacklog, type BacklogDeps } from "./chat-idea.ts";
import { MAX_TEXT, MAX_TITLE } from "./ops/pipeline-run.ts";

type PartFinding = Finding & { readonly part?: string; readonly print?: string; readonly related?: readonly string[] };
export { findingPrint } from "../storage/introduction-findings.ts";

const SEVERITY = { critical: 0, high: 1, medium: 2, low: 3 } as const;
const rank = (a: Finding, b: Finding): number =>
  Number(a.blocksWish === null) - Number(b.blocksWish === null) || SEVERITY[a.severity] - SEVERITY[b.severity];

function groupBacklog<T extends PartFinding>(findings: readonly T[]) {
  const ordered = [...findings].sort(rank);
  const separate = (item: PartFinding) => item.severity !== "low" || (item.related?.length ?? 0) > 0;
  const major = ordered.filter(separate);
  const groups = new Map<string, T[]>();
  for (const item of ordered.filter(item => !separate(item))) {
    const part = item.part ?? "whole";
    const group = groups.get(part) ?? [];
    group.push(item);
    groups.set(part, group);
  }
  return { separate: major.slice(0, 40), rest: major.slice(40),
    minor: [...groups].map(([part, items]) => ({ part, findings: items })) };
}

export function planBacklog<T extends PartFinding>(findings: readonly T[], verdicts: readonly Verdict[], dismissed: ReadonlySet<string>) {
  const responses = new Map(verdicts.map(one => [one.id, one.result]));
  return groupBacklog(findings.filter(item => responses.get(item.id) === "confirmed" && !dismissed.has(item.print ?? item.id)));
}

type RecordInput = IntroductionRecordInput & { readonly backlog: BacklogDeps };

const importance = { critical: "критичная", high: "высокая", medium: "средняя", low: "низкая" } as const;
const kinds = { bug: "ошибка", security: "безопасность", data: "данные", unfinished: "недоделано", debt: "долг" } as const;
const location = (item: Finding) => `${JSON.stringify(item.path)}:${item.line}`;
const wish = (item: Finding) => item.blocksWish === null ? "" : ` · Мешает пожеланию №${item.blocksWish}`;

function entry(finding: Finding, commit: string): string {
  return [
    finding.title, `Место: ${location(finding)} · ${commit}`,
    `Важность: ${importance[finding.severity]} · Вид: ${kinds[finding.kind]}${wish(finding)}`,
    `Проблема: ${finding.problem}`, `Последствие: ${finding.effect}`, `Доказательство: ${finding.evidence}`,
  ].join("\n");
}

type Place = ConfirmedFinding & {
  readonly also: readonly ConfirmedFinding[];
  readonly related: readonly string[];
};
type Note = { readonly item: Place; readonly text: string; readonly reference: string };

const size = (text: string): number => [...text].length;

function note(item: Place, commit: string): Note {
  const relation = item.related.length === 0 ? "" : `Связано с: ${item.related.join(", ")}`;
  const primary = [entry(item, commit), relation].filter(Boolean).join("\n");
  const also = item.also.map(finding => entry(finding, commit));
  const samePlace = item.also.every(finding => finding.print === item.print);
  const alsoHeading = samePlace ? "Также об этом месте" : "Также об этой проблеме";
  const other = also.length === 0 ? "" : alsoHeading + "\n" + also.join("\n\n");
  const combined = [primary, other].filter(Boolean).join("\n\n");
  const advice = [item, ...item.also].map(finding => `Совет к находке «${finding.title}» (${location(finding)})\n${finding.fix}`);
  // Даже если одну и ту же точку описали много раз, она остаётся одной идеей с полной справкой.
  if (size(combined) <= MAX_TEXT) return { item, text: combined, reference: advice.join("\n\n") };
  if (size(primary) <= MAX_TEXT) return { item, text: primary, reference: [other, ...advice].filter(Boolean).join("\n\n") };
  const short = `${item.title}\nПроверь место, описанное в справке.`;
  const linked = [short, relation].filter(Boolean).join("\n");
  const text = size(linked) <= MAX_TEXT ? linked : `${short}\nСвязано с: см. справку.`;
  return { item, text, reference: [combined, ...advice].join("\n\n") };
}

function batches(notes: readonly Note[]): Note[][] {
  const out: Note[][] = [];
  let batch: Note[] = [];
  let used = 0;
  for (const note of notes) {
    const length = size(note.text) + size(note.reference) + 4;
    if (batch.length > 0 && used + length > MAX_TEXT) {
      out.push(batch);
      batch = [];
      used = 0;
    }
    batch.push(note);
    used += length;
  }
  if (batch.length > 0) out.push(batch);
  return out;
}

function recordOf(title: string, notes: readonly Note[]) {
  return { title, text: notes.map(note => note.text).join("\n\n"), reference: notes.map(note => note.reference).join("\n\n"),
    items: notes.map(note => note.item) };
}

function grouped(title: string, items: readonly Place[], commit: string) {
  const groups = batches(items.map(item => note(item, commit)));
  return groups.map((group, i) => {
    const suffix = groups.length === 1 ? "" : ` (${i + 1} из ${groups.length})`;
    const short = [...title].slice(0, MAX_TITLE - suffix.length).join("");
    return recordOf(short + suffix, group);
  });
}

function backlogEntries(plan: ReturnType<typeof groupBacklog<Place>>, commit: string, partTitles: ReadonlyMap<string, string>) {
  return [
    ...plan.separate.map(item => recordOf(item.title, [note(item, commit)])),
    ...grouped("Ещё из ревью", plan.rest, commit),
    ...plan.minor.flatMap(({ part, findings }) => grouped(`Мелочи из ревью · ${partTitles.get(part) ?? part}`, findings, commit)),
  ].sort((a, b) => rank(a.items[0]!, b.items[0]!));
}

const isCode = (path: string): boolean =>
  !isTestFile(path) && !/(?:^|\/)(?:docs?|documentation)(?:\/|$)|\.(?:mdx?|markdown|rst|adoc|txt|org)$|(?:^|\/)(?:readme|changelog|license)(?:\.|$)/i.test(path);

function primaryFirst(a: ConfirmedFinding, b: ConfirmedFinding): number {
  return SEVERITY[a.severity] - SEVERITY[b.severity] || Number(isCode(b.path)) - Number(isCode(a.path)) || rank(a, b);
}

function groupedFindings(all: readonly ConfirmedFinding[], groups: readonly (readonly string[])[]): ConfirmedFinding[][] {
  const roots = new Map<string, string>();
  const root = (id: string) => {
    let next = roots.get(id);
    while (next !== undefined) {
      const parent = roots.get(next);
      if (parent !== undefined) roots.set(id, parent);
      id = next;
      next = parent;
    }
    return id;
  };
  const join = (first: string, next: string) => {
    const from = root(next), to = root(first);
    if (from !== to) roots.set(from, to);
  };
  for (const group of groups) for (const id of group.slice(1)) join(group[0]!, id);
  const byPrint = new Map<string, string>();
  for (const { number, print } of all) {
    const first = byPrint.get(print);
    if (first === undefined) byPrint.set(print, number);
    else join(first, number);
  }
  const collected = new Map<string, ConfirmedFinding[]>();
  for (const item of all) {
    const key = root(item.number);
    const group = collected.get(key) ?? [];
    group.push(item);
    collected.set(key, group);
  }
  return [...collected.values()];
}

function freshPlaces(tx: Tx, input: RecordInput, all: readonly ConfirmedFinding[]): Place[] {
  const { runId, projectId, planRound } = input;
  const saved = readIntroductionReports(tx, runId, "ex-merge", planRound)[0]?.report;
  const merge = parseReviewMerge(saved, all.map(item => item.number));
  return groupedFindings(all, merge.ok ? merge.report.groups : []).flatMap(group => {
    const known = new Set(group.map(item => item.print).filter(print => knownReviewPrint(tx, projectId, print)));
    const remaining = group.filter(item => !known.has(item.print));
    if (remaining.length === 0) return [];
    const related = new Set<string>();
    for (const print of known) {
      const title = reviewPrintTitle(tx, projectId, print);
      if (title !== undefined) related.add(title);
    }
    const [main, ...also] = remaining.sort(primaryFirst);
    const firstWish = remaining.reduce((min, item) => Math.min(min, item.blocksWish ?? Infinity), Infinity);
    return [{ ...main!, blocksWish: firstWish === Infinity ? null : firstWish, also, related: [...related] }];
  });
}

/** Вызывается внутри закрытия знакомства, с теми же переходами черновика, что у обычной идеи. */
export function recordReview(tx: Tx, input: RecordInput): { created: number; repeated: number } {
  if (!input.options.review) return { created: 0, repeated: 0 };
  const { runId, projectId, options, now, by, backlog } = input;
  const all = confirmedFindings(tx, runId, projectId, input.planRound);
  if (all.length === 0) return { created: 0, repeated: 0 };
  const fresh = freshPlaces(tx, input, all);
  const layout = readIntroductionReports(tx, runId, "ex-split", input.planRound)[0]?.report as { cards: { key: string; title: string }[] } | undefined;
  const titles = new Map(layout?.cards.map(({ key, title }) => [key, title]));
  titles.set("whole", "Проект целиком");
  const entries = backlogEntries(groupBacklog(fresh), options.commit, titles);
  if (entries.length === 0) return { created: 0, repeated: all.length };
  // Если все рабочие конвейеры убраны, итог остаётся доступен в отчётах до появления конвейера для бэклога.
  const pipeline = pipelineFor(tx);
  if (pipeline === undefined) throw new Error("review_backlog_pipeline_unavailable");
  for (const { title, text, reference, items } of entries) {
    const ideaId = writeBacklog(tx, backlog, { projectId, pipeline, title: [...title].slice(0, MAX_TITLE).join(""), text, now,
      actor: { kind: "agent", id: "pipeline" } });
    linkReviewIdea(tx, { ideaId, projectId, now, by, reference, prints: [...new Set(items.flatMap(item => [item.print, ...item.also.map(other => other.print)]))], origin: { runId, cardId: items[0]!.cardId } });
  }
  return { created: entries.length, repeated: all.length - fresh.length };
}
