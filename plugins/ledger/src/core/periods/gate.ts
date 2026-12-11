// K3c-1: the period gate — the one rule of the spec's table §6.4 for the autónomo's writers. By a day and an action it
// says the state of the day's quarter (by `levelStates`, the rule of «Периоды»: the journal's closes and the freezes of
// periods, never a second count) and what K3c would do: allow, refuse, a late entry in the open period (decision 3) or a
// storno there — with the text naming the closed date and the way out. K3c-1 only records what it would do (dry mode):
// no writer refuses by it yet. Pure: no host, no storage.
import type { CompensationMark } from "../expenses/compensation.ts";
import { dayText, romanQuarter } from "../spain-tax/text.ts";
import { levelStates, thresholdClosed, unmovedFiling, unmovedList, type PeriodSources } from "./state.ts";

export type GateSources = Pick<PeriodSources, "closedYears" | "filings" | "archive" | "quarterCloses"> & {
  /** K3c-3.1: the income criterion of IRPF by year, as the target of 130 counts it (no decision — by cash). */
  criteria?: readonly { year: number; criterion: "cash" | "accrual" }[];
  /** K3c-7: the write is a payment of an invoice in another currency to a client outside the EU — by devengo its «Курсовая
   *  разница» is income of the payment's day (irpf/fx-income), so a filed 130 holds it by devengo too. */
  fxIncome?: boolean;
};
/** The autónomo's writes the table names (§6.2, §6.4); the personal budget, the Russian contour, metadata are no part of it. */
export type GateAction = "expense.create" | "expense.edit" | "expense.move" | "expense.classify" | "expense.marks" | "asset.save" | "invoice.issue" | "invoice.rate"
  | "payment.bind" | "payment.date" | "rule.save";
export type GateState = "open" | "closed" | "filed" | "closed_year";
export type GateVerdict = { state: GateState; kind: "allow" | "refuse" | "late" | "storno"; period: string; path: string | null; text: string | null };

/** What the action is, said in the text (a subject of «… датой … не меняет его»). */
const subjects: Record<GateAction, string> = {
  "expense.create": "расход", "expense.edit": "правка расхода", "expense.move": "перенос даты расхода", "expense.classify": "классификация счёта расхода", "expense.marks": "отметка компенсации",
  "asset.save": "средство", "invoice.issue": "счёт", "invoice.rate": "курс счёта", "payment.bind": "привязка оплаты", "payment.date": "отвязка или зачёт",
  "rule.save": "версия правила порога",
};
/** §6.4: a filed quarter takes a new document as a late entry, a correction as a storno; the rest is refused. A move of an
 * expense's date out of a closed period or into it is refused (the writer asks `expense.move` for the old day and the new). */
const whenFiled: Partial<Record<GateAction, "late" | "storno">> = { "expense.create": "late", "payment.bind": "late", "expense.edit": "storno", "expense.classify": "storno" };

