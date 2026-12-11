// K3a: the one state of the periods, gathered by a pure function from the freezes the adapter reads (spec §3, §5). A level's
// state is the highest of its own freezes and of the level above: open < closed (by the owner) < filed < closed_year.
import { dayText, romanQuarter } from "../spain-tax/text.ts";
import { dryTail, type Change, type DryView, type Freeze, type PeriodsCheck, type PeriodsView, type PeriodState } from "./contract.ts";
import type { journalLine } from "./contract.ts";
import type { z } from "zod";

type JournalLine = z.output<typeof journalLine>;

type Model = "130" | "303" | "349";
export type PeriodSources = {
  today: string;
  /** The month's calculation closed (F1), per contract: its latest version, the invoice's state, the day it was closed. */
  months: readonly { month: string; contract: string; state: "closed" | "draft" | "issued"; closedOn: string | null }[];
  /** IRPF years closed (F5): by the owner, by a model 100 filed, at the update. */
  closedYears: readonly { year: number; reason: "closed" | "filed_100" | "migration"; on: string }[];
  /** Filings Ledger holds (F6–F8): the recorded composition or a provisional list; rectificativas recorded. */
  filings: readonly { model: Model; year: number; quarter: number; provisional: boolean; on: string | null; amendments: number }[];
  /**
   * K3d-6b, decision 4: what a declaration of the archive fixed (`text` — the fixed numbers), on the day of its own rows;
   * `migration` — moved at an update, not on the filing's day.
   */
  compositions?: readonly { model: Model; year: number; quarter: number; on: string; migration: boolean; text: string }[];
  /** K3d-6b: notes for the reconciliation at their period (`quarter: null` — the year): never a finding of the guard. */
  notes?: readonly { year: number; quarter: number | null; text: string }[];
  /** Declarations in the AEAT archive (F10). */
  archive: readonly { model: Model | "100"; year: number; quarter: number | null }[];
  /** What changed after a freeze, by its period (a quarter's «после подачи», a year's «по действующему правилу было бы»,
   *  a document the books have not posted — by the month of its day). */
  changed: readonly (Change & { year: number; quarter: number | null; month: string | null })[];
  /** K3b: contracts with work in a month (time, meetings, a calculation version). */
  work?: readonly { month: string; contract: string }[];
  /** K3b: quarters closed without filing by the owner (the journal's active closes), with the day. */
  quarterCloses?: readonly { year: number; quarter: number; on: string }[];
  /** K3b: the period journal's entries by period (`2026`, `2026-Q4`, `2026-11`). */
  journal?: readonly (JournalLine & { period: string })[];
  /** K3b: reopened years whose freezes stay (discrepancy 6): the filed 130's quarters and the frozen write-offs. */
  leftovers?: readonly { year: number; quarters: readonly number[]; writeOffs: number; names?: readonly string[] }[];
  /** K3 tails: the freezes of documents and dates by their level (a year, a quarter, a month); they raise no state. */
  documents?: readonly { kind: "invoices" | "filing_result" | "write_off" | "books" | "cash_count"; year: number; quarter: number | null; month: string | null;
    label: string; on: string | null }[];
  /** K3 tails: the years with documents (invoices, payments, purchases): the ribbon starts at the first of them too. */
  documentYears?: readonly number[];
  /** K3c-1: the lines «отказал бы» of the dry mode; a line of a year (its period «2026 год») stands at the year. */
  dry?: readonly (DryView & { period: string })[];
};

/** A pending document's month: the month of its day when that day is in the period of its placement, else the quarter's level. */
export function pendingMonth(row: { on: string; period: { year: number; quarter: number } }) {
  const month = row.on.slice(0, 7);
  return Number(month.slice(0, 4)) === row.period.year && quarterOf(month) === row.period.quarter ? month : null;
}

const quarterEnd = (year: number, quarter: number) => `${year}-${String(quarter * 3).padStart(2, "0")}-${quarter === 1 || quarter === 4 ? "31" : "30"}`;
/**
 * F11: the last closed day — a filed 130's quarter, a filed 100 or a closed year. The one calculation of the closed date
 * (K3d-1) with one source each (K3d-2, K3d-3): a 130 by its filing rows (`filings`), a 100 by the archive, a year by its row.
 */
