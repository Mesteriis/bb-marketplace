import { planReviewFlags } from "../../domain/pipeline-plan.ts";
import type { PlanReviewBrief } from "../../ports/stage-brief.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import { readPlanReview } from "../../storage/pipeline-requirement-plan.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { REVIEW_REFERENCE_INLINE, reviewReferenceFiles } from "./review-reference.ts";

const HEADER = "Требование | Уровень | Карточки | Команды и наблюдение";
const cell = (text: string): string => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replaceAll("|", "\\|");
type Plan = NonNullable<ReturnType<typeof readPlanReview>>;

export function planDataCleaner(owner: object): (text: string) => string {
  const clean = cleanerOf(owner);
  return clean === undefined ? text => text : text => clean.tryText(text) ?? "[redacted]";
}

function planRows({ items, cards }: Plan, clean: (text: string) => string): string[] {
  const commands = new Map(cards.map(card => [card.key, card.commands.map(command => cell(clean(command))).join(" · ")]));
  const first = new Map<string, string>();
  return items.map(({ id, level, check, expected }) => {
    const covering = cards.filter(card => card.covers.includes(id));
    const details = covering.map(({ key }) => {
      const shown = first.get(key);
      if (shown) return `${key}: см. ${shown}`;
      first.set(key, id);
      return `${key}: ${commands.get(key)}`;
    });
    const observation = cell(clean([check, expected].filter(Boolean).join(" → ")));
    return `${id} | ${level ?? "—"} | ${covering.map(card => card.key).join(", ")} | ${[...details, observation].filter(Boolean).join(" · ")}`;
  });
}

function inlineTable(rows: readonly string[]): string {
  const lines = [HEADER];
  let length = HEADER.length;
  for (const row of rows) {
    length += 1 + row.length;
    if (length > REVIEW_REFERENCE_INLINE) break;
    lines.push(row);
  }
  return lines.join("\n");
}

/** Таблица и справка строятся из одной закреплённой версии. Текст очищается до сокращения и разбиения. */
export function planReviewMaterial(reader: SqlReader, verifyTaskId: string, clean: (text: string) => string = text => text) {
  const plan = readPlanReview(reader, verifyTaskId);
  if (!plan) return undefined;
  const rows = planRows(plan, clean);
  const stem = `review-reference-plan-${sha256Hex(verifyTaskId + ":" + plan.head).slice(0, 16)}`;
  const files = reviewReferenceFiles(plan.runId, [HEADER, ...rows].join("\n"), stem);
  const { flags, omitted, overlaps } = planReviewFlags(plan.cards);
  const flagLines = flags.map(flag => {
    const pair = overlaps?.get(flag);
    return pair ? `${flag} — ${pair.map(path => cell(clean(path)).slice(0, 200)).join(" ↔ ")}` : flag;
  });
  const brief: PlanReviewBrief = { table: inlineTable(rows), flags, flagLines, omitted, reference: files.map(file => file.path) };
  return { runId: plan.runId, projectId: plan.projectId, brief, files };
}
