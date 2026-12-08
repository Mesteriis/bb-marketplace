// K3a: the one state of the periods, gathered by a pure function from the freezes the adapter reads (spec §3, §5). A level's
// state is the highest of its own freezes and of the level above: open < closed (by the owner) < filed < closed_year.
import { dayText, romanQuarter } from "../spain-tax/text.ts";
import type { Change, Freeze, PeriodsCheck, PeriodsView, PeriodState } from "./contract.ts";

type Model = "130" | "303" | "349";
export type PeriodSources = {
  today: string;
  /** The month's calculation closed (F1), per contract: its latest version, the invoice's state, the day it was closed. */
  months: readonly { month: string; contract: string; state: "closed" | "draft" | "issued"; closedOn: string | null }[];
  /** IRPF years closed (F5): by the owner, by a model 100 filed, at the update. */
  closedYears: readonly { year: number; reason: "closed" | "filed_100" | "migration"; on: string }[];
  /** Filings Ledger holds (F6–F8): the recorded composition or a provisional list; rectificativas recorded. */
  filings: readonly { model: Model; year: number; quarter: number; provisional: boolean; on: string | null; amendments: number }[];
  /** Declarations in the AEAT archive (F10). */
  archive: readonly { model: Model | "100"; year: number; quarter: number | null }[];
  /** What changed after a freeze, by its period (a quarter's «после подачи», a year's «по действующему правилу было бы»,
   *  a document the books have not posted — by the month of its day). */
  changed: readonly (Change & { year: number; quarter: number | null; month: string | null })[];
};

const order: readonly PeriodState[] = ["open", "closed", "filed", "closed_year"];
const highest = (...states: PeriodState[]) => states.reduce((a, b) => order.indexOf(b) > order.indexOf(a) ? b : a, "open" as PeriodState);
const quarterOf = (month: string) => Math.floor((Number(month.slice(5, 7)) - 1) / 3) + 1;
const qName = (year: number, quarter: number) => `${romanQuarter[quarter - 1]} квартал ${year}`;
const models: Record<Model, string> = { "130": "Модель 130", "303": "Модель 303", "349": "Модель 349" };

export function periodStates(sources: PeriodSources): PeriodsView {
  const today = sources.today;
  const thisYear = Number(today.slice(0, 4));
  const years = [thisYear, ...sources.months.map(row => Number(row.month.slice(0, 4))), ...sources.closedYears.map(row => row.year),
    ...sources.filings.map(row => row.year), ...sources.archive.map(row => row.year)];
  const first = Math.min(...years);
  const result: PeriodsView["years"] = [];
  for (let year = thisYear; year >= first; year--) {
    const closed = sources.closedYears.find(row => row.year === year);
    const yearFrozen: Freeze[] = [
      ...closed ? [{ kind: "closed_year" as const, label: closed.reason === "filed_100" ? "Год закрыт: модель 100 в архиве AEAT"
        : closed.reason === "migration" ? "Год закрыт (зафиксирован при обновлении Ledger)" : "Год закрыт владельцем", on: closed.on }] : [],
      ...sources.archive.some(row => row.model === "100" && row.year === year) ? [{ kind: "archive" as const, label: "Модель 100 в архиве AEAT", on: null }] : [],
    ];
    const yearState = closed ? "closed_year" : yearFrozen.length ? "filed" : "open";
    const quarters: PeriodsView["years"][number]["quarters"] = [];
    for (let quarter = 4; quarter >= 1; quarter--) {
      const own = sources.filings.filter(row => row.year === year && row.quarter === quarter);
      const quarterFrozen: Freeze[] = [
        ...own.map(row => ({ kind: "filing" as const, label: `${models[row.model]}: ${row.provisional ? "предварительный список (в архиве AEAT декларация есть, подача не записана)" : row.model === "130" ? "строки вычетов зафиксированы" : "подача записана"}${row.amendments ? `, rectificativa: ${row.amendments}` : ""}`,
          on: row.on, ...row.provisional ? { provisional: true as const } : {} })),
        ...sources.archive.filter(row => row.year === year && row.quarter === quarter).map(row => ({ kind: "archive" as const, label: `${models[row.model as Model] ?? row.model} в архиве AEAT`, on: null })),
      ];
      const quarterState = highest(yearState, own.some(row => row.model !== "349") ? "filed" : "open");
      const months: PeriodsView["years"][number]["quarters"][number]["months"] = [];
      for (let index = 2; index >= 0; index--) {
        const month = `${year}-${String(quarter * 3 - index).padStart(2, "0")}`;
        if (month.slice(0, 7) > today.slice(0, 7)) continue;
        const rows = sources.months.filter(row => row.month === month);
        const frozen: Freeze[] = rows.map(row => ({ kind: "month_close" as const,
          label: `Расчёт месяца закрыт · ${row.contract}${row.state === "issued" ? " · счёт выставлен" : row.state === "draft" ? " · черновик счёта" : ""}`, on: row.closedOn }));
        months.push({ month, state: highest(quarterState, rows.length ? "closed" : "open"), frozen,
          changed: sources.changed.filter(row => row.month === month).map(strip) });
      }
      if (!months.length) continue;
      quarters.push({ quarter, state: quarterState, frozen: quarterFrozen,
        changed: sources.changed.filter(row => row.year === year && row.quarter === quarter && row.month === null).map(strip), months });
    }
    result.push({ year, state: yearState, frozen: yearFrozen, changed: sources.changed.filter(row => row.year === year && row.quarter === null && row.month === null).map(strip),
      quarters: quarters.reverse() });
  }
  return { today, years: result };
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
  return { ok: findings.length === 0, findings };
}