export function thresholdClosed(sources: { filings: readonly { model: string; year: number; quarter: number | null }[];
  archive: readonly { model: string; year: number; quarter: number | null }[]; closedYears: readonly { year: number }[] }) {
  return [...sources.filings.flatMap(row => row.model === "130" && row.quarter ? [quarterEnd(row.year, row.quarter)] : []),
    ...sources.archive.flatMap(row => row.model === "100" ? [`${row.year}-12-31`] : []),
    ...sources.closedYears.map(row => `${row.year}-12-31`)].sort().at(-1) ?? null;
}

/** The lines «отказал бы» of a quarter (by the line's day) or of a year (`quarter: null`, a line whose period is the year),
 * newest first; the lines come in the order written. */
export function dryOfPeriod(lines: readonly (DryView & { period: string })[], year: number, quarter: number | null): DryView[] {
  return lines.filter(row => quarter === null ? row.period === `${year} год`
    : !row.period.endsWith(" год") && Number(row.day.slice(0, 4)) === year && quarterOf(row.day.slice(0, 7)) === quarter)
    .map(({ period: _period, ...row }) => row).reverse();
}

const order: readonly PeriodState[] = ["open", "closed", "filed", "closed_year"];
const highest = (...states: PeriodState[]) => states.reduce((a, b) => order.indexOf(b) > order.indexOf(a) ? b : a, "open" as PeriodState);
const quarterOf = (month: string) => Math.floor((Number(month.slice(5, 7)) - 1) / 3) + 1;
const qName = (year: number, quarter: number) => `${romanQuarter[quarter - 1]} квартал ${year}`;

/**
 * Spec §7.3, the hold (tails of K3, move 1): a 130 in the AEAT archive whose filing rows are not written — the move failed
 * (a profile of an earlier layout; after K3d-6a they are one transaction). Not a second «filed»: the closed date and the
 * counts stay by the rows; a write dated in that quarter is refused, naming the failure. `null` — the day's quarter has none.
 */
/**
 * K3d-7: the same for 303 and 349 — in the archive without the list its load writes: F3, the operation's day refuse naming it
 * (no second «filed»: the state reads the filings). `null` — none for the day's quarter.
 */
export function unmovedList(sources: { filings: readonly { model: string; year: number; quarter: number | null }[];
  archive: readonly { model: string; year: number; quarter: number | null }[] }, day: string, models: readonly string[] = ["303", "349"]): string | null {
  const year = Number(day.slice(0, 4));
  const quarter = Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
  const model = (["303", "349"] as const).filter(own => models.includes(own)).find(own => sources.archive.some(row => row.model === own && row.year === year && row.quarter === quarter)
    && !sources.filings.some(row => row.model === own && row.year === year && row.quarter === quarter));
  return model ? `Декларация ${model} за ${qName(year, quarter)} в архиве AEAT, а её список не записан (перенос не выполнен): запись в этот квартал не принимается — `
    + "перезапустите Ledger, перенос повторится." : null;
}

export function unmovedFiling(sources: { filings: readonly { model: string; year: number; quarter: number | null }[];
  archive: readonly { model: string; year: number; quarter: number | null }[] }, day: string): string | null {
  const year = Number(day.slice(0, 4));
  const quarter = Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
  const own = (row: { model: string; year: number; quarter: number | null }) => row.model === "130" && row.year === year && row.quarter === quarter;
  if (!sources.archive.some(own) || sources.filings.some(own)) return null;
  return `Декларация 130 за ${qName(year, quarter)} в архиве AEAT, а её строки не записаны (перенос не выполнен): запись в этот квартал не принимается — перезапустите Ledger, перенос повторится.`;
}
const models: Record<Model, string> = { "130": "Модель 130", "303": "Модель 303", "349": "Модель 349" };

/** Discrepancy 6 (K3a review, finding 1): a reopened year whose freezes stay — said on the screen and by the guard. */
export function leftoverText(row: { year: number; quarters: readonly number[]; writeOffs: number; names?: readonly string[] }) {
  // K3c-7: what a filing holds stays by rule and is never a leftover; only a write-off no filing keeps is said — with the
  // owner's way to take it off (an update never recalculates by itself).
  const names = row.names?.length ? row.names : [`(${row.writeOffs})`];
  const many = names.length > 1;
  const list = many ? `${names.slice(0, -1).join(", ")} и ${names.at(-1)}` : names[0];
  return `Год ${row.year} переоткрыт прежней сборкой, а ${many ? "списания средств" : "списание средства"} ${list} ${many ? "остались зафиксированными" : "осталось зафиксированным"}, `
    + `хотя поданная 130 ${many ? "их даты" : "его дату"} не держит: снимите остатки закрытия года в «Периодах» — предпросмотр назовёт, как изменятся вычеты.`;
}

