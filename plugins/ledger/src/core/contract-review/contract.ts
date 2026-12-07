// Wire contracts of «Юридическая оценка договора»: the agents' two strict tools, the stored assessment with Ledger's own
// item ids, the runs and their statuses, the settings, and the owner's contractReview.* RPC.
import { z } from "zod";
import { storedLifecycle, submittedLifecycle } from "./lifecycle.ts";

export const assessmentTool = "ledger_contract_assessment";
export const reviewTool = "ledger_contract_assessment_review";
export const normMark = "по памяти — сверить";
/** Refused calls in a row after which the request closes and the run fails. */
export const maxRefusalStreak = 10;

const requestId = z.uuidv4();
const text = (max: number) => z.string().trim().min(1).max(max);
const clause = z.string().trim().max(80);
const quote = text(1500);

export const ownerRole = z.enum(["provider", "client", "tenant", "landlord", "other"]);
export const counterpartyKind = z.enum(["company", "individual", "public_body", "other"]);
export const ownerRoleLabels: Record<z.output<typeof ownerRole>, string> = {
  provider: "исполнитель", client: "заказчик", tenant: "арендатор", landlord: "арендодатель", other: "другая роль" };
export const counterpartyLabels: Record<z.output<typeof counterpartyKind>, string> = {
  company: "компания", individual: "физическое лицо", public_body: "государственный орган", other: "другое" };

export const termTopic = z.enum(["subject", "term", "price", "payment", "acceptance", "ip", "liability", "confidentiality", "non_compete",
  "termination", "taxes", "law", "other"]);
export const termTopicLabels: Record<z.output<typeof termTopic>, string> = {
  subject: "Предмет", term: "Срок", price: "Цена и валюта", payment: "Порядок и срок оплаты", acceptance: "Приёмка",
  ip: "Права на результат", liability: "Ответственность и неустойки", confidentiality: "Конфиденциальность",
  non_compete: "Неконкуренция", termination: "Расторжение", taxes: "Налоги", law: "Применимое право", other: "Прочее" };
export const severity = z.enum(["high", "medium", "low"]);
export const severityLabels: Record<z.output<typeof severity>, string> = { high: "высокий", medium: "средний", low: "низкий" };

export const assessmentLimits = { terms: 40, risks: 30, missing: 20, disagreements: 30, questions: 20, norms: 20, parties: 10 } as const;

const submittedTerm = z.strictObject({
  topic: termTopic.describe("Тема условия."),
  said: text(2000).describe("Что сказано, простым языком."),
  clause: clause.describe("Пункт договора, как он пронумерован в тексте (\"2.2\", \"TERCERA\"); \"—\", если пункта нет."),
  quote: quote.describe("Дословная цитата из текста договора (метки вида [IBAN-1] — как в тексте)."),
});
const submittedRisk = z.strictObject({
  severity: severity.describe("high | medium | low."),
  clause: clause.min(1).describe("Пункт договора."),
  quote: quote.describe("Дословная цитата из текста договора."),
  why: text(2000).describe("Чем плохо, простым языком."),
  ask: text(2000).describe("Что попросить у контрагента."),
});
const submittedMissing = z.strictObject({ what: text(500).describe("Чего нет в договоре."), why: text(2000).describe("Почему это важно.") });
const submittedDisagreement = z.strictObject({
  clause: clause.min(1).describe("Пункт договора."),
  quote: quote.describe("Редакция контрагента — дословная цитата из текста договора."),
  proposed: text(3000).describe("Предлагаемая редакция на языке договора."),
  proposedRu: text(3000).describe("Перевод предлагаемой редакции на русский."),
  reason: text(2000).describe("Обоснование простым языком."),
});
const submittedNorm = z.strictObject({ ref: text(300).describe("Норма (закон, статья)."), why: text(1000).describe("Зачем она здесь.") });

