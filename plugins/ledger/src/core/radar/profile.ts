// The anonymized profile the opportunity researcher sees — and the one Ledger matches conditions against, so the owner
// and the agent read the same. Built from the owner's questionnaire, the family questionnaire of «IRPF» and the figures
// Ledger already counted. Only ranges and marks: no name, NIF, address, account number, client or exact sum. A range is
// `[from, to)`: money in EUR cents by 5 000 € (rent by 250 €, fees by 1 000 €), ages by 5 years, years by 5.
import type { FamilyStatus } from "../irpf/family.ts";
import type { OpportunityTopic } from "./opportunity.ts";
import type { RadarYear } from "./years.ts";
import { provinceLabels, safePlaceName, type Ccaa, type Province, type Questionnaire, type StudyLevel } from "./questionnaire.ts";

export type Range = { from: number; to: number };

export type VatRegime = "general" | "cash" | "simplified" | "group";
/** The figures of the calculations the profile reads (a narrow port: the adapter fills it from «IRPF», «Кешфлоу» and
 * «Налоговое планирование»). */
export type RadarCalculations = {
  /** The activity by the IRPF profile: its start and method; `null` — no profile, autónomo unknown. */
  activity: { startsOn: string; method: "normal" | "simplified" } | null;
  /** The VAT regime of the profile in force today; `null` — none or several. */
  vatRegime: VatRegime | null;
  /** The year before today's (scholarships and many subsidies look at it) and today's year. */
  previous: RadarYear; current: RadarYear;
};

type Person = { age: Range | null; citizenship: "eu" | "non_eu" | null; residence: "none" | "eu_registration" | "temporary" | "long_term" | null };
/** One year's income in the profile. Ranges only where Ledger counted the year or the owner gave the household's income;
 * otherwise `null` and `missing` says why. */
export type YearIncome = {
  year: number;
  /** `estimate` — the year is not over: Ledger's figures to date. */
  state: "complete" | "estimate";
  /** `ledger` — the owner's base plus the spouse's income of the family questionnaire; `owner` — the owner's word. */
  householdIncome: (Range & { source: "ledger" | "owner" }) | null;
  irpfBase: Range | null;
  turnover: Range | null;
  /** Why Ledger has no figures of the year; `null` — counted. */
  missing: string | null;
  /** Income from abroad is known and not included in the figures (no sums). */
  foreignNotIncluded: boolean;
};
export type AgentProfile = {
  year: number;
  region: Ccaa | null;
  province: { code: Province; name: string } | null;
  /** The owner set a municipality (its name stays in Ledger unless the owner shares it). */
  municipalitySet: boolean;
  /** Only when the owner chose to share it, and only a clean place name. */
  municipality: string | null;
  /** `familyQuestionnaire: false` — the family questionnaire of «IRPF» is not filled: children and marriage unknown. */
  household: { members: number; married: boolean; children: { age: Range }[]; otherMembers: number; familyQuestionnaire: boolean };
  /** The income of the previous and of today's year, each with its own source. */
  income: { previous: YearIncome; current: YearIncome };
  /** Today's status; `previousYear` — the previous year's, only when it differs. */
  owner: Person & { autonomo: boolean | null; autonomoSince: number | null; irpfMethod: "normal" | "simplified" | null; vatRegime: VatRegime | null;
    taxResidence: "ES" | "RU" | null;
    previousYear: { year: number; autonomo: boolean | null; regime: "ordinary" | "article93"; taxResidence: "ES" | "RU" | null } | null };
  spouse: Person | null;
  /** Today's year's filing. */
  jointFiling: { year: number; available: boolean; selected: "individual" | "joint" } | null;
  housing: { tenure: "rent" | "own" | "other"; contractYears: Range | null; monthlyRent: Range | null } | null;
  studies: { who: "owner" | "spouse" | `child ${number}`; institution: "public" | "private"; region: Ccaa | null; level: StudyLevel; since: string;
    feeYear: Range | null }[];
  topics: OpportunityTopic[];
};

const euro = 100;
/** The bucket of `step` holding the value: 24 666,66 € by 5 000 € → [20 000, 25 000) €, in cents. */
function bucket(value: bigint, step: number): Range {
  const size = BigInt(step);
  const from = (value < 0n ? -(((-value) + size - 1n) / size) : value / size) * size;
  return { from: Number(from), to: Number(from + size) };
}
const money = (minor: string | null, stepEuro: number) => minor === null ? null : bucket(BigInt(minor), stepEuro * euro);
const years = (value: number) => bucket(BigInt(value), 5);
/** From a birth year the age this year is one of two (before or after the birthday): the range covers both. */
const age = (birthYear: number | null, year: number): Range | null => {
  if (birthYear === null) return null;
  const [younger, older] = possibleAges(birthYear, year);
  return { from: years(younger).from, to: years(older).to };
};
export const possibleAges = (birthYear: number, year: number): [number, number] => [year - birthYear - 1, year - birthYear];

