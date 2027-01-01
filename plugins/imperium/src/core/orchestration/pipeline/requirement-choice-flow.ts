import { selectedPatches, type RequirementChoice } from "../../domain/requirement-choice.ts";
import type { RequirementsParse, RequirementsRevision } from "../../domain/pipeline-requirements.ts";
import {
  choiceBasisCurrent, offerRequirementChoice, readRequirementChoice, requirementChoiceWords,
} from "../../storage/requirement-choice.ts";
import { readQuestion, type QuestionContext } from "../../storage/questions.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { parseProductChoices, satisfiesPatches } from "./product-choice.ts";

const invalid = (detail: string) => ({ ok: false, code: "product_choice_invalid", detail }) as const;
const UNAPPLIED = { ok: false, code: "product_choice_unapplied" } as const;
const INSTRUCTION = "Владелец выбрал вариант. Внеси эти поправки в требования, убери раздел «Существенный выбор» и сдай тот же файл.";

export function checkProductDraft(tx: Tx, ctx: QuestionContext, runId: string, revision: RequirementsRevision,
  source: string, parsed: RequirementsParse): { result: RequirementsParse; opened?: true } {
  if (!parsed.ok) return { result: parsed };
  const proposal = parseProductChoices(source);
  const old = readRequirementChoice(tx, runId);
  if (old?.selections && old.revision.taskId === revision.taskId) {
    return { result: selectedDraft(source, parsed, proposal.kind, old.groups, old.selections) };
  }
  if (proposal.kind === "none") return { result: old && !old.selections ? invalid("владельцу уже задан вопрос, верни раздел без изменений") : parsed };
  if (proposal.kind === "invalid") return { result: invalid(proposal.detail) };
  return offer(tx, ctx, runId, revision, proposal.groups, parsed);
}

function selectedDraft(source: string, parsed: RequirementsParse, kind: string, groups: RequirementChoice[], selections: string[]) {
  const patches = selectedPatches(groups, selections);
  return kind === "none" && patches && satisfiesPatches(source, patches) ? parsed : UNAPPLIED;
}

function offer(tx: Tx, ctx: QuestionContext, runId: string, { taskId, round, head }: RequirementsRevision,
  groups: RequirementChoice[], result: Extract<RequirementsParse, { ok: true }>) {
  const inputs = groups.map(({ reasonKind, affectedR }) => ({
    reasonKind, requirements: result.items.filter(({ id }) => affectedR.includes(id)),
  }));
  const baseline = inputs.flatMap(input => input.requirements).map(({ id, title, check, expected }) => ({ id, title, check, expected }));
  const offered = offerRequirementChoice(tx, ctx, runId, { taskId, round, head }, groups,
    { basisInput: inputs, baseline, assumptions: [...result.assumptions ?? []] });
  if (offered === "different") return { result: invalid("раздел отличается от вопроса, уже показанного владельцу") };
  return offered === "opened" ? { result, opened: true as const } : { result };
}

/** На том же SHA либо ждём ответа, либо адресно возвращаем выбранную поправку. */
export function choiceHold(reader: SqlReader, runId: string, revision: Pick<RequirementsRevision, "taskId" | "round" | "head"> | undefined) {
  const saved = readRequirementChoice(reader, runId);
  if (!revision || !saved) return undefined;
  const anchor = saved.revision;
  if (anchor.taskId !== revision.taskId || anchor.round !== revision.round || anchor.head !== revision.head) return undefined;
  if (!saved.selections && (readQuestion(reader, saved.id)?.status !== "open" || !choiceBasisCurrent(reader, runId, saved))) return { stale: true as const };
  const words = requirementChoiceWords(reader, runId);
  return words ? { comment: INSTRUCTION } : {};
}