/** The assessor's tool as the provider sees it: one object (a non-object root reaches the model as an empty schema). */
export const assessmentArguments = z.strictObject({
  requestId: requestId.describe("requestId из задания Ledger."),
  summary: text(6000).describe("Простыми словами: что это за договор и что он значит для владельца. Короткие абзацы, без канцелярита."),
  parties: z.strictObject({
    items: z.strictObject({ label: text(300).describe("Сторона, как в тексте (метки — как есть)."), role: text(200).describe("Роль стороны.") })
      .array().max(assessmentLimits.parties),
    law: z.string().trim().max(500).describe("Применимое право; пустая строка, если не указано."),
    court: z.string().trim().max(500).describe("Суд или арбитраж; пустая строка, если не указано."),
  }).describe("Стороны и роли, право и суд."),
  terms: submittedTerm.array().max(assessmentLimits.terms).describe("Ключевые условия (массив объектов, не строка)."),
  risks: submittedRisk.array().max(assessmentLimits.risks).describe("Риски (массив объектов)."),
  missing: submittedMissing.array().max(assessmentLimits.missing).describe("Чего в договоре нет, а должно быть."),
  disagreements: submittedDisagreement.array().max(assessmentLimits.disagreements).describe("Протокол разногласий: пункты с предлагаемой редакцией."),
  questions: z.strictObject({
    counterparty: text(1000).array().max(assessmentLimits.questions).describe("Вопросы контрагенту."),
    advisor: text(1000).array().max(assessmentLimits.questions).describe("Вопросы бухгалтеру или юристу (налоговые последствия — вопросами, не выводами)."),
  }),
  norms: submittedNorm.array().max(assessmentLimits.norms).describe("Нормы, на которые ссылается оценка."),
  lifecycle: submittedLifecycle,
});
export type AssessmentArguments = z.output<typeof assessmentArguments>;

export const reviewVerdict = z.enum(["confirm", "disagree", "inaccurate"]);
export const reviewVerdictLabels: Record<z.output<typeof reviewVerdict>, string> = { confirm: "подтверждаю", disagree: "не согласен", inaccurate: "неточно" };
export const reviewArguments = z.strictObject({
  requestId: requestId.describe("requestId из задания Ledger."),
  verdicts: z.strictObject({
    itemId: z.string().trim().min(1).max(40).describe("id из задания: риска, пункта протокола или части lifecycle (risk-1, item-1, lifecycle-termination…)."),
    verdict: reviewVerdict.describe("confirm — подтверждаю; disagree — не согласен; inaccurate — неточно."),
    note: text(2000).describe("Почему (обязательно для disagree и inaccurate; для confirm — коротко)."),
  }).array().max(assessmentLimits.risks + assessmentLimits.disagreements + 3).describe("Вердикты (массив объектов, не строка)."),
});
export type ReviewArguments = z.output<typeof reviewArguments>;

export const assessmentToolSchema = z.toJSONSchema(assessmentArguments, { io: "input" }) as Record<string, unknown>;
export const reviewToolSchema = z.toJSONSchema(reviewArguments, { io: "input" }) as Record<string, unknown>;

/** The accepted assessment: the agent's items that passed the code's checks, each with Ledger's own id. */
export const assessmentBody = z.strictObject({
  summary: z.string(),
  parties: assessmentArguments.shape.parties,
  /** `clauseUnconfirmed` — the text has no recognizable numbering: the clause could not be tied to the quote. */
  terms: submittedTerm.extend({ id: z.string(), clauseUnconfirmed: z.literal(true).optional() }).array(),
  risks: submittedRisk.extend({ id: z.string(), clauseUnconfirmed: z.literal(true).optional() }).array(),
  missing: submittedMissing.array(),
  disagreements: submittedDisagreement.extend({ id: z.string(), clauseUnconfirmed: z.literal(true).optional() }).array(),
  questions: assessmentArguments.shape.questions,
  norms: submittedNorm.extend({ mark: z.literal(normMark) }).array(),
  /** «Как расторгнуть / продлить / изменить условия»; absent in assessments stored before the section existed. */
  lifecycle: storedLifecycle.optional(),
});
export type AssessmentBody = z.output<typeof assessmentBody>;
export const rejectedItem = z.strictObject({ kind: z.enum(["terms", "risks", "disagreements", "termination", "renewal", "amendment"]), index: z.int().nonnegative(),
  reason: z.enum(["цитата не найдена", "пункт не найден", "цитата слишком короткая", "цитата не из этого пункта"]) });
export type RejectedItem = z.output<typeof rejectedItem>;

const day = z.iso.date();
const at = z.iso.datetime();
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u);

/** `not_accepted` — the code's check of quotes refused every item: the version is kept, the earlier one stays current. */
export const runStatus = z.enum(["queued", "assessing", "reviewing", "done", "failed", "expired", "no_text", "too_long", "model_unavailable",
  "not_configured", "unsupported", "not_accepted"]);