const lines = (sources: PeriodSources, period: string): JournalLine[] =>
  (sources.journal ?? []).filter(row => row.period === period).map(({ action, label, actor, at, reason }) => ({ action, label, actor, at, reason }));

/** A closed month's calculation after the quarter was closed without filing (consequence A). */
function afterClose(sources: PeriodSources, year: number, quarter: number) {
  const close = sources.quarterCloses?.find(row => row.year === year && row.quarter === quarter);
  if (!close) return [];
  return sources.months.filter(row => Number(row.month.slice(0, 4)) === year && quarterOf(row.month) === quarter && row.closedOn && row.closedOn > close.on)
    .map(row => ({ month: row.month, text: `Расчёт месяца ${row.month} (${row.contract}) закрыт ${dayText(row.closedOn!)} — после закрытия ${qName(year, quarter)} ${dayText(close.on)}.` }));
}

/**
 * The state of a year and of its quarter by the freezes of periods only — the one rule of the screen and of the period
 * gate (K3c): a closed year; a model 100 in the archive (the year filed); a filed 303 or 130, a provisional list too
 * (349 alone files nothing); a quarter closed without filing by the owner. The states of documents never count here.
 */
export function levelStates(sources: Pick<PeriodSources, "closedYears" | "filings" | "archive" | "quarterCloses">, year: number, quarter: number) {
  const closedYear = sources.closedYears.find(row => row.year === year) ?? null;
  const filed100 = sources.archive.some(row => row.model === "100" && row.year === year);
  const yearState: PeriodState = closedYear ? "closed_year" : filed100 ? "filed" : "open";
  const filed = sources.filings.filter(row => row.year === year && row.quarter === quarter && row.model !== "349");
  const close = sources.quarterCloses?.find(row => row.year === year && row.quarter === quarter) ?? null;
  return { year: yearState, quarter: highest(yearState, filed.length ? "filed" : "open", close ? "closed" : "open"), closedYear, filed100, filed, close };
}