const quarterOf = (day: string) => Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
const quarterEnd = (year: number, quarter: number) => new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** The gate's state of a day's quarter (for the writers outside the table that ask by a day: the year's decisions, the zone). */
export const dayState = (sources: GateSources, day: string) => gateState(sources, Number(day.slice(0, 4)), quarterOf(day));

/**
 * What a filed declaration holds (spec §6.4, «Что держит декларация»): 303 and 349 — the invoices and their IVA (as F3
 * refuses an issue), 130 — the IRPF income and the expenses. The income of 130 follows the year's criterion (K3c-3.1): by
 * devengo the invoice holds it (its issue, its rate), by cash the payment does (its binding, unbinding, a set-off). A quarter
 * is filed for an action when a declaration holding what the action changes is filed; another model's filing leaves it open.
 */
function holds(action: GateAction, criterion: "cash" | "accrual", fxIncome = false): readonly ("130" | "303" | "349")[] {
  const income = criterion === "accrual" ? ["130"] as const : [];
  switch (action) {
    case "invoice.issue": case "invoice.rate": return ["303", "349", ...income];
    case "payment.bind": case "payment.date": return criterion === "cash" || fxIncome ? ["130"] : [];
    case "expense.marks": case "asset.save": case "rule.save": return ["130"];
    default: return ["130", "303"];
  }
}
const criterionOf = (sources: GateSources, year: number) => sources.criteria?.find(row => row.year === year)?.criterion ?? "cash";
/** The models filed for a quarter that hold what the action changes (`undefined` — any but 349 alone, the rule of «Периоды»). */
const filedFor = (sources: GateSources, year: number, quarter: number, action?: GateAction) =>
  [...new Set(sources.filings.filter(row => row.year === year && row.quarter === quarter
    && (action ? holds(action, criterionOf(sources, year), sources.fxIncome).includes(row.model as "130") : row.model !== "349")).map(row => row.model))].sort();

const gateState = (sources: GateSources, year: number, quarter: number, action?: GateAction): GateState => {
  const own = levelStates(sources, year, quarter);
  // A model 100 in the archive closes the year as the owner's close does (the table's closed_year).
  if (own.year !== "open") return "closed_year";
  return filedFor(sources, year, quarter, action).length ? "filed" : own.close ? "closed" : "open";
};

/**
 * An expense's edit as the gate asks it — one verdict for one action (K3c-1 review r2): a move of its date is asked for the
 * old day, then the new one, the first that is not open answers, its text naming both dates; any other edit (sum, share,
 * supplier) for its day. `null` — nothing K3c would stop.
 */
export function expenseEditVerdict(sources: GateSources, was: string | null | undefined, day: string) {
  if (!was || was === day) {
    const verdict = periodGate(sources, day, "expense.edit");
    return verdict.kind === "allow" ? null : { day, action: "expense.edit" as GateAction, verdict };
  }
  for (const own of [was, day]) {
    const verdict = periodGate(sources, own, "expense.move", { from: was, to: day });
    if (verdict.kind !== "allow") return { day: own, action: "expense.move" as GateAction, verdict };
  }
  return null;
}

/** The day whose IRPF a compensation mark changes, as `byMark` of irpf/deductions counts it: only a compensation
 * received outside an invoice — in the expense's year its own day nets to 0, later a negative row on the day received.
 * «К компенсации» and «в счёте» leave a note only (IVA unchanged): no day. */
export function compensationTaxDay(mark: CompensationMark, expenseDay: string): string | null {
  if (mark.state !== "settled" || mark.invoice) return null;
  return mark.settledOn <= `${expenseDay.slice(0, 4)}-12-31` ? expenseDay : mark.settledOn;
}

/** The first day of the open period after a closed one: after every quarter in a row that is not open. */
function firstOpenDay(sources: GateSources, year: number, quarter: number, action?: GateAction) {
  let [y, q] = [year, quarter];
  for (let guard = 0; guard < 400 && gateState(sources, y, q, action) !== "open"; guard++) [y, q] = q === 4 ? [y + 1, 1] : [y, q + 1];
  return q === 1 ? `${y}-01-01` : nextDay(quarterEnd(y, q - 1));
}

/** The way out of a write whose own day stays in the closed period: date it in the open one (§6.4, the unlink, the offset,
 * the register's repair; the invoice by F3). */
const datedOpen = new Set<GateAction>(["payment.date", "invoice.issue"]);

export function periodGate(sources: GateSources, day: string, action: GateAction, move?: { from: string; to: string }): GateVerdict {
  const year = Number(day.slice(0, 4));
  const quarter = quarterOf(day);
  const state = gateState(sources, year, quarter, action);
  const own = levelStates(sources, year, quarter);
  // Spec §7.3: a declaration in the archive without what its load writes (130 — its rows; 303/349 — its list) holds what it
  // holds, refused with the failure named (review of move 3 of the K3 tails: 303 and 349 as 130).
  const held = holds(action, criterionOf(sources, year), sources.fxIncome);
  const unmoved = (held.includes("130") ? unmovedFiling(sources, day) : null)
    ?? (held.includes("303") || held.includes("349") ? unmovedList(sources, day, held) : null);
  if (unmoved && state === "open") return { state: "filed", kind: "refuse", period: `${romanQuarter[quarter - 1]} квартал ${year}`, path: "Перезапустить Ledger", text: unmoved };
  const what = move ? `${subjects[action]} с ${dayText(move.from)} на ${dayText(move.to)}` : `${subjects[action]} датой ${dayText(day)}`;
  const quarterName = `${romanQuarter[quarter - 1]} квартал ${year}`;
  if (state === "open") return { state, kind: "allow", period: quarterName, path: null, text: null };
  const period = state === "closed_year" ? `${year} год` : quarterName;
  const open = dayText(firstOpenDay(sources, year, quarter, action));
  // F11 already refuses an asset and a threshold version inside its closed dates: the gate says it in F11's own words.
  const through = thresholdClosed(sources);
  if ((action === "asset.save" || action === "rule.save") && through && day <= through) {
    return action === "asset.save"
      ? { state, kind: "refuse", period, path: "Датой открытого периода",
        text: `Период по ${dayText(through)} закрыт (поданы декларации или год закрыт): средство с датой ${dayText(day)} не добавить и не изменить — вычеты закрытого периода не меняются.` }
      : { state, kind: "refuse", period, path: "Применить с даты",
        text: `Период по ${dayText(through)} закрыт (поданы декларации): версия с ${dayText(day)} изменила бы его вычеты. Укажите «применить с даты» не раньше ${dayText(nextDay(through))}.` };
  }
  const head = state === "closed_year" ? own.closedYear ? `${year} год закрыт` : `Модель 100 за ${year} подана`
    : state === "closed" ? `${period} закрыт владельцем ${dayText(own.close!.on)}`
    : `${period} подан (${filedFor(sources, year, quarter, action).join(" и ")})`;
  if (action === "invoice.issue") return { state, kind: "refuse", period, path: "Датой открытого периода",
    text: `${head}: счёт выпускается датой открытого периода — не раньше ${open}${state === "closed" ? ", или переоткройте квартал в «Периодах»" : ""}.` };
  if (datedOpen.has(action)) return { state, kind: "refuse", period, path: "Датой открытого периода",
    text: `${head}: ${what} не меняет ${state === "closed_year" && !own.closedYear ? "её" : "его"} — датируйте не раньше ${open}.` };
  if (state === "closed_year") {
    return own.closedYear
      ? { state, kind: "refuse", period, path: "Открыть год", text: `${head}: ${what} не меняет его. Откройте год заново в «IRPF».` }
      : { state, kind: "refuse", period, path: "Complementaria", text: `${head}: ${what} не меняет её — исправление поданной декларации (complementaria) делается вне Ledger.` };
  }
  if (state === "closed") {
    return { state, kind: "refuse", period, path: "Переоткрыть квартал",
      text: `${head}: ${what} не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с ${open}).` };
  }
  if (action === "expense.move") return { state, kind: "refuse", period, path: "Сторно и новая запись",
    text: `${head}: ${what} не меняет его — сторно в открытом периоде и новая запись своей датой.` };
  const kind = whenFiled[action] ?? "refuse";
  if (kind === "late") return { state, kind, period, path: "Поздняя запись",
    text: `${head}: ${what} записывается поздней записью в открытом периоде (с ${open}) с отметкой своего квартала.` };
  if (kind === "storno") return { state, kind, period, path: "Сторно",
    text: `${head}: ${what} не меняет его — исправление сторно в открытом периоде со ссылкой на документ; поданное исправляется rectificativa.` };
  return { state, kind, period, path: "Rectificativa", text: `${head}: ${what} не меняет его — поданное исправляется rectificativa.` };
}
