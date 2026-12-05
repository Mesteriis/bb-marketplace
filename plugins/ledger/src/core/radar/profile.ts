// The anonymized profile the opportunity researcher sees — and the one Ledger matches conditions against, so the owner
// and the agent read the same. Built from the owner's questionnaire, the family questionnaire of «IRPF» and the figures
// Ledger already counted. Only ranges and marks: no name, NIF, address, account number, client or exact sum. A range is
// `[from, to)`: money in EUR cents by 5 000 € (rent by 250 €, fees by 1 000 €), ages by 5 years, years by 5.
import type { FamilyStatus } from "../irpf/family.ts";
import type { OpportunityTopic } from "./opportunity.ts";
import { provinceLabels, safePlaceName, type Ccaa, type Province, type Questionnaire, type StudyLevel } from "./questionnaire.ts";

export type Range = { from: number; to: number };

/** The figures of the calculations the profile reads (a narrow port: the adapter fills it from «IRPF» and «Кешфлоу»). */
export type RadarCalculations = {
  /** The last whole year the figures are of. */
  year: number;
  irpfMethod: "normal" | "simplified" | null;
  /** The general base of model 100 of `year`, cents. */
  baseMinor: string | null;
  /** The activity income (turnover) of `year`, cents. */
  activityIncomeMinor: string | null;
  vatRegime: "general" | null;
  taxResidence: "ES" | "RU" | null;
  jointFiling: { available: boolean; selected: "individual" | "joint" } | null;
};

type Person = { age: Range | null; citizenship: "eu" | "non_eu" | null; residence: "none" | "eu_registration" | "temporary" | "long_term" | null };
export type AgentProfile = {
  year: number;
  incomeYear: number;
  region: Ccaa | null;
  province: { code: Province; name: string } | null;
  /** The owner set a municipality (its name stays in Ledger unless the owner shares it). */
  municipalitySet: boolean;
  /** Only when the owner chose to share it, and only a clean place name. */
  municipality: string | null;
  /** `familyQuestionnaire: false` — the family questionnaire of «IRPF» is not filled: children and marriage unknown. */
  household: { members: number; married: boolean; children: { age: Range }[]; otherMembers: number; familyQuestionnaire: boolean };
  householdIncome: (Range & { year: number }) | null;
  owner: Person & { autonomo: boolean | null; irpfMethod: RadarCalculations["irpfMethod"]; irpfBase: Range | null; turnover: Range | null;
    vatRegime: RadarCalculations["vatRegime"]; taxResidence: RadarCalculations["taxResidence"] };
  spouse: Person | null;
  jointFiling: RadarCalculations["jointFiling"];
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

export function agentProfile(input: { questionnaire: Questionnaire; family: FamilyStatus | null; calculations: RadarCalculations;
  /** The rent a month from the chosen regular payment; `null` — the typed one. */
  rentMonthlyMinor: string | null; today: string }): AgentProfile {
  const { questionnaire: form, family, calculations } = input;
  const year = Number(input.today.slice(0, 4));
  const married = family?.marriedOn != null && family.marriedOn <= input.today;
  const children = (family?.children ?? []).map(child => ({ age: age(child.birthYear, year)! }));
  const income = calculations.baseMinor === null ? null
    : BigInt(calculations.baseMinor) + (married ? BigInt(family?.spouseIncomeMinor ?? "0") : 0n);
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
  return {
    year, incomeYear: calculations.year, region: form.region,
    province: form.province ? { code: form.province, name: provinceLabels[form.province] } : null,
    municipalitySet: form.municipality !== null, municipality: form.shareMunicipality ? safePlaceName(form.municipality) : null,
    household: { members: 1 + (married ? 1 : 0) + children.length + form.otherMembers, married, children, otherMembers: form.otherMembers,
      familyQuestionnaire: family !== null },
    householdIncome: income === null ? null : { year: calculations.year, ...bucket(income, 5000 * euro) },
    owner: { ...person(form.owner, year),
      autonomo: calculations.activityIncomeMinor === null ? null : BigInt(calculations.activityIncomeMinor) > 0n,
      irpfMethod: calculations.irpfMethod, irpfBase: money(calculations.baseMinor, 5000), turnover: money(calculations.activityIncomeMinor, 5000),
      vatRegime: calculations.vatRegime, taxResidence: calculations.taxResidence },
    spouse: married ? person(form.spouse, year) : null,
    jointFiling: calculations.jointFiling,
    housing, studies, topics: form.topics,
  };
}