export function periodStates(sources: PeriodSources): PeriodsView {
  const yearNotes = (year: number) => {
    const own = (sources.notes ?? []).filter(row => row.year === year && row.quarter === null).map(row => row.text);
    return own.length ? { notes: own } : {};
  };
  const today = sources.today;
  const thisYear = Number(today.slice(0, 4));
  const years = [thisYear, ...sources.months.map(row => Number(row.month.slice(0, 4))), ...sources.closedYears.map(row => row.year),
    ...sources.filings.map(row => row.year), ...sources.archive.map(row => row.year), ...sources.documentYears ?? [],
    // K3c-3.1: a year with only a quarter's close, or with any entry of the period journal, is shown (and can be reopened).
    ...(sources.quarterCloses ?? []).map(row => row.year), ...(sources.journal ?? []).map(row => Number(row.period.slice(0, 4))).filter(Number.isFinite)];
  const first = Math.min(...years);
  const result: PeriodsView["years"] = [];
  const documents = sources.documents ?? [];
  const placed = (kind: "year" | "quarter" | "month", year: number, quarter: number | null, month: string | null): Freeze[] => documents
    .filter(row => row.year === year && (kind === "year" ? row.quarter === null : kind === "quarter" ? row.quarter === quarter && row.month === null : row.month === month))
    .map(({ kind: what, label, on }) => ({ kind: what, label, on }));
  const threshold = thresholdClosed(sources);
  const dryOf = (year: number, quarter: number | null) => {
    const own = dryOfPeriod(sources.dry ?? [], year, quarter);
    return { dry: own.slice(0, dryTail), dryTotal: own.length };
  };
  for (let year = thisYear; year >= first; year--) {
    const closed = sources.closedYears.find(row => row.year === year);
    const yearFrozen: Freeze[] = [
      ...closed ? [{ kind: "closed_year" as const, label: closed.reason === "filed_100" ? "Год закрыт: модель 100 в архиве AEAT"
        : closed.reason === "migration" ? "Год закрыт (зафиксирован при обновлении Ledger)" : "Год закрыт владельцем", on: closed.on }] : [],
      ...sources.archive.some(row => row.model === "100" && row.year === year) ? [{ kind: "archive" as const, label: "Модель 100 в архиве AEAT", on: null }] : [],
    ];
    const leftover = sources.leftovers?.find(row => row.year === year);
    // The state by the year's own freezes of the period (a closed year, a model 100): the documents' freezes raise none.
    const yearState = levelStates(sources, year, 1).year;
    yearFrozen.push(...placed("year", year, null, null));
    if (threshold && threshold >= `${year}-01-01`) yearFrozen.push({ kind: "low_value", on: null,
      label: `Правила порога escaso valor: даты по ${dayText(threshold < `${year}-12-31` ? threshold : `${year}-12-31`)} закрыты — новая версия начинается позже` });
    const quarters: PeriodsView["years"][number]["quarters"] = [];
    for (let quarter = 4; quarter >= 1; quarter--) {
      const own = sources.filings.filter(row => row.year === year && row.quarter === quarter);
      const quarterFrozen: Freeze[] = [
        ...own.map(row => ({ kind: "filing" as const, label: `${models[row.model]}: ${row.provisional ? "предварительный список (в архиве AEAT декларация есть, подача не записана)" : row.model === "130" ? "строки вычетов зафиксированы" : "подача записана"}${row.amendments ? `, rectificativa: ${row.amendments}` : ""}`,
          on: row.on, ...row.provisional ? { provisional: true as const } : {} })),
        ...sources.archive.filter(row => row.year === year && row.quarter === quarter).map(row => ({ kind: "archive" as const, label: `${models[row.model as Model] ?? row.model} в архиве AEAT`, on: null })),
      ];
      quarterFrozen.push(...(sources.compositions ?? []).filter(row => row.year === year && row.quarter === quarter).map(row => ({ kind: "composition" as const,
        label: `${models[row.model]} из архива AEAT: состав зафиксирован ${row.migration ? "при переносе (обновление Ledger), а не на день подачи" : "при загрузке декларации"}`
          + ` — ${row.text}. Сверьте с поданной формой.`, on: row.on })));
      const close = sources.quarterCloses?.find(row => row.year === year && row.quarter === quarter);
      if (close) quarterFrozen.push({ kind: "quarter_close", label: "Квартал закрыт без подачи", on: close.on });
      quarterFrozen.push(...placed("quarter", year, quarter, null));
      const quarterState = levelStates(sources, year, quarter).quarter;
      const late = afterClose(sources, year, quarter);
      const months: PeriodsView["years"][number]["quarters"][number]["months"] = [];
      for (let index = 2; index >= 0; index--) {
        const month = `${year}-${String(quarter * 3 - index).padStart(2, "0")}`;
        if (month.slice(0, 7) > today.slice(0, 7)) continue;
        const rows = sources.months.filter(row => row.month === month);
        const frozen: Freeze[] = rows.map((row): Freeze => ({ kind: "month_close" as const,
          label: `Расчёт месяца закрыт · ${row.contract}${row.state === "issued" ? " · счёт выставлен" : row.state === "draft" ? " · черновик счёта" : ""}`, on: row.closedOn }))
          .concat(placed("month", year, quarter, month));
        // Decision 1: a month is closed when every contract with work in it closed its calculation.
        const closedContracts = new Set(rows.map(row => row.contract));
        const worked = new Set([...closedContracts, ...(sources.work ?? []).filter(row => row.month === month).map(row => row.contract)]);
        const all = worked.size > 0 && [...worked].every(contract => closedContracts.has(contract));
        months.push({ month, state: highest(quarterState, all ? "closed" : "open"), frozen,
          changed: [...sources.changed.filter(row => row.month === month).map(strip),
            ...late.filter(row => row.month === month).map(row => ({ kind: "after_close" as const, text: row.text, document: null }))],
          journal: lines(sources, month), contracts: worked.size ? { closed: closedContracts.size, total: worked.size } : null });
      }
      if (!months.length) continue;
      const quarterNotes = (sources.notes ?? []).filter(row => row.year === year && row.quarter === quarter).map(row => row.text);
      quarters.push({ quarter, state: quarterState, frozen: quarterFrozen, ...dryOf(year, quarter), ...quarterNotes.length ? { notes: quarterNotes } : {},
        changed: sources.changed.filter(row => row.year === year && row.quarter === quarter && row.month === null).map(strip),
        journal: lines(sources, `${year}-Q${quarter}`), months });
    }
    result.push({ year, state: yearState, frozen: yearFrozen, changed: [...sources.changed.filter(row => row.year === year && row.quarter === null && row.month === null).map(strip),
      ...leftover ? [{ kind: "reopen" as const, text: leftoverText(leftover), document: null }] : []],
      journal: lines(sources, String(year)), quarters: quarters.reverse(), ...dryOf(year, null), ...yearNotes(year) });
  }
  return { today, years: result, dryCount: sources.dry?.length ?? 0 };
}

