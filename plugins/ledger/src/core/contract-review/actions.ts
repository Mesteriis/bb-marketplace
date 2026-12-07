// Quick actions on a contract (the owner's request of 07.12.2026): each card of «lifecycle» offers one — terminate, renew
// or opt out of an automatic renewal, amend. Before a package is asked for, Ledger computes the deadlines by code from the
// contract's notice: the last day to send the notice, the earliest date the action can take effect, whether the owner's
// date keeps the term. No model, no holidays (said so).
import { z } from "zod";
import { groundKind, groundLabels, type LifecyclePart, type StoredLifecycle } from "./lifecycle.ts";

export const actionKind = z.enum(["terminate", "renew", "opt_out", "amend"]);
export type ActionKind = z.output<typeof actionKind>;
export const actionLabels: Record<ActionKind, string> = {
  terminate: "Расторгнуть договор", renew: "Продлить", opt_out: "Отказаться от продления", amend: "Изменить условия" };

/** The action a card offers: renewal — opting out when the contract renews by itself, renewing otherwise. */
export function cardAction(part: LifecyclePart, section: StoredLifecycle): ActionKind {
  if (part === "termination") return "terminate";
  if (part === "amendment") return "amend";
  return section.renewal.autoRenewal === true ? "opt_out" : "renew";
}

const agreed = { kind: "other" as const, label: "По соглашению сторон" };
/** The grounds of termination the contract gives the owner; none — only by agreement of the parties. */
export function ownerGrounds(section: StoredLifecycle): { kind: z.output<typeof groundKind>; label: string }[] {
  const own = section.termination.grounds.filter(row => row.parties === "owner" || row.parties === "both");
  const kinds = [...new Set(own.map(row => row.kind))];
  return kinds.length ? kinds.map(kind => ({ kind, label: kind === "other" ? agreed.label : groundLabels[kind] })) : [agreed];
}

type Notice = StoredLifecycle["termination"]["notice"];
/** The notice that governs an action: opting out — the renewal's opt-out term; the rest — the part's own notice. */
function noticeOf(kind: ActionKind, section: StoredLifecycle): Notice {
  if (kind === "terminate") return section.termination.notice;
  if (kind === "opt_out") return section.renewal.optOut;
  if (kind === "renew") return section.renewal.notice;
  return section.amendment.notice;
}

const dayMs = 86_400_000;
const toTime = (day: string) => Date.parse(`${day}T00:00:00Z`);
const toDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const shown = (day: string) => day.split("-").reverse().join(".");
/** `day` moved by `count` days (negative — back); business days skip Saturdays and Sundays. */
function shift(day: string, count: number, business: boolean) {
  let time = toTime(day);
  if (!business) return toDay(time + count * dayMs);
  const step = Math.sign(count);
  for (let left = Math.abs(count); left > 0;) {
    time += step * dayMs;
    const weekday = new Date(time).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left--;
  }
  return toDay(time);
}

export type ActionDeadlines = { lastSendDay: string | null; earliestDate: string | null; compliant: boolean | null; notes: string[] };

/** The deadlines of an action for the owner's date, from the contract's notice; `today` — the owner's day. */
export function actionDeadlines(input: { kind: ActionKind; section: StoredLifecycle; date: string; today: string;
  ground?: z.output<typeof groundKind> | null }): ActionDeadlines {
  const notice = noticeOf(input.kind, input.section);
  const notes: string[] = [];
  const cure = input.kind === "terminate" && input.ground === "breach"
    ? input.section.termination.grounds.find(row => row.kind === "breach" && row.cureDays !== null)?.cureDays ?? null : null;
  const breachNote = cure === null ? [] : [`За нарушение: сначала уведомите о нарушении и дайте ${cure} дн. на исправление.`];
  if (notice.days === null) return { lastSendDay: null, earliestDate: null, compliant: null,
    notes: ["Срок уведомления договор не называет: сверьте с договором.", ...breachNote] };
  const business = notice.dayKind === "business";
  if (notice.dayKind === null) notes.push("Вид дней в договоре не указан: срок посчитан в календарных днях.");
  if (business) notes.push("Рабочие дни посчитаны без суббот и воскресений; праздники не учтены.");
  const lastSendDay = shift(input.date, -notice.days, business);
  const earliestDate = shift(input.today, notice.days, business);
  const compliant = lastSendDay >= input.today;
  if (!compliant) notes.push(`Срок не соблюдается: уведомить нужно было не позже ${shown(lastSendDay)}; ближайшая допустимая дата — ${shown(earliestDate)}.`);
  return { lastSendDay, earliestDate, compliant, notes: [...notes, ...breachNote] };
}
