// Texts of «Кешфлоу»: sums in their own currency, dates as dd.mm.yyyy, «нет данных» never shown as zero.
import type { BalanceLine, CashflowTarget, CashflowView, Envelope, TaxTarget } from "../../core/cashflow/contract.ts";
import { formatDay } from "../kit/dates.ts";
import type { MetricItem } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { operationsWord } from "../accounts/current-model.ts";

const dayText = (date: string) => date.split("-").reverse().join(".");
const roman = ["I", "II", "III", "IV"];

export function figure(envelope: Envelope) {
  if (envelope.minor === null) return "нет данных";
  const text = amount(envelope.minor, envelope.currency);
  return envelope.incoming && BigInt(envelope.minor) > 0n ? `+${text}` : text;
}

export function balanceStatus(line: BalanceLine) {
  if (line.minor === null || line.on === null) return "нет данных: загрузите выписку";
  return line.stale ? `устарел: на ${dayText(line.on)}` : `на ${dayText(line.on)}`;
}

/**
 * Where the balance comes from, as on «Банковские счета» (the owner's word of 11.12.2026): «выписка ДД.ММ + N операций»,
 * «по ZenMoney», and «расходится с ZenMoney на …» when ZenMoney's differs; `null` for a stored row as it is (a wallet).
 */
export function balanceOrigin(line: BalanceLine) {
  const origin = line.origin;
  if (!origin) return null;
  const short = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;
  const base = origin.kind === "zenmoney" || origin.statementOn === null ? "по ZenMoney"
    : `выписка ${short(origin.statementOn)}${origin.count ? ` + ${origin.count} ${operationsWord(origin.count)}` : ""}`;
  const diff = origin.diffMinor === null ? 0n : BigInt(origin.diffMinor);
  return diff === 0n ? base : `${base} · расходится с ZenMoney на ${amount((diff < 0n ? -diff : diff).toString(), line.currency)}`;
}

export const targetActions: Record<CashflowTarget, string> = {
  accounts: "К счетам", subscriptions: "К подпискам", personal: "К личным финансам", expenses: "К компенсациям",
  tax: "К налогам", invoices: "К взаиморасчётам",
};

/** Per cent of what is owed (overdue and ahead) already on the autónomo account; `null` without such a balance. */
export function coverage(aside: NonNullable<CashflowView["setAside"]>) {
  if (aside.reservedMinor === null) return null;
  const needed = BigInt(aside.neededMinor) + BigInt(aside.overdueMinor);
  return needed === 0n ? 100 : Number(BigInt(aside.reservedMinor) * 100n / needed);
}

/** The overdue advances: to pay at once, never spread over months. */
export function overdueText(aside: NonNullable<CashflowView["setAside"]>) {
  return aside.overdueMinor === "0" ? null : `Просрочено, внести сразу: ${amount(aside.overdueMinor, "EUR")}`;
}

export function setAsideText(aside: NonNullable<CashflowView["setAside"]>) {
  if (aside.dueOn === null) return aside.overdueMinor === "0" ? "Откладывать не нужно: авансы 130 внесены" : "Других авансов к сроку нет";
  const due = dayText(aside.dueOn);
  if (aside.neededMinor === "0") return `Налогов к ${due} не начислено`;
  if (aside.reservedMinor === null) return `Нет данных о счетах autónomo: к ${due} нужно ${amount(aside.neededMinor, "EUR")}`;
  if (aside.monthlyMinor === "0") return `Откладывать не нужно: к ${due} на счёте autónomo хватает`;
  const monthly = amount(aside.monthlyMinor, "EUR");
  if (aside.months === 0) return `Отложить до ${due}: ${monthly}`;
  if (aside.months === 1) return `Отложить в этом месяце: ${monthly} — и так же в следующем, до ${due}`;
  return `Отложить в этом месяце: ${monthly} — и так же ежемесячно до ${due} (ещё месяцев: ${aside.months})`;
}

export function taxMetrics(target: Pick<TaxTarget, "incomeMinor" | "expensesMinor" | "netMinor" | "advanceMinor" | "paidMinor" | "paidKnown" | "dueMinor">
  & { allowanceMinor?: string | null }): MetricItem[] {
  const eur = (minor: string | null, empty: string) => minor === null ? empty : amount(minor, "EUR");
  return [
    { id: "net", label: "Чистый доход с начала года", value: eur(target.netMinor, ""),
      note: `оплаты ${amount(target.incomeMinor, "EUR")} − расходы ${amount(target.expensesMinor, "EUR")}` },
    { id: "advance", label: "Аванс 130 за год (20 %)", value: eur(target.advanceMinor, "не считается"),
      ...target.allowanceMinor ? { note: `база: доход − gastos de difícil justificación ${amount(target.allowanceMinor, "EUR")}` } : {} },
    { id: "paid", label: "Внесено", value: target.paidKnown ? amount(target.paidMinor, "EUR") : "нет данных об уплате" },
    { id: "due", label: "К уплате до конца года", value: eur(target.dueMinor, "не считается"), tone: "warning" as const },
  ];
}

export function quarterText(quarter: NonNullable<TaxTarget["quarter"]>) {
  const index = Math.ceil(Number(quarter.through.slice(5, 7)) / 3);
  return `${roman[index - 1]} квартал · Modelo ${quarter.form} · срок ${dayText(quarter.dueOn)} (${quarter.certainty === "published" ? "по календарю AEAT" : "нормативный"})`;
}

export const sourceDay = formatDay;

const stateText: Record<TaxTarget["quarters"][number]["state"], string> = {
  before_start: "До начала деятельности", nothing: "Ничего не начислено", accruing: "Начисляется", due: "К уплате",
  overdue: "Не внесено, срок прошёл", paid: "Уплачено", review: "Требует сверки — выберите платёж в «Бюджете» или внесите декларацию в архив AEAT",
  upcoming: "Впереди",
};

/** Quarters of model 130 for the list: the deadline, the state, what was filed against Ledger's estimate. */
export function quarterRows(year: number, quarters: readonly TaxTarget["quarters"][number][]) {
  return quarters.map(row => {
    const filed = row.filedMinor !== null && row.estimateMinor !== null && row.filedMinor !== row.estimateMinor
      ? ` · подано ${amount(row.filedMinor, "EUR")}, оценка Ledger ${amount(row.estimateMinor, "EUR")}` : "";
    return { id: `${row.quarter}:${row.state}`, title: `${roman[row.quarter - 1]} квартал ${year} · срок ${dayText(row.dueOn)}`,
      detail: `${stateText[row.state]}${filed}`, value: row.state === "before_start" || row.accruedMinor === null ? "—" : amount(row.accruedMinor, "EUR") };
  });
}

const romans = ["I", "II", "III", "IV"] as const;
/** One quiet line per filed quarter whose costs changed after its filing: the open quarter's estimate counts them. */
export function afterFilingText(target: Pick<TaxTarget, "afterFiling">) {
  return (target.afterFiling ?? []).map(row => row.kind === "income"
    // K3b: the income of a filed quarter against its snapshot, both ways.
    ? `После подачи 130 за ${romans[row.quarter - 1]} квартал: доход ${row.minor.startsWith("-") ? "−" : "+"}${amount(row.minor.replace(/^-/u, ""), "EUR")}`
    // Taken out or moved (a negative sum) — «изменённые» (small slice 8, item 5).
    : `Оценка учитывает расходы, ${row.minor.startsWith("-") ? "изменённые" : "внесённые"} после подачи 130 за ${romans[row.quarter - 1]} квартал: ${amount(row.minor, "EUR")}`);
}
