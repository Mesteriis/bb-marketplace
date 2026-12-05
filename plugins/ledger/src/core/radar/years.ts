// Which years Ledger really counts for «Фискальный радар»: a year's income, base and turnover reach the profile only when
// Ledger estimated that year from its own operations under the ordinary regime. A year of the art. 93 regime (model 151),
// a year without scales or without the year's data, a year abroad, outside the activity or without operations, a view
// that failed or did not answer — no figures and the reason in words, never a zero: a zero would make every «income ≤
// threshold» condition read as met. Income from abroad counts as the annual estimate counts it: included («Учитывать в
// расчётах» on, figures entered) it is in the base and the household's income; otherwise the year says it is left out.
import { article93Years } from "../irpf/family.ts";

/** The part of «IRPF»'s annual view the radar reads (`irpf.annual`). */
export type AnnualFacts = {
  status: "estimated" | "non_resident" | "unsupported";
  baseMinor: string; incomeMinor: string; expensesMinor: string;
  residence: { country: "ES" | "RU" };
  filing: { available: boolean; selected: "individual" | "joint"; individual: { baseMinor: string } };
  foreign: { state: "off" | "missing" }
    | { state: "counted"; included: boolean; complete: boolean; workNetMinor: string; baseWithMinor: string };
};

/**
 * Income from abroad in the year's figures: `none` — none known; `included` — in the figures, complete; `incomplete` —
 * in the figures, not complete (payslips or rates missing); `excluded` — known, «Учитывать в расчётах» is off;
 * `missing` — «Учитывать в расчётах» is on and its figures are not entered.
 */
export type ForeignIncome = "none" | "included" | "incomplete" | "excluded" | "missing";

/** One year as the radar sees it. `figures: null` — Ledger does not count the year; `reason` says why. */
export type RadarYear = {
  year: number;
  figures: {
    /** The general base of model 100 in the filing variant in force (with income from abroad when included), cents. */
    baseMinor: string;
    /** The owner's own base (the individual variant, with income from abroad when included): the household's income
     * adds the spouse's to it, cents. */
    ownBaseMinor: string;
    /** The activity income (turnover), cents. */
    activityIncomeMinor: string;
    foreign: ForeignIncome;
  } | null;
  reason: string | null;
  /** A year of the art. 93 regime (impatriados, model 151). */
  article93: boolean;
  taxResidence: "ES" | "RU" | null;
  jointFiling: { available: boolean; selected: "individual" | "joint" } | null;
};

function foreignOf(annual: AnnualFacts): { foreign: ForeignIncome; workNet: bigint; baseWith: string | null } {
  const row = annual.foreign;
  if (row.state !== "counted") return { foreign: row.state === "off" ? "none" : "missing", workNet: 0n, baseWith: null };
  if (!row.included) return { foreign: "excluded", workNet: 0n, baseWith: null };
  return { foreign: row.complete ? "included" : "incomplete", workNet: BigInt(row.workNetMinor), baseWith: row.baseWithMinor };
}

/**
 * The year from «IRPF»'s annual view. `annual: null` — the view failed, `"timeout"` — it did not answer in time;
 * `ownData` — the year's own operations stood behind the view (not the empty figures of a year the tax target does not
 * cover); `activity` — the IRPF profile's start and end (`endsBefore`, exclusive; `null` — no profile).
 */
export function radarYear(input: { year: number; annual: AnnualFacts | null | "timeout"; ownData: boolean;
  activity: { startsOn: string; endsBefore: string | null } | null }): RadarYear {
  const { year } = input;
  const annual = input.annual === "timeout" ? null : input.annual;
  const article93 = article93Years.has(year);
  const base = { year, article93, taxResidence: annual?.residence.country ?? null,
    jointFiling: annual ? { available: annual.filing.available, selected: annual.filing.selected } : null };
  const none = (why: string): RadarYear => ({ ...base, figures: null, reason: `${year}: ${why}` });
  if (input.annual === "timeout") return none("расчёт года не ответил");
  if (!annual) return none("расчёт года не прочитан");
  if (article93) return none("особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет");
  if (annual.status === "non_resident") return none("не налоговый резидент Испании, расчёта в Ledger нет");
  if (annual.status === "unsupported") return none("шкал IRPF года в Ledger нет, расчёта нет");
  if (input.activity && input.activity.startsOn > `${year}-12-31`) return none("деятельности autónomo не было, расчёта в Ledger нет");
  if (input.activity?.endsBefore != null && input.activity.endsBefore <= `${year}-01-01`) {
    return none("деятельность autónomo прекращена до этого года, расчёта в Ledger нет");
  }
  if (!input.ownData) return none("данных года в Ledger нет");
  if (annual.incomeMinor === "0" && annual.expensesMinor === "0") return none("операций года в Ledger нет");
  const { foreign, workNet, baseWith } = foreignOf(annual);
  return { ...base, reason: null, figures: { baseMinor: baseWith ?? annual.baseMinor,
    ownBaseMinor: (BigInt(annual.filing.individual.baseMinor) + workNet).toString(), activityIncomeMinor: annual.incomeMinor, foreign } };
}
