// Matching an opportunity's conditions against the anonymized profile — the same ranges the agent saw. A range decides a
// threshold only when it lies wholly on one side: «20 000–25 000 € ≤ 25 293 €» is met, «25 000–30 000 €» crosses it and
// says so, never «met». A fact the profile lacks is named, so the owner knows what to fill in.
import type { Condition } from "./opportunity.ts";
import type { AgentProfile, MatchFacts, Money, YearIncome } from "./profile.ts";

export type ConditionStatus = "met" | "unmet" | "unknown";
export type ConditionMatch = { status: ConditionStatus; missing: string | null };

const met: ConditionMatch = { status: "met", missing: null };
const unmet: ConditionMatch = { status: "unmet", missing: null };
const unknown = (missing: string): ConditionMatch => ({ status: "unknown", missing });
const whether = (yes: boolean) => yes ? met : unmet;

/** The forms a condition of each fact may take; anything else is refused by the researcher's tool. */
export const conditionForms: Record<Condition["fact"], { ops: readonly Condition["op"][]; value: RegExp; hint: string }> = {
  household_income: { ops: ["lte", "gte"], value: /^\d{1,12}$/u, hint: "евроценты строкой" },
  irpf_base: { ops: ["lte", "gte"], value: /^\d{1,12}$/u, hint: "евроценты строкой" },
  turnover: { ops: ["lte", "gte"], value: /^\d{1,12}$/u, hint: "евроценты строкой" },
  rent_monthly: { ops: ["lte", "gte"], value: /^\d{1,12}$/u, hint: "евроценты строкой" },
  age: { ops: ["lte", "gte"], value: /^\d{1,3}$/u, hint: "полных лет" },
  rent_contract_year: { ops: ["lte", "gte"], value: /^\d{4}$/u, hint: "год" },
  children: { ops: ["lte", "gte"], value: /^\d{1,2}$/u, hint: "число детей" },
  region: { ops: ["eq"], value: /^[A-Z]{2}$/u, hint: "код CCAA (CT, MD…)" },
  municipality: { ops: ["eq"], value: /^.{1,80}$/u, hint: "название муниципалитета" },
  housing: { ops: ["eq"], value: /^(rent|own)$/u, hint: "rent | own" },
  study_institution: { ops: ["eq"], value: /^(public|private)$/u, hint: "public | private" },
  study_level: { ops: ["eq"], value: /^(school|vocational|bachelor|master|doctorate|other)$/u, hint: "school | vocational | bachelor | master | doctorate | other" },
  citizenship: { ops: ["eq"], value: /^(eu|non_eu)$/u, hint: "eu | non_eu" },
  legal_residence: { ops: ["eq"], value: /^yes$/u, hint: "yes" },
  autonomo: { ops: ["eq"], value: /^(yes|no)$/u, hint: "yes | no" },
  joint_filing: { ops: ["eq"], value: /^(yes|no)$/u, hint: "yes | no" },
  other: { ops: ["lte", "gte", "eq"], value: /^.{1,80}$/u, hint: "любое" },
};

/** Why a condition cannot be read, or `null`. */
export function conditionError(row: Condition, index: number) {
  const form = conditionForms[row.fact];
  if (form.ops.includes(row.op) && form.value.test(row.value)) return null;
  return `Условие №${index + 1} (${row.fact}): допустимо ${form.ops.join(" | ")}, значение — ${form.hint}.`;
}

/** A range against a threshold: `[from, to)`, whole units; `from: null` — anything below `to`. */
function threshold(range: Money | null | undefined, op: Condition["op"], value: number, label: string): ConditionMatch {
  if (!range) return unknown(label);
  const last = range.to - 1;
  const crossing = unknown(`${label}: диапазон пересекает порог`);
  if (op === "lte") return last <= value ? met : range.from !== null && range.from > value ? unmet : crossing;
  return range.from !== null && range.from >= value ? met : last < value ? unmet : crossing;
}
const count = (actual: number, op: Condition["op"], value: number) => whether(op === "lte" ? actual <= value : op === "gte" ? actual >= value : actual === value);

