// Критерии приёмки (A28, R16) и единый предикат `evidence_complete` (data-schema.md §0b.3).
// Критерии — данные с версией; меняет их не автор задачи, а удаление без решения Decision запрещено.
import { z } from "zod";
import { type ActorRef, knownActor, sameActor } from "./applicability.ts";
import { dataObject, dense, type EvidenceRecord, qfail, qok, type QResult } from "./evidence.ts";
import { decideProof, type ProofVerdict } from "./proof.ts";
import type { ObligationKind } from "./simulated-flag.ts";

export interface Criterion {
  readonly id: string;
  readonly task_id: string;
  readonly text: string;
  readonly version: number;
  readonly mandatory: boolean;
  readonly changed_by: string | null;
  /** Вид обязательства (М/К/С/Р); имитация критерий не закрывает ни для какого вида. */
  readonly obligation_kind?: ObligationKind;
}

export interface NewCriterion {
  readonly id: string;
  readonly task_id: string;
  readonly text: string;
  readonly mandatory: boolean;
  readonly obligation_kind?: ObligationKind;
}

export type CriterionChange =
  | { readonly op: "add"; readonly criterion: NewCriterion }
  | { readonly op: "edit"; readonly id: string; readonly text?: string; readonly mandatory?: boolean }
  | { readonly op: "remove"; readonly id: string };

/** Проверенное командным слоем решение (Decision) о конкретном критерии; ядро сверяет предмет и действие. */
export interface CriterionDecision {
  readonly id: string;
  readonly criterion_id: string;
  /** Редакция критерия, о которой принято решение: решение о прежней редакции новую не затрагивает. */
  readonly criterion_version: number;
  readonly action: "remove" | "weaken";
}

export interface ChangeContext {
  readonly actor: ActorRef;
  readonly taskAuthor: ActorRef;
  /** Команда подтверждена доказательством владельца; значение даёт командный слой из проверенных фактов команды (D733). */
  readonly ownerProofVerified?: boolean;
  /** Задачу только заводят, и это её начальные критерии (К6, T1575): автор их задаёт, а не меняет. */
  readonly atBirth?: boolean;
  /** Решение, на которое опирается удаление или ослабление критерия; подлинность и личность проверяет слой команд. */
  readonly decision?: CriterionDecision;
  /** История удалённых критериев задачи: повторное создание с прежним ID продолжает номер версии, а не начинает с 1. */
  readonly retired: readonly { readonly id: string; readonly version: number; readonly task_id?: string }[];
}

export interface CriteriaChangeResult {
  readonly criteria: readonly Criterion[];
  /** Для удаления: что удалено и по какому решению (событие журнала; история не теряется). */
  readonly removed?: { readonly criterion: Criterion; readonly decision_id: string };
}

const blank = (s: string | undefined): boolean => typeof s !== "string" || s.trim() === "";

/** Решение годится, если названо, относится к этому критерию и к этому действию. */
const decisionFor = (ctx: ChangeContext, criterionId: string, version: number, action: CriterionDecision["action"]): CriterionDecision | undefined => {
  const d = ctx.decision;
  return d != null && typeof d === "object" && !blank(d.id) && d.criterion_id === criterionId && d.criterion_version === version && d.action === action ? d : undefined;
};

const separationDenial = (ctx: ChangeContext) => {
  if (!knownActor(ctx.actor) || !knownActor(ctx.taskAuthor)) {
    return qfail("snapshot_unavailable", "Не удалось установить автора задачи или субъекта: изменение критериев отклонено.");
  }
  // Критерии, с которыми задачу заводят, — не изменение: менять их потом автору по-прежнему нельзя.
  return ctx.atBirth !== true && ctx.ownerProofVerified !== true && sameActor(ctx.actor, ctx.taskAuthor)
    ? qfail("separation_violation", "Критерии приёмки не меняет автор задачи.")
    : undefined;
};

const name = z.string().refine(value => value.trim() !== "");
const revision = z.object({ id: name, version: z.number().int().positive() });
const fields = z.object({
  id: name, task_id: name, text: name, mandatory: z.boolean(),
  obligation_kind: z.enum(["М", "К", "С", "Р"]).optional(),
});
const active = fields.extend({ version: revision.shape.version, changed_by: name.nullable() });
const changeSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), criterion: fields }),
  z.object({ op: z.literal("edit"), id: name, text: name.optional(), mandatory: z.boolean().optional() }),
  z.object({ op: z.literal("remove"), id: name }),
]);