/** The owner's own facts Ledger matches with where the agent's ranges cannot decide: both possible ages, the municipality. */
export type MatchFacts = { ages: { owner: [number, number] | null; spouse: [number, number] | null }; municipality: string | null };
export function matchFacts(form: Questionnaire, family: FamilyStatus | null, today: string): MatchFacts {
  const year = Number(today.slice(0, 4));
  const married = family?.marriedOn != null && family.marriedOn <= today;
  const of = (birthYear: number | null) => birthYear === null ? null : possibleAges(birthYear, year);
  return { ages: { owner: of(form.owner.birthYear), spouse: married ? of(form.spouse.birthYear) : null }, municipality: form.municipality };
}
const person = (value: Questionnaire["owner"], year: number): Person =>
  ({ age: age(value.birthYear, year), citizenship: value.citizenship, residence: value.residence });

/** A year's income: Ledger's figures where it counted the year, else the owner's word for that year, else nothing. */
function yearIncome(row: RadarYear, today: string, family: FamilyStatus | null, owned: Questionnaire["income"]): YearIncome {
  const state = today > `${row.year}-12-31` ? "complete" as const : "estimate" as const;
  const marriedThen = family?.marriedOn != null && family.marriedOn <= `${row.year}-12-31`;
  if (row.figures) {
    const household = BigInt(row.figures.ownBaseMinor) + (marriedThen ? BigInt(family?.spouseIncomeMinor ?? "0") : 0n);
    return { year: row.year, state, householdIncome: { ...bucket(household, 5000 * euro), source: "ledger" },
      irpfBase: money(row.figures.baseMinor, 5000), turnover: money(row.figures.activityIncomeMinor, 5000), missing: null,
      foreignNotIncluded: row.figures.foreignNotIncluded };
  }
  const own = owned !== null && owned.year === row.year ? { ...bucket(BigInt(owned.minor), 5000 * euro), source: "owner" as const } : null;
  return { year: row.year, state, householdIncome: own, irpfBase: null, turnover: null, missing: row.reason, foreignNotIncluded: false };
}

export function agentProfile(input: { questionnaire: Questionnaire; family: FamilyStatus | null; calculations: RadarCalculations;
  /** The rent a month from the chosen regular payment; `null` — the typed one. */
  rentMonthlyMinor: string | null; today: string }): AgentProfile {
  const { questionnaire: form, family, calculations } = input;
  const { activity, previous, current } = calculations;
  const year = Number(input.today.slice(0, 4));
  const married = family?.marriedOn != null && family.marriedOn <= input.today;
  const children = (family?.children ?? []).map(child => ({ age: age(child.birthYear, year)! }));
  const rent = input.rentMonthlyMinor ?? form.housing.monthlyMinor;
  const housing = form.housing.tenure === null ? null : {
    tenure: form.housing.tenure,
    contractYears: form.housing.tenure === "rent" && form.housing.contractYear !== null ? years(form.housing.contractYear) : null,
    monthlyRent: form.housing.tenure === "rent" ? money(rent, 250) : null,
  };
  const studies = form.studies.flatMap(row => {
    if (row.who === "spouse" && !married) return [];
    if (row.who === "child" && (row.child === null || row.child >= children.length)) return [];
    return [{ who: row.who === "child" ? `child ${row.child! + 1}` as const : row.who, institution: row.institution, region: row.region,
      level: row.level, since: `${row.since}/${row.since + 1}`, feeYear: money(row.feeMinor, 1000) }];
  });
  // Autónomo today and in the previous year by the start of the activity; only the year of the start reaches the agent.
  const autonomo = activity ? activity.startsOn <= input.today : null;
  const before = { year: previous.year, autonomo: activity ? activity.startsOn <= `${previous.year}-12-31` : null,
    regime: previous.article93 ? "article93" as const : "ordinary" as const, taxResidence: previous.taxResidence };
  const differs = before.autonomo !== autonomo || before.regime !== (current.article93 ? "article93" : "ordinary") || before.taxResidence !== current.taxResidence;
  return {
    year, region: form.region,
    province: form.province ? { code: form.province, name: provinceLabels[form.province] } : null,
    municipalitySet: form.municipality !== null, municipality: form.shareMunicipality ? safePlaceName(form.municipality) : null,
    household: { members: 1 + (married ? 1 : 0) + children.length + form.otherMembers, married, children, otherMembers: form.otherMembers,
      familyQuestionnaire: family !== null },
    income: { previous: yearIncome(previous, input.today, family, form.income), current: yearIncome(current, input.today, family, form.income) },
    owner: { ...person(form.owner, year), autonomo, autonomoSince: autonomo ? Number(activity!.startsOn.slice(0, 4)) : null,
      irpfMethod: autonomo ? activity!.method : null, vatRegime: calculations.vatRegime, taxResidence: current.taxResidence,
      previousYear: differs ? before : null },
    spouse: married ? person(form.spouse, year) : null,
    jointFiling: current.jointFiling ? { year: current.year, ...current.jointFiling } : null,
    housing, studies, topics: form.topics,
  };
}
