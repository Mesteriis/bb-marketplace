// Words of the opportunities and the profile of «Фискальный радар» (R2).
import type { AgentProfileView, OpportunityView } from "../../core/radar/opportunity-contract.ts";
import type { Opportunity, OpportunityKind, OpportunityTopic } from "../../core/radar/opportunity.ts";
import { ccaaLabels, type Ccaa, type Questionnaire } from "../../core/radar/questionnaire.ts";
import { formatDay } from "../kit/dates.ts";

export const kindLabels: Record<OpportunityKind, string> = { deduction_state: "вычет IRPF (государственный)", deduction_regional: "вычет IRPF (Каталония/CCAA)",
  subsidy: "субсидия", scholarship: "стипендия", support_program: "программа поддержки", contribution_relief: "льгота по взносам" };
export const opportunityTopicLabels: Record<OpportunityTopic, string> = { deduction: "Вычеты", subsidy: "Субсидии", housing: "Жильё", family: "Семья",
  education: "Учёба", autonomo: "Autónomo", eu: "Программы ЕС" };
export const beneficiaryLabels = { owner: "владельцу", spouse: "супруге(у)", family: "семье" } as const;
export const levelLabels = { school: "школа", vocational: "профобразование (FP)", bachelor: "бакалавриат (grado)", master: "магистратура",
  doctorate: "докторантура", other: "другое" } as const;
export const residenceLabels = { none: "нет резидентства", eu_registration: "регистрация гражданина ЕС", temporary: "временное (TIE)",
  long_term: "долгосрочное (TIE)" } as const;
export const tenureLabels = { rent: "аренда", own: "собственность", other: "другое" } as const;

const nb = " ";
const euros = (cents: number) => `${Math.round(cents / 100).toLocaleString("ru-RU").replace(/\s/gu, nb)}`;
/** «20 000–25 000 €» for money ranges in cents; «40–44» for years and ages. */
export const moneyRange = (range: { from: number; to: number }) => `${euros(range.from)}–${euros(range.to)}${nb}€`;
export const yearRange = (range: { from: number; to: number }) => `${range.from}–${range.to - 1}`;

/** «с 15.09.2026 по 30.10.2026», «до 30.10.2026», «сроки не указаны». */
export function windowText(window: Opportunity["window"]) {
  if (window.from && window.until) return `с ${formatDay(window.from)} по ${formatDay(window.until)}`;
  if (window.until) return `до ${formatDay(window.until)}`;
  if (window.from) return `с ${formatDay(window.from)}, без срока окончания`;
  return "сроки не указаны";
}

export const matchLabels = { met: "выполнено", unmet: "не выполнено", unknown: "нет данных" } as const;
export const matchMarks = { met: "✓", unmet: "✕", unknown: "?" } as const;
/** The whole match in words. */
export const matchSummary = { met: "Все условия выполнены по профилю", unmet: "Есть невыполненное условие", unknown: "Не хватает данных для части условий" } as const;

export const placeText = { queue: "в очереди", in_progress: "в работе", missed: "срок прошёл", decided: "решено" } as const;
export const stateText = { verified: "в очереди", in_progress: "в работе", dismissed: "не подходит", snoozed: "отложено", filed: "подано" } as const;

/** The next window of a missed opportunity, in words. */
export const nextText = (next: OpportunityView["next"]) => next
  ? `Следующее окно: ${windowText({ from: next.from, until: next.until })}${next.opportunityId ? " — уже найдено" : ""}`
  : "Следующее окно неизвестно";

const region = (code: string | null) => code === null ? "не указан" : ccaaLabels[code as Ccaa] ?? code;
const person = (value: AgentProfileView["owner"] | NonNullable<AgentProfileView["spouse"]>) => [
  value.age ? `возраст ${yearRange(value.age)}` : "возраст не указан",
  value.citizenship === null ? "гражданство не указано" : value.citizenship === "eu" ? "гражданство ЕС" : "гражданство не ЕС",
  value.residence === null ? "резидентство не указано" : residenceLabels[value.residence],
].join(", ");

