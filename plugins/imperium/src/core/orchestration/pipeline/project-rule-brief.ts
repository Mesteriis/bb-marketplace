import { LIVE_STEP } from "../../domain/live.ts";
import type { StageBrief } from "../../ports/stage-brief.ts";
import { readRuleSnapshot } from "../../storage/project-rules.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { planDataCleaner } from "./plan-review-brief.ts";
import { reviewReferenceFiles } from "./review-reference.ts";
import type { PipelineCard } from "./types.ts";

// Запас для заголовков, ограды и пояснения в поручении.
const INLINE = 3_300;

function quotedLength(text: string): number {
  const longest = Math.max(2, ...[...text.matchAll(/~+/gu)].map(match => match[0].length));
  return text.length + 2 * (longest + 1);
}

function projectRuleData(reader: SqlReader, card: PipelineCard): string {
  if (card.kind === "summary" || card.step === LIVE_STEP) return "";
  const clean = planDataCleaner(reader);
  return readRuleSnapshot(reader, card.campaign_id).map(({ text }, i) => `${i + 1}. ${clean(text)}`).join("\n");
}

function ruleFiles(card: PipelineCard, text: string) {
  return reviewReferenceFiles(card.campaign_id, text, "project-rules", 0);
}

/** Ветка готовит файл заранее. Размер всего поручения известен при пуске. */
export function projectRuleFiles(reader: SqlReader, card: PipelineCard) {
  return ruleFiles(card, projectRuleData(reader, card));
}

export function projectRulesInBrief(brief: StageBrief, reader: SqlReader, card: PipelineCard): StageBrief {
  const text = projectRuleData(reader, card);
  if (!text) return brief;
  const files = ruleFiles(card, text).map(file => file.path);
  return { ...brief, projectRuleFiles: files, ...(quotedLength(text) <= INLINE ? { projectRules: text } : {}) };
}

export function ruleExamplesFit(reader: SqlReader, card: PipelineCard, examples: string): boolean {
  const data = projectRuleData(reader, card);
  return quotedLength(data) + quotedLength(examples) <= INLINE;
}
