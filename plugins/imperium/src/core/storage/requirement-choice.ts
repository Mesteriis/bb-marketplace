import { z } from "zod";
import { RequirementChoice, selectedPatches } from "../domain/requirement-choice.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { putMeta } from "./meta.ts";
import { REQUIREMENT_CHOICE_TEXT, requirementChoiceKey } from "./product-question-read.ts";
import { readJson } from "./pipeline-requirement-plan.ts";
import { answerQuestion, openQuestion, readQuestion, supersedeOpenQuestion, type QuestionContext } from "./questions.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const Anchor = z.object({ taskId: z.string(), round: z.int().positive(), head: z.string() });
type Anchor = z.output<typeof Anchor>;
const Saved = z.object({
  basis: z.string(), revision: Anchor, id: z.string(), groups: z.array(RequirementChoice),
  baseline: z.array(z.object({ id: z.string(), title: z.string(), check: z.string().nullable(), expected: z.string().nullable() })).optional(),
  assumptions: z.array(z.string()).optional(),
  basisInput: z.array(z.unknown()).optional(),
  selections: z.array(z.string()).optional(),
});
type Saved = z.output<typeof Saved>;

export function readRequirementChoice(reader: SqlReader, runId: string): Saved | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [requirementChoiceKey(runId)]);
  return Saved.safeParse(readJson(row?.value)).data;
}

function remember(tx: Tx, ctx: QuestionContext, runId: string, choice: Saved): void {
  putMeta(tx, requirementChoiceKey(runId), JSON.stringify(choice), { now: ctx.now, createdBy: ctx.actor.id });
}

export function requirementChoiceCurrent(reader: SqlReader, runId: string, anchor: Anchor): boolean {
  const { taskId, round, head } = anchor;
  return reader.get(`SELECT 1 FROM pipeline_card c JOIN task t ON c.task_id=t.id
    JOIN pipeline_run r ON c.campaign_id=r.campaign_id JOIN campaign k ON k.id=r.campaign_id
    WHERE c.campaign_id=? AND c.task_id=? AND c.round=? AND c.head_commit=? AND t.phase='review'
      AND r.state IN ('running','paused','waiting_owner') AND k.state IN ('active','paused')`, [runId, taskId, round, head]) !== undefined;
}

export function requirementChoiceBasis(reader: SqlReader, runId: string, input: unknown): string {
  const campaign = reader.get("SELECT contract_rev_id, goal FROM campaign WHERE id = ?", [runId]);
  return sha256Hex(canonicalJson([runId, campaign ?? null, input]));
}

export const choiceBasisCurrent = (reader: SqlReader, runId: string, saved: Saved) =>
  saved.basisInput !== undefined && saved.basis === requirementChoiceBasis(reader, runId, saved.basisInput);

/** Одна форма на заявку. Правка головы требует чтения формы заново, но не нового уведомления. */
export function offerRequirementChoice(tx: Tx, ctx: QuestionContext, runId: string, revision: Anchor,
  groups: RequirementChoice[], notes: Pick<Saved, "baseline" | "assumptions"> & { basisInput: unknown[] }): "opened" | "waiting" | "different" {
  if (!requirementChoiceCurrent(tx, runId, revision)) return "different";
  const safe = cleanerOf(tx)?.text(groups) ?? groups;
  const previous = readRequirementChoice(tx, runId);
  const presentation = cleanerOf(tx)?.text(notes) ?? notes;
  const basis = requirementChoiceBasis(tx, runId, presentation.basisInput);
  if (previous !== undefined) return renewOffer(tx, ctx, runId, previous, revision, basis, safe, presentation);
  const opened = openQuestion(tx, ctx, {
    campaign_id: runId, dedupe_key: basis, text: REQUIREMENT_CHOICE_TEXT, kind: "routine", productChoice: "requirements",
    options: [{ id: "confirm", label: "Подтвердить выбор", consequence: "Аналитик закрепит выбранные требования" }],
    blocks: [revision.taskId],
  });
  if (!opened.ok) return "different";
  remember(tx, ctx, runId, { basis, revision, groups: safe, id: opened.question.id, ...presentation });
  return "opened";
}