export type RunStatus = z.output<typeof runStatus>;
export const runTrigger = z.enum(["upload", "manual", "again", "retry"]);
export const agentRequest = z.strictObject({
  requestId, projectId: z.string().min(1).max(256), threadId: z.string().min(1).max(256).nullable(), model: z.string().min(1).max(120),
  expiresAt: at, closed: z.boolean(), refusals: z.strictObject({ total: z.int().nonnegative(), streak: z.int().nonnegative() }),
});
export type AgentRequest = z.output<typeof agentRequest>;
export const reviewRun = z.strictObject({
  id: z.uuidv4(), contractId: id, fileId: id, sha256: z.hash("sha256"), trigger: runTrigger, status: runStatus,
  queuedAt: at, startedAt: at.nullable(), finishedAt: at.nullable(),
  assessor: agentRequest.nullable(), reviewer: agentRequest.nullable(),
  /** The assessment this run produced (its version). */
  assessmentId: z.uuidv4().nullable(),
  /** Items the code refused, by kind, position and reason — no text. */
  rejected: rejectedItem.array().max(200),
  /** Ledger's own notes (statuses, counts, BB's answers): never a quote of the contract. */
  notes: z.string().max(300).array().max(20),
  /** The reviewer gave no verdicts (its thread ended, the request expired): the assessment stands, marked unreviewed. */
  reviewMissing: z.boolean(),
  /** IBAN and e-mail were not hidden for this run (the owner's setting). */
  unmasked: z.literal(true).optional(),
  /** Why the run's assessment was not accepted (status «not_accepted»); absent in runs before review 3 — all refused. */
  notAcceptedReason: z.enum(["all_rejected", "empty"]).optional(),
});
export type ReviewRun = z.output<typeof reviewRun>;

export const storedAssessment = z.strictObject({
  id: z.uuidv4(), contractId: id, runId: z.uuidv4(), fileId: id, sha256: z.hash("sha256"), version: z.int().positive(), createdAt: at,
  model: z.string(), reviewModel: z.string().nullable(), body: assessmentBody,
  /** Every item was refused by the check of quotes, or the answer was empty: kept as a version, never current. */
  notAccepted: z.literal(true).optional(),
  /** Why it was not accepted. */
  notAcceptedReason: z.enum(["all_rejected", "empty"]).optional(),
  /** The labels of THIS version (label → value as written): earlier versions show their own values whatever the rules
   * become; absent in versions stored before review 2 (their file's table is read). */
  labels: z.record(z.string().max(40), z.string().max(400)).optional(),
  /** The numbers were not hidden (the owner's setting at the time). */
  unmasked: z.literal(true).optional(),
});
export type StoredAssessment = z.output<typeof storedAssessment>;
export const storedVerdict = z.strictObject({ itemId: z.string(), verdict: reviewVerdict, note: z.string() });
export type StoredVerdict = z.output<typeof storedVerdict>;
export const decisionState = z.enum(["include", "exclude"]);
export const storedDecision = z.strictObject({ itemId: z.string(), state: decisionState, ownerText: z.string().max(3000).nullable(), at });
export type StoredDecision = z.output<typeof storedDecision>;

export const reviewProfile = z.strictObject({ ownerRole, counterpartyKind });
export type ReviewProfile = z.output<typeof reviewProfile>;

export const reviewSettings = z.strictObject({
  providerId: z.string().min(1).max(80),
  model: z.string().min(1).max(120),
  reviewModel: z.string().min(1).max(120),
  requestTtlMinutes: z.int().min(10).max(720),
  showThreads: z.boolean(),
  /** «Скрывать IBAN и почту»: hide bank accounts IBAN and e-mail addresses. Off by default — the owner's decision of
   * 06.12.2026: the contract's requisites are open data, the text goes to the model as written. */
  maskNumbers: z.boolean().default(false),
});
export type ReviewSettings = z.output<typeof reviewSettings>;
/** Settings stored before the agents' threads moved to BB's personal project carry the chosen `projectId`: it is dropped on
 * reading (the threads no longer open in a chosen project). */
export const storedReviewSettings = z.preprocess(body => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const { projectId: _projectId, ...rest } = body as Record<string, unknown>;
  return rest;
}, reviewSettings);
export const defaultReviewSettings: ReviewSettings = { providerId: "claude-code", model: "claude-fable-5-2",
  reviewModel: "claude-opus-5-5", requestTtlMinutes: 120, showThreads: false, maskNumbers: false };

export const discrepancy = z.strictObject({ topic: z.enum(["payment", "currency", "compensation", "irpf"]), contract: z.string(), ledger: z.string(),
  note: z.string() });
export type Discrepancy = z.output<typeof discrepancy>;

const protocolRow = z.strictObject({ itemId: z.string(), clause: z.string(), counterparty: z.string(), proposed: z.string(), proposedRu: z.string(),
  modelProposed: z.string(), reason: z.string(), state: decisionState, own: z.boolean(),
  verdict: storedVerdict.nullable(), clauseUnconfirmed: z.boolean() });
