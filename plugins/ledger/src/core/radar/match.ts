// Matching an opportunity's conditions against the anonymized profile — the same ranges the agent saw. A range decides a
// threshold only when it lies wholly on one side: «20 000–25 000 € ≤ 25 293 €» is met, «25 000–30 000 €» crosses it and
// says so, never «met». A fact the profile lacks is named, so the owner knows what to fill in.
import type { Condition } from "./opportunity.ts";
import type { AgentProfile, Range } from "./profile.ts";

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

/** A range against a threshold: `[from, to)`, whole units. */
function threshold(range: Range | null | undefined, op: Condition["op"], value: number, label: string): ConditionMatch {
  if (!range) return unknown(label);
  const last = range.to - 1;
  if (op === "lte") return last <= value ? met : range.from > value ? unmet : unknown(`${label}: диапазон пересекает порог`);
  return range.from >= value ? met : last < value ? unmet : unknown(`${label}: диапазон пересекает порог`);
}
const count = (actual: number, op: Condition["op"], value: number) => whether(op === "lte" ? actual <= value : op === "gte" ? actual >= value : actual === value);

const whose = { owner: "владельца", spouse: "супруга(и)", student: "учащегося" } as const;

function personOf(profile: AgentProfile, who: Condition["who"]) {
  if (who === "spouse") return profile.spouse;
  if (who === "student") {
    const study = profile.studies[0];
    return study?.who === "owner" ? profile.owner : study?.who === "spouse" ? profile.spouse : null;
  }
  return profile.owner;
}

function one(row: Condition, profile: AgentProfile): ConditionMatch {
  const number = Number(row.value);
  const who = row.who ?? "owner";
  switch (row.fact) {
    case "household_income":
      if (row.members !== null && row.members !== profile.household.members) {
        return unknown(`порог дан для семьи из ${row.members}, в профиле ${profile.household.members}`);
      }
      return threshold(profile.householdIncome, row.op, number, "доход семьи");
    case "irpf_base": return threshold(profile.owner.irpfBase, row.op, number, "база IRPF");
    case "turnover": return threshold(profile.owner.turnover, row.op, number, "оборот");
    case "rent_monthly": return threshold(profile.housing?.monthlyRent, row.op, number, "платёж за аренду");
    case "rent_contract_year": return threshold(profile.housing?.contractYears, row.op, number, "год договора аренды");
    case "age": {
      const person = personOf(profile, row.who);
      return threshold(person?.age, row.op, number, `возраст ${whose[who]}`);
    }
    case "children": return count(profile.household.children.length, row.op, number);
    case "region": return profile.region === null ? unknown("CCAA") : whether(profile.region === row.value);
    case "municipality": return profile.municipality === null ? unknown("муниципалитет")
      : whether(profile.municipality.toLocaleLowerCase("es") === row.value.toLocaleLowerCase("es"));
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
    case "autonomo": return profile.owner.autonomo === null ? unknown("доход деятельности") : whether(profile.owner.autonomo === (row.value === "yes"));
    case "joint_filing": return profile.jointFiling === null ? unknown("общая подача") : whether(profile.jointFiling.available === (row.value === "yes"));
    case "other": return unknown("условие не проверяется по профилю — проверьте сами");
  }
}

export function matchConditions(conditions: readonly Condition[], profile: AgentProfile): ConditionMatch[] {
  return conditions.map(row => one(row, profile));
}

/** Unmet when any is, unknown when any is, met otherwise. */
export function overallMatch(rows: readonly ConditionMatch[]): ConditionStatus {
  if (rows.some(row => row.status === "unmet")) return "unmet";
  return rows.some(row => row.status === "unknown") ? "unknown" : "met";
}
