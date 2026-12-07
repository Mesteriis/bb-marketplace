// «Как расторгнуть / Как продлить / Как изменить условия» (the owner's request of 07.12.2026): a required section of the
// assessor's answer with three parts. Each says whether the contract describes it, how to do it in plain steps, who has
// the right, the notice, the form, what follows, the clauses with verbatim quotes (checked by code like those of terms
// and risks) and what to ask for. Termination lists its grounds apart; renewal its end date and automatic renewal.
import { z } from "zod";

const text = (max: number) => z.string().trim().min(1).max(max);
/** «» when the contract says nothing about it. */
const said = (max: number) => z.string().trim().max(max);

export const lifecycleStatus = z.enum(["described", "partial", "absent"]);
export const lifecycleParties = z.enum(["both", "counterparty", "owner", "unclear"]);
export const groundKind = z.enum(["without_cause", "breach", "force_majeure", "other"]);
export const lifecycleLimits = { clauses: 8, gaps: 8, grounds: 8 } as const;

const notice = z.strictObject({
  text: said(300).describe("Срок уведомления словами, как в договоре; пустая строка, если не сказано."),
  days: z.int().min(0).max(3650).nullable().describe("Срок в днях числом; null, если не сказано."),
  dayKind: z.enum(["calendar", "business"]).nullable().describe("calendar — календарные, business — рабочие; null, если не сказано."),
});
const lifecycleClause = z.strictObject({
  clause: z.string().trim().min(1).max(80).describe("Пункт договора, как он пронумерован в тексте."),
  quote: text(1500).describe("Дословная цитата из этого пункта."),
});
const gap = z.strictObject({
  what: text(500).describe("Чего не хватает."),
  ask: text(1000).describe("Что попросить (если в disagreements есть правка — сошлись на её пункт)."),
});
const part = {
  status: lifecycleStatus.describe("described — договор описывает; partial — описывает не полностью; absent — молчит."),
  plain: text(4000).describe("Как это сделать, простым языком по шагам: кто, когда, в какой форме, куда уведомлять."),
  parties: lifecycleParties.describe("У кого право: both — у обеих сторон, counterparty — только у контрагента, owner — только у владельца, unclear — не сказано."),
  notice,
  form: said(500).describe("Форма (письменно, e-mail, подписанное соглашение…); пустая строка, если не сказано."),
  consequences: said(2000).describe("Что после: оплата, результат работ, конфиденциальность; пустая строка, если не сказано."),
  clauses: lifecycleClause.array().max(lifecycleLimits.clauses).describe("Пункты с дословными цитатами; пустой массив, если договор молчит."),
  gaps: gap.array().max(lifecycleLimits.gaps).describe("Чего не хватает и что просить."),
};
const ground = z.strictObject({
  kind: groundKind.describe("without_cause — без причины; breach — за нарушение; force_majeure — форс-мажор; other — иное."),
  parties: lifecycleParties.describe("У кого это основание."),
  said: text(1000).describe("Что сказано, простым языком."),
  cureDays: z.int().min(0).max(3650).nullable().describe("Срок на исправление нарушения в днях; null, если не сказано или не про нарушение."),
});

export const submittedLifecycle = z.strictObject({
  termination: z.strictObject({ ...part, grounds: ground.array().max(lifecycleLimits.grounds).describe("Основания расторжения по отдельности.") })
    .describe("Как расторгнуть."),
  renewal: z.strictObject({
    ...part,
    endDate: z.iso.date().nullable().describe("Дата окончания договора ГГГГ-ММ-ДД; null, если не сказано."),
    autoRenewal: z.boolean().nullable().describe("Продлевается ли автоматически; null, если не сказано."),
    optOut: notice.describe("Срок отказа от автопродления."),
  }).describe("Как продлить."),
  amendment: z.strictObject(part).describe("Как изменить условия."),
}).describe("Расторжение, продление, изменение условий — обязательно, даже если договор молчит.");
export type SubmittedLifecycle = z.output<typeof submittedLifecycle>;

/** `unquoted` — the part says the contract describes it, but no quote of it passed the code's check. */
/** `clauseUnconfirmed` of a quote — the text has no recognizable numbering: the clause could not be tied to it (as of a risk). */
const storedClauses = lifecycleClause.extend({ clauseUnconfirmed: z.literal(true).optional() }).array();
const kept = { unquoted: z.literal(true).optional(), clauses: storedClauses };
export const storedLifecycle = z.strictObject({
  termination: submittedLifecycle.shape.termination.extend(kept),
  renewal: submittedLifecycle.shape.renewal.extend(kept),
  amendment: submittedLifecycle.shape.amendment.extend(kept),
});
export type StoredLifecycle = z.output<typeof storedLifecycle>;

export const lifecycleParts = ["termination", "renewal", "amendment"] as const;
export type LifecyclePart = (typeof lifecycleParts)[number];
/** The reviewer's ids of the parts. */
export const lifecycleItemId = (name: LifecyclePart) => `lifecycle-${name}`;
export const lifecycleItemIds = lifecycleParts.map(lifecycleItemId);

export const lifecycleTitles: Record<LifecyclePart, string> = { termination: "Как расторгнуть", renewal: "Как продлить", amendment: "Как изменить условия" };
export const lifecycleStatusLabels: Record<z.output<typeof lifecycleStatus>, string> = {
  described: "Договор описывает", partial: "Описано не полностью", absent: "Договор молчит" };
export const lifecyclePartiesLabels: Record<z.output<typeof lifecycleParties>, string> = {
  both: "у обеих сторон", counterparty: "только у контрагента", owner: "только у вас", unclear: "не сказано" };
export const groundLabels: Record<z.output<typeof groundKind>, string> = {
  without_cause: "Без причины", breach: "За нарушение", force_majeure: "Форс-мажор", other: "Иное" };
/** Said on the screen and in the export for an assessment stored before the section existed. */
export const lifecycleMissing = "Раздела «Расторжение, продление, изменение условий» в этой оценке нет — оцените договор заново.";

/** The notice in words: «за 90 календарных дней (…как в договоре)». */
export function noticeText(value: { text: string; days: number | null; dayKind: "calendar" | "business" | null }) {
  const kind = value.dayKind === "calendar" ? " календарных" : value.dayKind === "business" ? " рабочих" : "";
  const days = value.days === null ? "" : `${value.days}${kind} дн.`;
  return [days, value.text].filter(Boolean).join(" — ") || "не сказано";
}
