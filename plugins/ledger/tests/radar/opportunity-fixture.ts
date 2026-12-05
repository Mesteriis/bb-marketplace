// Synthetic opportunities and profiles for «Фискальный радар» R2: no real programme, person or sum.
import type { SubmittedOpportunity } from "../../src/core/radar/opportunity.ts";
import type { AgentProfile } from "../../src/core/radar/profile.ts";
import type { Questionnaire } from "../../src/core/radar/questionnaire.ts";

export const dogc = (id: string, quote = "Llindar de renda familiar per a 2 membres: 25.293 euros (sintètic).") => ({
  url: `https://dogc.gencat.cat/ca/document-del-dogc/?documentId=${id}`, authority: "DOGC", publicationId: `DOGC-${id}`,
  publishedOn: "2026-07-01", quote });

/** The scholarship of the owner's literal test: income of a family of 2 ≤ 25 293 €, a public university of Catalonia,
 * confirmed residence; the window 15.09–30.10. */
export const scholarship = (over: Partial<SubmittedOpportunity> = {}): SubmittedOpportunity => ({
  kind: "scholarship", topic: "education", title: "Стипендия на обучение (синтетика)", summary: "Компенсация платы за учёбу в государственном вузе.",
  beneficiary: "spouse", program: "Beca Equitat (sintètica)", period: "2026/2027",
  conditions: [
    { text: "Доход семьи из 2 человек ≤ 25 293 €", fact: "household_income", op: "lte", value: "2529300", who: null, members: 2, region: null, incomeYear: 2025 },
    { text: "Государственный вуз Каталонии", fact: "study_institution", op: "eq", value: "public", who: "spouse", members: null, region: "CT", incomeYear: null },
    { text: "Резидентство подтверждено", fact: "legal_residence", op: "eq", value: "yes", who: "spouse", members: null, region: null, incomeYear: null },
  ],
  benefit: { minor: "120000", text: "До 1 200 € — плата за год по профилю (синтетика)." },
  window: { from: "2026-09-15", until: "2026-10-30" }, nextWindow: null,
  documents: ["Справка о зачислении", "Справка о доходах семьи"],
  applyUrl: "https://agaur.gencat.cat/ca/beques-i-ajuts/sintetic", sources: [dogc("900001")], continues: null, ...over,
});

/** A profile as `agentProfile` returns it: a family of two, the spouse studying at a public university of Catalonia. */
export const profile = (over: Partial<AgentProfile> = {}): AgentProfile => ({
  year: 2026, region: "CT", province: { code: "08", name: "Barcelona" }, municipalitySet: true, municipality: null,
  household: { members: 2, married: true, children: [], otherMembers: 0, familyQuestionnaire: true },
  income: {
    previous: { year: 2025, state: "complete", householdIncome: { from: 2_000_000, to: 2_500_000, source: "ledger" }, irpfBase: { from: 1_500_000, to: 2_000_000 },
      turnover: { from: 2_500_000, to: 3_000_000 }, missing: null, foreign: "none", ownerFigure: null, discrepancy: false },
    current: { year: 2026, state: "estimate", householdIncome: null, irpfBase: null, turnover: null, missing: "2026: данных года в Ledger нет",
      foreign: "none", ownerFigure: null, discrepancy: false },
  },
  owner: { age: { from: 40, to: 45 }, citizenship: "non_eu", residence: "long_term", autonomo: true, autonomoSince: 2021, autonomoEndedIn: null, irpfMethod: "simplified",
    vatRegime: "general", taxResidence: "ES", previousYear: null },
  spouse: { age: { from: 35, to: 40 }, citizenship: "eu", residence: "eu_registration" },
  jointFiling: { year: 2026, available: true, selected: "joint" },
  housing: { tenure: "rent", contractYears: { from: 2020, to: 2025 }, monthlyRent: { from: 100_000, to: 125_000 } },
  studies: [{ who: "spouse", institution: "public", region: "CT", level: "master", since: "2025/2026", feeYear: { from: 100_000, to: 200_000 } }],
  topics: ["education", "housing"], ...over,
});

export const questionnaire = (over: Partial<Questionnaire> = {}): Questionnaire => ({
  region: "CT", province: "08", municipality: "Sintètic de Mar", shareMunicipality: false,
  owner: { birthYear: 1984, citizenship: "non_eu", residence: "long_term" },
  spouse: { birthYear: 1989, citizenship: "eu", residence: "eu_registration" },
  otherMembers: 0,
  housing: { tenure: "rent", contractYear: 2021, monthlyMinor: "113700", subscriptionId: null },
  studies: [{ who: "spouse", child: null, institution: "public", region: "CT", level: "master", since: 2025, feeMinor: "154321" }],
  topics: ["education", "housing"], income: null, ...over,
});
