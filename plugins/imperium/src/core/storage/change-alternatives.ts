import { retireRequirementChoice } from "./requirement-choice.ts";
import { questionIdOf } from "./question-dedupe.ts";
import { ChangeAlternativesResult, ChangeAlternativesView } from "../domain/pipeline-change-proposal.ts";
import { changePreview, changeWorkFingerprint } from "./applied-pipeline-change.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { putMeta } from "./meta.ts";
import { CHANGE_CHOICE_TEXT } from "./product-question-read.ts";
import { openQuestion, readQuestion, supersedeOpenQuestion, type QuestionContext } from "./questions.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const choiceKey = (id: string) => sha256Hex(canonicalJson(["change", id]));
const questionKey = (id: string) => `pipeline:change-question:${id}`;

export function changeQuestionId(reader: SqlReader, runId: string, id: string): string {
  return reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [questionKey(id)])?.value ?? questionIdOf(runId, choiceKey(id));
}

export function retireChangeQuestion(tx: Tx, ctx: QuestionContext, runId: string, id: string, reason: string): void {
  supersedeOpenQuestion(tx, ctx, runId, changeQuestionId(tx, runId, id), reason);
}

export function retireDamagedChoices(tx: Tx, runId: string, context: QuestionContext): void {
  for (const { id } of tx.all<{ id: string }>("SELECT id FROM change_request WHERE campaign_id = ?", [runId])) {
    retireChangeQuestion(tx, context, runId, id, "change_damaged");
  }
  retireRequirementChoice(tx, context, runId, "change_damaged");
}

function offerKey(tx: Tx, runId: string, id: string) {
  const prior = readQuestion(tx, changeQuestionId(tx, runId, id));
  if (!prior) return choiceKey(id);
  const stored = tx.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [`${questionKey(id)}:dedupe`])?.value;
  return prior.status === "superseded" ? sha256Hex(canonicalJson(["change", id, prior.id])) : stored ?? choiceKey(id);
}

export function changeAlternativesFingerprint(reader: SqlReader, runId: string, value: unknown): string | undefined {
  const variants = ChangeAlternativesResult.safeParse(value);
  const review = variants.data ?? ChangeAlternativesView.safeParse(value).data;
  if (!review) return undefined;
  const previews = review.alternatives.map(({ preview }) => changePreview(preview));
  if (previews.some((preview) => !preview)) return undefined;
  return sha256Hex(canonicalJson(previews.map((preview) => changeWorkFingerprint(reader, runId, preview!))));
}

export function rememberChangeAlternatives(tx: Tx, ctx: QuestionContext, runId: string, id: string, value: unknown) {
  const raw = ChangeAlternativesResult.safeParse(value).data;
  const fingerprint = raw && changeAlternativesFingerprint(tx, runId, raw);
  if (!raw || !fingerprint) return undefined;
  const dedupe = offerKey(tx, runId, id);
  const opened = openQuestion(tx, ctx, {
    campaign_id: runId, dedupe_key: dedupe, text: CHANGE_CHOICE_TEXT,
    kind: "routine", blocks: [], productChoice: "change",
    options: [
      { id: "apply", label: "Применить выбранное", consequence: "Изменятся требования и затронутые работы" },
      { id: "reject", label: "Оставить как было", consequence: "Требования и работы сохранятся" },
    ],
  });
  if (!opened.ok || opened.question.status !== "open") return undefined;
  if (opened.created) {
    const by = { now: ctx.now, createdBy: ctx.actor.id };
    putMeta(tx, questionKey(id), opened.question.id, by);
    putMeta(tx, `${questionKey(id)}:dedupe`, dedupe, by);
  }
  const marks = raw.alternatives.map(({ id: alternativeId, preview, label, consequence }) =>
    [alternativeId, changePreview(preview)!.previewHash, label, consequence]);
  const previewHash = sha256Hex(canonicalJson([id, marks, raw.why, raw.recommendation, fingerprint]));
  return { ...raw, previewHash, fingerprint, questionId: opened.question.id };
}

export function resolveChangeAlternative(value: unknown, alternativeId: string | undefined, apply: boolean) {
  const form = ChangeAlternativesView.safeParse(value).data;
  if (!form) return undefined;
  const selected = apply ? alternativeId : form.recommendation;
  const raw = form.alternatives.find(({ id }) => id === selected)?.preview;
  const preview = changePreview(raw);
  if (!preview) return undefined;
  return { form, preview, raw, selected };
}
