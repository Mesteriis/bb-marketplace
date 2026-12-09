// K3c-1: the period gate — the one rule of the spec's table §6.4 for the autónomo's writers. By a day and an action it
// says the state of the day's quarter (by `levelStates`, the rule of «Периоды»: the journal's closes and the freezes of
// periods, never a second count) and what K3c would do: allow, refuse, a late entry in the open period (decision 3) or a
// storno there — with the text naming the closed date and the way out. K3c-1 only records what it would do (dry mode):
// no writer refuses by it yet. Pure: no host, no storage.
import { dayText, romanQuarter } from "../spain-tax/text.ts";
import { levelStates, type PeriodSources } from "./state.ts";

export type GateSources = Pick<PeriodSources, "closedYears" | "filings" | "archive" | "quarterCloses">;
/** The autónomo's writes the table names (§6.2, §6.4); the personal budget, the Russian contour, metadata are no part of it. */
export type GateAction = "expense.create" | "expense.edit" | "expense.classify" | "expense.marks" | "asset.save" | "invoice.issue" | "invoice.rate"
  | "payment.bind" | "payment.date" | "rule.save";
export type GateState = "open" | "closed" | "filed" | "closed_year";
export type GateVerdict = { state: GateState; kind: "allow" | "refuse" | "late" | "storno"; period: string; path: string | null; text: string | null };

/** What the action is, said in the text (a subject of «… датой … не меняет его»). */
const subjects: Record<GateAction, string> = {
  "expense.create": "расход", "expense.edit": "правка расхода", "expense.classify": "классификация счёта расхода", "expense.marks": "отметка компенсации",
  "asset.save": "средство", "invoice.issue": "счёт", "invoice.rate": "курс счёта", "payment.bind": "привязка оплаты", "payment.date": "отвязка или зачёт",
  "rule.save": "версия правила порога",
};
/** §6.4: a filed quarter takes a new document as a late entry, a correction as a storno; the rest is refused. */
const whenFiled: Partial<Record<GateAction, "late" | "storno">> = { "expense.create": "late", "payment.bind": "late", "expense.edit": "storno", "expense.classify": "storno" };

const quarterOf = (day: string) => Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
const quarterEnd = (year: number, quarter: number) => new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** The gate's state of a day's quarter (for the writers outside the table that ask by a day: the year's decisions, the zone). */
export const dayState = (sources: GateSources, day: string) => gateState(sources, Number(day.slice(0, 4)), quarterOf(day));
const gateState = (sources: GateSources, year: number, quarter: number): GateState => {
  const own = levelStates(sources, year, quarter);
  // A model 100 in the archive closes the year as the owner's close does (the table's closed_year).
  return own.year !== "open" ? "closed_year" : own.quarter === "filed" ? "filed" : own.quarter === "closed" ? "closed" : "open";
};

/** The first day of the open period after a closed one: after every quarter in a row that is not open. */
function firstOpenDay(sources: GateSources, year: number, quarter: number) {
  let [y, q] = [year, quarter];
  for (let guard = 0; guard < 400 && gateState(sources, y, q) !== "open"; guard++) [y, q] = q === 4 ? [y + 1, 1] : [y, q + 1];
  return q === 1 ? `${y}-01-01` : nextDay(quarterEnd(y, q - 1));
}

export function periodGate(sources: GateSources, day: string, action: GateAction): GateVerdict {
  const year = Number(day.slice(0, 4));
  const quarter = quarterOf(day);
  const state = gateState(sources, year, quarter);
  const own = levelStates(sources, year, quarter);
  const what = `${subjects[action]} датой ${dayText(day)}`;
  if (state === "open") return { state, kind: "allow", period: `${romanQuarter[quarter - 1]} квартал ${year}`, path: null, text: null };
  if (state === "closed_year") {
    return own.closedYear
      ? { state, kind: "refuse", period: `${year} год`, path: "Открыть год", text: `${year} год закрыт: ${what} не меняет его. Откройте год заново в «IRPF».` }
      : { state, kind: "refuse", period: `${year} год`, path: "Complementaria",
        text: `Модель 100 за ${year} подана: ${what} не меняет её — исправление поданной декларации (complementaria) делается вне Ledger.` };
  }
  const period = `${romanQuarter[quarter - 1]} квартал ${year}`;
  const open = dayText(firstOpenDay(sources, year, quarter));
  if (state === "closed") {
    return { state, kind: "refuse", period, path: "Переоткрыть квартал",
      text: `${period} закрыт владельцем ${dayText(own.close!.on)}: ${what} не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с ${open}).` };
  }
  const models = [...new Set(own.filed.map(row => row.model))].sort().join(" и ");
  const kind = whenFiled[action] ?? "refuse";
  if (kind === "late") return { state, kind, period, path: "Поздняя запись",
    text: `${period} подан (${models}): ${what} записывается поздней записью в открытом периоде (с ${open}) с отметкой своего квартала.` };
  if (kind === "storno") return { state, kind, period, path: "Сторно",
    text: `${period} подан (${models}): ${what} не меняет его — исправление сторно в открытом периоде со ссылкой на документ; поданное исправляется rectificativa.` };
  return { state, kind, period, path: "Rectificativa", text: `${period} подан (${models}): ${what} не меняет его — поданное исправляется rectificativa.` };
}