const unavailable = () => qfail("snapshot_unavailable", "Не удалось установить версии критериев задачи.");

function increasing(retired: ChangeContext["retired"]): boolean {
  const latest = new Map<string, number>();
  for (const r of retired) {
    if (r.version <= (latest.get(r.id) ?? 0)) return false;
    latest.set(r.id, r.version);
  }
  return true;
}

function snapshotValid(list: readonly Criterion[], retired: ChangeContext["retired"], change: CriterionChange): boolean {
  if (!z.array(revision).safeParse(retired).success || !z.array(active).safeParse(list).success) return false;
  if (!increasing(retired)) return false;
  const task = change?.op === "add" ? change.criterion?.task_id : list[0]?.task_id;
  if (retired.some(r => r.task_id !== undefined && r.task_id !== task)) return false;
  const ids = new Set(list.map(c => c.id));
  return ids.size === list.length && list.every(c => c.task_id === list[0]?.task_id && c.version > lastRemoved(retired, c.id));
}

const lastRemoved = (retired: ChangeContext["retired"], id: string): number =>
  retired.reduce((max, r) => r.id === id ? Math.max(max, r.version) : max, 0);

function addCriterion(list: readonly Criterion[], c: NewCriterion, ctx: ChangeContext): QResult<CriteriaChangeResult> {
  if (blank(c.id) || blank(c.text) || list.some((x) => x.id === c.id)) {
    return qfail("invalid_criterion", "Критерий должен иметь уникальный идентификатор и непустой текст.");
  }
  if (list.length && list[0]?.task_id !== c.task_id) return unavailable();
  const version = lastRemoved(ctx.retired, c.id) + 1;
  if (!Number.isSafeInteger(version)) return unavailable();
  const created: Criterion = { ...fields.parse(c), version, changed_by: ctx.actor.id };
  return qok({ criteria: [...list, created] });
}

const weakens = (old: Criterion, change: { mandatory?: boolean }): boolean => old.mandatory && change.mandatory === false;

function editCriterion(list: readonly Criterion[], change: Extract<CriterionChange, { op: "edit" }>, ctx: ChangeContext): QResult<CriteriaChangeResult> {
  const old = list.find((x) => x.id === change.id);
  if (!old) return qfail("criterion_not_found", `Критерий «${change.id}» не найден.`);
  if (change.text !== undefined && blank(change.text)) return qfail("invalid_criterion", "Текст критерия не может быть пустым.");
  if (weakens(old, change) && decisionFor(ctx, old.id, old.version, "weaken") === undefined) {
    return qfail("criterion_weakening_requires_decision", "Обязательный критерий нельзя сделать необязательным без решения.");
  }
  if (!Number.isSafeInteger(old.version + 1)) return unavailable();
  const next: Criterion = {
    ...old, text: change.text ?? old.text, mandatory: change.mandatory ?? old.mandatory, version: old.version + 1, changed_by: ctx.actor.id,
  };
  return qok({ criteria: list.map((x) => (x === old ? next : x)) });
}

function removeCriterion(list: readonly Criterion[], id: string, ctx: ChangeContext): QResult<CriteriaChangeResult> {
  const old = list.find((x) => x.id === id);
  if (!old) return qfail("criterion_not_found", `Критерий «${id}» не найден.`);
  const decision = decisionFor(ctx, old.id, old.version, "remove");
  if (decision === undefined) return qfail("criterion_removal_requires_decision", "Критерий без решения об этом критерии не удаляется: удаление проверки не лечит дефект.");
  return qok({ criteria: list.filter((x) => x !== old), removed: { criterion: old, decision_id: decision.id } });
}

/** Применяет изменение критериев; исходный список не меняется. */
export function applyCriterionChange(list: readonly Criterion[], change: CriterionChange, ctx: ChangeContext): QResult<CriteriaChangeResult> {
  if (!dataObject(ctx) || !dataObject(change)) return unavailable();
  const retired = dense(ctx.retired);
  const activeList = dense(list);
  if (!retired || !activeList || !snapshotValid(activeList, retired, change)) return unavailable();
  return transition(activeList, change, { ...ctx, retired });
}

function transition(list: readonly Criterion[], change: CriterionChange, ctx: ChangeContext): QResult<CriteriaChangeResult> {
  if (!changeSchema.safeParse(change).success) return qfail("invalid_criterion", "Неверная форма изменения критерия.");
  const denial = separationDenial(ctx);
  if (denial) return denial;
  if (change.op === "add") return addCriterion(list, change.criterion, ctx);
  return change.op === "edit" ? editCriterion(list, change, ctx) : removeCriterion(list, change.id, ctx);
}