/** The profile the agent sees, line by line, in the owner's words. */
export function profileLines(profile: AgentProfileView): [string, string][] {
  const { household, owner, housing } = profile;
  return [
    ["Регион", `${region(profile.region)}${profile.province ? `, провинция ${profile.province.name}` : ""}${profile.municipality
      ? `, ${profile.municipality}` : profile.municipalitySet ? ", муниципалитет задан (название не передаётся)" : ""}`],
    ["Домохозяйство", `${household.members} чел.${household.married ? ", в браке" : ""}${household.children.length
      ? `, дети: ${household.children.map(child => yearRange(child.age)).join(", ")} лет` : ""}${household.otherMembers ? `, другие: ${household.otherMembers}` : ""}`],
    ["Доход семьи", profile.householdIncome ? `${moneyRange(profile.householdIncome)} за ${profile.householdIncome.year}` : "не посчитан"],
    ["Владелец", person(owner)],
    ["Деятельность", [owner.autonomo === null ? "доход деятельности не посчитан" : owner.autonomo ? "autónomo" : "без дохода деятельности",
      owner.irpfMethod ? `IRPF: ${owner.irpfMethod === "simplified" ? "упрощённая прямая оценка" : "нормальная прямая оценка"}` : null,
      owner.irpfBase ? `база ${moneyRange(owner.irpfBase)}` : null, owner.turnover ? `оборот ${moneyRange(owner.turnover)}` : null,
      owner.vatRegime ? "IVA: общий режим" : null, owner.taxResidence ? `резидент ${owner.taxResidence === "ES" ? "Испании" : "России"}` : null]
      .filter(Boolean).join(", ")],
    ["Супруг(а)", profile.spouse ? person(profile.spouse) : "нет по анкете семьи"],
    ["Общая подача", profile.jointFiling ? profile.jointFiling.available ? "доступна" : "недоступна" : "не посчитана"],
    ["Жильё", housing ? [tenureLabels[housing.tenure], housing.contractYears ? `договор ${yearRange(housing.contractYears)}` : null,
      housing.monthlyRent ? `${moneyRange(housing.monthlyRent)} в месяц` : null].filter(Boolean).join(", ") : "не указано"],
    ["Учёба", profile.studies.length ? profile.studies.map(row => `${row.who === "owner" ? "владелец" : row.who === "spouse" ? "супруг(а)"
      : `ребёнок ${row.who.slice(6)}`}: ${row.institution === "public" ? "государственный" : "частный"} вуз, ${region(row.region)}, ${
      levelLabels[row.level as keyof typeof levelLabels] ?? row.level}, с ${row.since}${row.feeYear ? `, ${moneyRange(row.feeYear)} в год` : ""}`).join("; ") : "нет"],
    ["Темы", profile.topics.length ? profile.topics.map(topic => opportunityTopicLabels[topic as OpportunityTopic] ?? topic).join(", ") : "все"],
  ];
}

/** «1 137,00» or «1137» → cents; empty → null. */
export function centsOf(text: string, label: string): string | null {
  const value = text.trim().replace(/\s/gu, "");
  if (!value) return null;
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/u.exec(value);
  if (!match) throw new Error(`${label}: сумма в евро, например 1137,50.`);
  return String(Number(match[1]) * 100 + Number((match[2] ?? "0").padEnd(2, "0")));
}
export const eurosText = (minor: string | null) => minor === null ? "" : `${minor.slice(0, -2) || "0"},${minor.slice(-2).padStart(2, "0")}`;
export function yearOf(text: string, label: string): number | null {
  const value = text.trim();
  if (!value) return null;
  if (!/^\d{4}$/u.test(value) || Number(value) < 1900 || Number(value) > 2100) throw new Error(`${label}: год из четырёх цифр.`);
  return Number(value);
}

export type QuestionnaireDraft = Questionnaire;