const strip = ({ kind, text, document }: Change): Change => ({ kind, text, document });

/**
 * The freezes against each other (spec §1, «Где заморозки расходятся»): each disagreement named by its period. A finding is
 * no error of a calculation — the owner (and K3b–K3d) decide; reading writes nothing.
 */
export function periodChecks(sources: PeriodSources): PeriodsCheck {
  const findings: PeriodsCheck["findings"] = [];
  const filed = (model: Model, year: number, quarter: number) => sources.filings.some(row => row.model === model && row.year === year && row.quarter === quarter);
  for (const row of sources.archive) {
    if (row.model === "100") {
      if (!sources.closedYears.some(item => item.year === row.year)) findings.push({ period: String(row.year),
        text: `Модель 100 за ${row.year} в архиве AEAT, а год в Ledger не закрыт: снимок года не зафиксирован.` });
      continue;
    }
    if (row.quarter === null) continue;
    if (!filed(row.model, row.year, row.quarter)) findings.push({ period: qName(row.year, row.quarter),
      text: row.model === "130" ? `Модель 130 за ${qName(row.year, row.quarter)} в архиве AEAT, а строки вычетов квартала не зафиксированы: Ledger считает квартал живыми строками.`
        : `${models[row.model]} за ${qName(row.year, row.quarter)} в архиве AEAT, а состава подачи в Ledger нет: размещение считает квартал открытым.` });
  }
  for (const row of sources.filings) {
    if (row.model === "130" || row.provisional) continue;
    if (!sources.archive.some(item => item.model === row.model && item.year === row.year && item.quarter === row.quarter)) findings.push({ period: qName(row.year, row.quarter),
      text: `Подача ${row.model} за ${qName(row.year, row.quarter)} записана, а декларации в архиве AEAT нет: дата закрытия (выпуск исправлений, правила) её не видит.` });
  }
  for (const row of sources.months) {
    const year = Number(row.month.slice(0, 4));
    const quarter = quarterOf(row.month);
    const yearClosed = sources.closedYears.some(item => item.year === year);
    const filing = sources.filings.find(item => item.model !== "349" && item.year === year && item.quarter === quarter && !item.provisional);
    if (row.state === "draft" && (yearClosed || filing)) findings.push({ period: row.month,
      text: `Месяц ${row.month} (${row.contract}): расчёт закрыт, счёт — черновик, а ${yearClosed ? `год ${year} закрыт` : `${qName(year, quarter)} подан`}: счёт за закрытый период не выпущен.` });
    if (filing?.on && row.closedOn && row.closedOn > filing.on) findings.push({ period: row.month,
      text: `Месяц ${row.month} (${row.contract}) закрыт ${dayText(row.closedOn)} — после подачи ${qName(year, quarter)} ${dayText(filing.on)}: расчёт месяца изменён после подачи.` });
  }
  for (const row of sources.leftovers ?? []) findings.push({ period: String(row.year), text: leftoverText(row) });
  for (const close of sources.quarterCloses ?? []) {
    for (const row of afterClose(sources, close.year, close.quarter)) findings.push({ period: row.month, text: row.text });
    for (const row of sources.months.filter(item => item.state === "draft" && Number(item.month.slice(0, 4)) === close.year && quarterOf(item.month) === close.quarter)) {
      findings.push({ period: row.month, text: `Месяц ${row.month} (${row.contract}): расчёт закрыт, счёт — черновик, а ${qName(close.year, close.quarter)} закрыт без подачи.` });
    }
  }
  return { ok: findings.length === 0, findings };
}