export interface CriterionCover {
  readonly criterion_id: string;
  /** Редакция критерия, под которую выполнена проверка: после правки прежний pass её не закрывает. */
  readonly criterion_version: number;
  /** Текст критерия на момент проверки: повторно созданный критерий с тем же ID и другим текстом прежний pass не наследует. */
  readonly criterion_text: string;
}

export interface LinkedEvidence {
  readonly record: EvidenceRecord;
  readonly covers: readonly CriterionCover[];
}

export interface TaskEvidenceView {
  readonly task_id: string;
  /** Кандидат (SHA), для которого вычисляется готовность; без него предикат ложен. */
  readonly candidate_sha: string;
  readonly criteria: readonly Criterion[];
  readonly evidence: readonly LinkedEvidence[];
}

/** Вердикт по критерию: есть ли среди связанных записей та, что проходит единую функцию-решение. */
export function criterionVerdict(task: TaskEvidenceView, c: Criterion): ProofVerdict {
  if (!dataObject(task) || !dataObject(c)) return { applicable: false, reason: "subject_invalid" };
  const links = dense(task.evidence) ?? [];
  let last: ProofVerdict = { applicable: false, reason: "criterion_mismatch" };
  for (const l of links) {
    if (!dataObject(l)) continue;
    last = decideProof(l?.record, l?.covers, {
      task_id: task.task_id, candidate_sha: task.candidate_sha, states: "current", live_pass: true,
      criterion: { id: c.id, version: c.version, text: c.text, task_id: c.task_id },
    });
    if (last.applicable) return last;
  }
  return last;
}

/** Критерий обязателен, пока явно не объявлен необязательным: отсутствующий признак не выводит критерий из проверки. */
const mandatoryOf = (c: Criterion): boolean => c.mandatory !== false;

const duplicated = (list: readonly Criterion[], c: Criterion): boolean => list.filter((x) => x.id === c.id).length > 1;

/** Обязательные критерии без доказательства: повторяющийся ID не доказан, остальные идут через функцию-решение. */
export function missingEvidence(task: TaskEvidenceView): string[] {
  if (!dataObject(task)) return [];
  const list = dense(task.criteria)?.filter(dataObject) ?? [];
  return list
    .filter(mandatoryOf)
    .filter((c) => duplicated(list, c) || !criterionVerdict(task, c).applicable)
    .map((c) => c.id);
}

/** Единый предикат `evidence_complete` (§0b.3): у задачи без обязательных критериев — false. Второго определения нет. */
export function evidenceComplete(task: TaskEvidenceView): boolean {
  return evidenceCompleteProjection(task).evidence_complete;
}

export interface EvidenceCompleteProjection {
  readonly evidence_complete: boolean;
  /** Обязательные критерии без годного доказательства (для сообщения «недостающие доказательства»). */
  readonly missing: readonly string[];
}

/** Проекция для подписи статуса карточки: признак и перечень недостающего из одного снимка. */
export function evidenceCompleteProjection(task: TaskEvidenceView): EvidenceCompleteProjection {
  const criteria = dataObject(task) ? dense(task.criteria) : undefined;
  if (!criteria?.every(dataObject)) return { evidence_complete: false, missing: [] };
  const missing = missingEvidence({ ...task, criteria, evidence: dense(task.evidence) ?? [] });
  return { evidence_complete: criteria.some(mandatoryOf) && missing.length === 0, missing };
}

export type BlockerState = "resolved" | "unresolved" | "not_applicable";

/**
 * Связь `blocks` снимает только доказательство, прошедшее единую функцию-решение для целевого кандидата блокера:
 * живой `verified_by_run` + `pass` своей задачи-блокера, применимость `current|reaffirmed` (с решением ревьюера);
 * `cancelled` и `discovered_from` в проверке не участвуют (T398-B, R16-01).
 */
export function blockerSatisfied(kind: string, blockerTaskId: string, candidateSha: string, blockerEvidence: readonly EvidenceRecord[]): BlockerState {
  if (kind !== "blocks") return "not_applicable";
  const subject = { task_id: blockerTaskId, candidate_sha: candidateSha, states: "current_or_reaffirmed", live_pass: true } as const;
  return dense(blockerEvidence)?.some((e) => decideProof(e, undefined, subject).applicable) ? "resolved" : "unresolved";
}
