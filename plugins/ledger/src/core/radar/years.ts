// Which years Ledger really counts for «Фискальный радар»: a year's income, base and turnover reach the profile only when
// Ledger estimated that year from its own operations under the ordinary regime. A year of the art. 93 regime (model 151),
// a year without scales or without the year's data, a year abroad, before the activity or without operations — no figures and the reason in
// words, never a zero: a zero would make every «income ≤ threshold» condition read as met.
import { article93Years } from "../irpf/family.ts";

/** The part of «IRPF»'s annual view the radar reads (`irpf.annual`). */
export type AnnualFacts = {
  status: "estimated" | "non_resident" | "unsupported";
  baseMinor: string; incomeMinor: string; expensesMinor: string;
  residence: { country: "ES" | "RU" };
  filing: { available: boolean; selected: "individual" | "joint"; individual: { baseMinor: string } };
  foreign: { state: "off" | "missing" } | { state: "counted"; included: boolean };
};

/** One year as the radar sees it. `figures: null` — Ledger does not count the year; `reason` says why. */
export type RadarYear = {
  year: number;
  figures: {
    /** The general base of model 100 in the filing variant in force, cents. */
    baseMinor: string;
    /** The owner's own base (the individual variant): the household's income adds the spouse's to it, cents. */
    ownBaseMinor: string;
    /** The activity income (turnover), cents. */
    activityIncomeMinor: string;
    /** Income from abroad is known and «Учитывать в расчётах» is off: the figures leave it out. */
    foreignNotIncluded: boolean;
  } | null;
  reason: string | null;
  /** A year of the art. 93 regime (impatriados, model 151). */
  article93: boolean;
  taxResidence: "ES" | "RU" | null;
  jointFiling: { available: boolean; selected: "individual" | "joint" } | null;
};

/**
 * The year from «IRPF»'s annual view. `annual: null` — the view did not read; `ownData` — the year's own operations
 * stood behind the view (not the empty figures of a year the tax target does not cover); `activityStartsOn` — the start
 * of the activity by the IRPF profile (`null` — no profile).
 */
export function radarYear(input: { year: number; annual: AnnualFacts | null; ownData: boolean; activityStartsOn: string | null }): RadarYear {
  const { year, annual } = input;
  const article93 = article93Years.has(year);
  const base = { year, article93, taxResidence: annual?.residence.country ?? null,
    jointFiling: annual ? { available: annual.filing.available, selected: annual.filing.selected } : null };
  const none = (why: string): RadarYear => ({ ...base, figures: null, reason: `${year}: ${why}` });
  if (!annual) return none("расчёт года не прочитан");
  if (article93) return none("особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет");
  if (annual.status === "non_resident") return none("не налоговый резидент Испании, расчёта в Ledger нет");
  if (annual.status === "unsupported") return none("шкал IRPF года в Ledger нет, расчёта нет");
  if (input.activityStartsOn !== null && input.activityStartsOn > `${year}-12-31`) return none("деятельности autónomo не было, расчёта в Ledger нет");
  if (!input.ownData) return none("данных года в Ledger нет");
  if (annual.incomeMinor === "0" && annual.expensesMinor === "0") return none("операций года в Ledger нет");
  return { ...base, reason: null, figures: { baseMinor: annual.baseMinor, ownBaseMinor: annual.filing.individual.baseMinor,
    activityIncomeMinor: annual.incomeMinor, foreignNotIncluded: annual.foreign.state === "counted" && !annual.foreign.included } };
}