const incomeLabels = { household_income: "доход семьи", irpf_base: "база IRPF", turnover: "оборот" } as const;

/** A threshold of income checks the year the condition names: a year without figures, foreign income left out or a
 * year not over (an estimate to date) is no data — never «met» on a missing or partial figure. */
function income(row: Condition & { fact: keyof typeof incomeLabels }, profile: AgentProfile): ConditionMatch {
  const label = incomeLabels[row.fact];
  if (row.incomeYear === null) return unknown("не указан год дохода");
  const { previous, current } = profile.income;
  const year: YearIncome | undefined = [previous, current].find(item => item.year === row.incomeYear);
  if (!year) return unknown(`доход за ${row.incomeYear} год: в профиле только ${previous.year} и ${current.year}`);
  const range = row.fact === "household_income" ? year.householdIncome : row.fact === "irpf_base" ? year.irpfBase : year.turnover;
  if (!range) {
    return unknown(row.fact === "household_income" ? `доход семьи за ${year.year} год введите в анкете` : `${label} за ${year.year} год: ${year.missing ?? "нет расчёта"}`);
  }
  const gap = incomeGap(row.fact, year, profile);
  if (gap) return unknown(gap);
  const result = threshold(range, row.op, Number(row.value), label);
  // The owner's word beside Ledger's figure: a threshold decides only when both lie on the same side of it.
  if (row.fact === "household_income" && year.ownerFigure && result.status !== "unknown") {
    const word = threshold(year.ownerFigure, row.op, Number(row.value), label);
    if (word.status !== result.status) return unknown("анкета и расчёт Ledger расходятся относительно порога");
  }
  // To date only the turnover cannot fall: «at least» on it holds; anything else waits for the year's end.
  const settled = row.fact === "turnover" && row.op === "gte";
  return year.state === "estimate" && result.status === "met" && !settled ? unknown(`${label} за ${year.year} год — оценка: год не завершён`) : result;
}

/**
 * What of the year's income is not known, for a fact: a threshold is «met» only when every part of the income is known —
 * Ledger's own figures, income from abroad absent or included with its figures, the spouse's income (the family
 * questionnaire) and no disagreement between the owner's word and Ledger. The turnover is the activity's alone.
 */
export function incomeGap(fact: keyof typeof incomeLabels, year: YearIncome, profile: AgentProfile): string | null {
  if (fact === "turnover") return null;
  const fromLedger = fact !== "household_income" || year.householdIncome?.source === "ledger";
  if (!fromLedger) return null;
  if (year.foreign === "excluded" || year.foreign === "missing") return "зарубежный доход не учтён";
  if (year.foreign === "incomplete") return "зарубежный доход учтён не полностью";
  if (year.discrepancy) return "расхождение анкеты и расчёта";
  if (fact === "household_income" && !profile.household.familyQuestionnaire) return "доход супруга(и) неизвестен: анкета семьи в «IRPF»";
  return null;
}

const whose = { owner: "владельца", spouse: "супруга(и)", student: "учащегося" } as const;

function personOf(profile: AgentProfile, who: Condition["who"]) {
  if (who === "spouse") return profile.spouse;
  if (who === "student") {
    const study = profile.studies[0];
    return study?.who === "owner" ? profile.owner : study?.who === "spouse" ? profile.spouse : null;
  }
  return profile.owner;
}