const runView = reviewRun.omit({ assessor: true, reviewer: true }).extend({ fileName: z.string().nullable() });
const assessmentView = z.strictObject({
  id: z.uuidv4(), version: z.int().positive(), createdAt: at, fileName: z.string().nullable(), sha256: z.hash("sha256"), model: z.string(),
  reviewModel: z.string().nullable(), seen: z.boolean(), reviewMissing: z.boolean(),
  body: assessmentBody, verdicts: storedVerdict.array(), protocol: protocolRow.array(), discrepancies: discrepancy.array(),
});
export type AssessmentView = z.output<typeof assessmentView>;
export const contractReviewView = z.strictObject({
  contractId: id,
  /** The file a new assessment would read: the last signed file of the last version; `null` — none attached. */
  file: z.strictObject({ id, name: z.string(), sha256: z.hash("sha256") }).nullable(),
  /** The latest run of this contract (the state the tab shows). */
  current: runView.nullable(),
  /** Its position in the queue (1 — next), when queued. */
  queuePosition: z.int().positive().nullable(),
  assessment: assessmentView.nullable(),
  versions: z.strictObject({ id: z.uuidv4(), version: z.int().positive(), createdAt: at, fileName: z.string().nullable(), notAccepted: z.boolean() }).array(),
  runs: runView.array(),
  profile: reviewProfile,
  /** What the buttons may do now. */
  actions: z.strictObject({ assess: z.boolean(), again: z.boolean(), retry: z.boolean() }),
});
export type ContractReviewView = z.output<typeof contractReviewView>;

const byContract = z.strictObject({ contractId: id });
export const contractReviewRpcSchemas = {
  /** The tab: the current run, the latest assessment with verdicts, the protocol and the comparison with Ledger. */
  "contractReview.view": { input: byContract, output: contractReviewView },
  /** An earlier version of the assessment. */
  "contractReview.version": { input: byContract.extend({ assessmentId: z.uuidv4() }), output: assessmentView },
  /** «Оценить договор» / «Оценить заново»: a repeat over the same file without `again` returns the run already there. */
  "contractReview.start": { input: byContract.extend({ again: z.boolean() }), output: z.strictObject({ run: runView, created: z.boolean() }) },
  /** «Повторить» after a failed run; a repeat while one is queued returns it. */
  "contractReview.retry": { input: byContract, output: z.strictObject({ run: runView, created: z.boolean() }) },
  "contractReview.saveProfile": { input: byContract.extend({ profile: reviewProfile }), output: z.strictObject({ profile: reviewProfile, changed: z.boolean() }) },
  /** The owner's decision on a protocol item; the same decision again changes nothing. */
  "contractReview.decide": {
    input: byContract.extend({ assessmentId: z.uuidv4(), itemId: z.string().min(1).max(40), state: decisionState, ownerText: z.string().trim().max(3000).nullable() }),
    output: z.strictObject({ changed: z.boolean() }),
  },
  "contractReview.markSeen": { input: byContract.extend({ assessmentId: z.uuidv4() }), output: z.strictObject({ changed: z.boolean() }) },
  /** The protocol of disagreements with the values put back: PDF or XLSX. */
  "contractReview.export": {
    input: byContract.extend({ assessmentId: z.uuidv4(), format: z.enum(["pdf", "xlsx"]) }),
    output: z.strictObject({ name: z.string(), contentType: z.string(), contentBase64: z.string() }),
  },
  /** «Расторжение, продление, изменение условий» as the owner's memo (PDF or XLSX): a file of its own, never inside the protocol. */
  "contractReview.exportMemo": {
    input: byContract.extend({ assessmentId: z.uuidv4(), format: z.enum(["pdf", "xlsx"]) }),
    output: z.strictObject({ name: z.string(), contentType: z.string(), contentBase64: z.string() }),
  },
  /** «Обзор»: ready assessments the owner has not opened. */
  "contractReview.pending": { input: z.strictObject({}), output: z.strictObject({ items: z.strictObject({ contractId: id, clientId: id, clientName: z.string(),
    reference: z.string(), version: z.int().positive(), createdAt: at }).array() }) },
  "contractReview.settings": { input: z.strictObject({}), output: z.strictObject({ settings: reviewSettings }) },
  "contractReview.saveSettings": { input: reviewSettings, output: z.strictObject({ settings: reviewSettings, changed: z.boolean() }) },
} as const;

export { day };