function renewOffer(tx: Tx, ctx: QuestionContext, runId: string, previous: Saved, revision: Anchor, basis: string,
  groups: RequirementChoice[], notes: Pick<Saved, "baseline" | "assumptions" | "basisInput">): "opened" | "waiting" | "different" {
  if (previous.selections || previous.basis !== basis || canonicalJson(previous.groups) !== canonicalJson(groups)) return "different";
  if (canonicalJson(previous.revision) === canonicalJson(revision)) return "waiting";
  remember(tx, ctx, runId, { ...previous, revision, ...notes });
  return "opened";
}

export function openRequirementChoiceView(reader: SqlReader, runId: string, requireCurrentBasis = true) {
  const saved = readRequirementChoice(reader, runId);
  if (!saved || saved.selections || !requirementChoiceCurrent(reader, runId, saved.revision)) return null;
  const question = readQuestion(reader, saved.id);
  if (question?.status !== "open") return null;
  if (requireCurrentBasis && !choiceBasisCurrent(reader, runId, saved)) return null;
  return { id: question.id, rev: question.rev, head: saved.revision.head, groups: saved.groups,
    since: question.created_at, taskId: saved.revision.taskId, baseline: saved.baseline ?? [], assumptions: saved.assumptions ?? [] };
}

interface Submitted {
  readonly id: string;
  readonly head: string;
  readonly rev: number;
  readonly selections: string[];
}

function submittedChoice(tx: Tx, runId: string, input: Submitted): Saved | undefined {
  const saved = readRequirementChoice(tx, runId);
  if (!saved || saved.selections || saved.id !== input.id || saved.revision.head !== input.head) return undefined;
  return requirementChoiceCurrent(tx, runId, saved.revision) ? saved : undefined;
}

export function answerRequirementChoice(tx: Tx, ctx: QuestionContext, runId: string, input: Submitted) {
  const saved = submittedChoice(tx, runId, input);
  if (!saved) return { ok: false, code: "scope_mismatch" } as const;
  if (!choiceBasisCurrent(tx, runId, saved)) return { ok: false, code: "result_shown_changed" } as const;
  if (!selectedPatches(saved.groups, input.selections)) return { ok: false, code: "invalid_payload" } as const;
  const result = answerQuestion(tx, ctx, {
    campaign_id: runId, question_id: input.id, option_id: "confirm", expected_rev: input.rev,
  }, input.selections);
  if (result.ok && result.outcome === "answered") remember(tx, ctx, runId, { ...saved, selections: input.selections });
  return result;
}

export function retireRequirementChoice(tx: Tx, ctx: QuestionContext, runId: string, reason: string): void {
  const saved = readRequirementChoice(tx, runId);
  if (!saved || saved.selections) return;
  supersedeOpenQuestion(tx, ctx, runId, saved.id, reason);
  tx.run("DELETE FROM meta WHERE key=?", [requirementChoiceKey(runId)]);
}

export function requirementChoiceWords(reader: SqlReader, runId: string, taskId?: string): string | undefined {
  const saved = readRequirementChoice(reader, runId);
  if (!saved?.selections || (taskId !== undefined && saved.revision.taskId !== taskId)) return undefined;
  const patches = selectedPatches(saved.groups, saved.selections);
  if (!patches) return undefined;
  return patches.map((patch) => "title" in patch
    ? `### ${patch.id} ${patch.title}\nПроверка — ${patch.check}\nОжидается — ${patch.expected}${patch.level ? `\nДоказательство — ${patch.level}` : ""}`
    : `Убери пункт ${patch.id}.`).join("\n\n");
}