/** Lowercase, no diacritics, single spaces, words only. */
const placeKey = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The same name — met; one is a part of the other word by word — no data (which municipality?); otherwise unmet. */
function municipality(own: string, wanted: string): ConditionMatch {
  const a = placeKey(own);
  const b = placeKey(wanted);
  if (a === b) return met;
  return ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `) ? unknown("уточните муниципалитет") : unmet;
}

/** Both possible ages this year decide, or the birthday is needed. */
function exactAge(ages: [number, number], op: Condition["op"], value: number): ConditionMatch {
  const fits = ages.map(item => op === "lte" ? item <= value : item >= value);
  return fits.every(Boolean) ? met : fits.some(Boolean) ? unknown("нужен день рождения") : unmet;
}

function one(row: Condition, profile: AgentProfile, facts: MatchFacts | null): ConditionMatch {
  const number = Number(row.value);
  const who = row.who ?? "owner";
  switch (row.fact) {
    case "household_income":
      if (row.members !== null && row.members !== profile.household.members) {
        return unknown(`порог дан для семьи из ${row.members}, в профиле ${profile.household.members}`);
      }
      return income({ ...row, fact: row.fact }, profile);
    case "irpf_base":
    case "turnover": return income({ ...row, fact: row.fact }, profile);
    case "rent_monthly": return threshold(profile.housing?.monthlyRent, row.op, number, "платёж за аренду");
    case "rent_contract_year": return threshold(profile.housing?.contractYears, row.op, number, "год договора аренды");
    case "age": {
      const ages = facts && (row.who === "spouse" ? facts.ages.spouse : row.who === null || row.who === "owner" ? facts.ages.owner : null);
      if (ages) return exactAge(ages, row.op, number);
      const person = personOf(profile, row.who);
      return threshold(person?.age, row.op, number, `возраст ${whose[who]}`);
    }
    case "children":
      return profile.household.familyQuestionnaire ? count(profile.household.children.length, row.op, number) : unknown("анкета семьи в «IRPF»");
    case "region": return profile.region === null ? unknown("CCAA") : whether(profile.region === row.value);
    case "municipality": {
      const own = facts?.municipality ?? profile.municipality;
      return own === null ? unknown("муниципалитет") : municipality(own, row.value);
    }
    case "housing": return profile.housing === null ? unknown("жильё") : whether(profile.housing.tenure === row.value);
    case "study_institution":
    case "study_level": {
      const studies = profile.studies.filter(study => row.who === null || row.who === "student" || study.who === row.who);
      if (!studies.length) return unknown(`учёба ${whose[who]}`);
      if (row.fact === "study_level") return whether(studies.some(study => study.level === row.value));
      const fitting = studies.filter(study => study.institution === row.value);
      if (!fitting.length) return unmet;
      if (row.region === null || fitting.some(study => study.region === row.region)) return met;
      return fitting.some(study => study.region === null) ? unknown(`CCAA вуза ${whose[who]}`) : unmet;
    }
    case "citizenship":
    case "legal_residence": {
      const person = personOf(profile, row.who);
      if (!person) return unknown(row.who === "spouse" ? "супруг(а) в анкете семьи" : `гражданство ${whose[who]}`);
      if (person.citizenship === null) return unknown(`гражданство ${whose[who]}`);
      if (row.fact === "citizenship") return whether(person.citizenship === row.value);
      if (person.residence === null) return unknown(`вид резидентства ${whose[who]}`);
      return whether(person.residence !== "none");
    }
    case "autonomo": return profile.owner.autonomo === null ? unknown("autónomo: профиль IRPF в «Налоговом планировании» не заведён") : whether(profile.owner.autonomo === (row.value === "yes"));
    case "joint_filing": return profile.jointFiling === null ? unknown("общая подача") : whether(profile.jointFiling.available === (row.value === "yes"));
    case "other": return unknown("условие не проверяется по профилю — проверьте сами");
  }
}

/** `facts` — the owner's own facts in Ledger (both possible ages, the municipality); without them only the ranges decide. */
export function matchConditions(conditions: readonly Condition[], profile: AgentProfile, facts: MatchFacts | null = null): ConditionMatch[] {
  return conditions.map(row => one(row, profile, facts));
}

/** Unmet when any is, unknown when any is, met otherwise. */
export function overallMatch(rows: readonly ConditionMatch[]): ConditionStatus {
  if (rows.some(row => row.status === "unmet")) return "unmet";
  return rows.some(row => row.status === "unknown") ? "unknown" : "met";
}

/** The whole match of an opportunity: with conditions the verifier said were left out it is never «met» (R3). */
export function opportunityMatch(row: { missingConditions: readonly string[] }, rows: readonly ConditionMatch[]): ConditionStatus {
  const whole = overallMatch(rows);
  return whole === "met" && row.missingConditions.length ? "unknown" : whole;
}
