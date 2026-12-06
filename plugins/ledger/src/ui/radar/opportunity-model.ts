// Words of the opportunities and the profile of «Фискальный радар» (R2).
import type { AgentProfileView, OpportunityView } from "../../core/radar/opportunity-contract.ts";
import type { Opportunity, OpportunityKind, OpportunityTopic } from "../../core/radar/opportunity.ts";
import { expectedWindowText } from "../../core/radar/opportunity-window.ts";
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
export const moneyRange = (range: { from: number | null; to: number }) => range.from === null ? `ниже ${euros(range.to)}${nb}€`
  : `${euros(range.from)}–${euros(range.to)}${nb}€`;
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

/** The next window of a missed opportunity, in words; read from last year — «обычно сентябрь–октябрь 2027 (по прошлому году)». */
export const nextText = (next: OpportunityView["next"]) => next
  ? `Следующее окно: ${next.estimated ? `обычно ${expectedWindowText(next)}` : windowText({ from: next.from, until: next.until })}${
    next.opportunityId ? " — уже найдено" : ""}`
  : "Следующее окно неизвестно";

const region = (code: string | null) => code === null ? "не указан" : ccaaLabels[code as Ccaa] ?? code;
const person = (value: AgentProfileView["owner"] | NonNullable<AgentProfileView["spouse"]>) => [
  value.age ? `возраст ${yearRange(value.age)}` : "возраст не указан",
  value.citizenship === null ? "гражданство не указано" : value.citizenship === "eu" ? "гражданство ЕС" : "гражданство не ЕС",
  value.residence === null ? "резидентство не указано" : residenceLabels[value.residence],
].join(", ");

const vatLabels = { general: "IVA: общий режим", cash: "IVA: кассовый критерий", simplified: "IVA: упрощённый режим", group: "IVA: группа НДС" } as const;
const residenceCountry = (country: "ES" | "RU") => `резидент ${country === "ES" ? "Испании" : "России"}`;
/** «2025: особый режим…» → «особый режим…». */
const why = (missing: string) => missing.replace(/^\d{4}: /u, "");

const foreignText = { none: null, included: "с зарубежным доходом", incomplete: "зарубежный доход учтён не полностью",
  excluded: "есть зарубежный доход, в расчёт не включён", missing: "зарубежный доход включён, но его цифры не введены" } as const;

/** A line of the profile: what the agent sees and where it comes from (Ledger's calculation of a year, a questionnaire,
 * nothing), so the owner sees the gaps before a search. */
export type ProfileLine = { label: string; text: string; source: string };

function yearLine(row: AgentProfileView["income"]["previous"]): ProfileLine {
  const household = row.householdIncome;
  const parts = [
    household ? `семья ${moneyRange(household)}${household.source === "owner" ? " (со слов владельца)" : ""}` : null,
    row.irpfBase ? `база IRPF ${moneyRange(row.irpfBase)}` : null,
    row.turnover ? `оборот ${moneyRange(row.turnover)}` : null,
    row.missing ? `${household ? "расчёта Ledger нет" : "нет данных"} — ${why(row.missing)}` : null,
    foreignText[row.foreign],
    row.ownerFigure && household ? `в анкете указано ${moneyRange(row.ownerFigure)}, Ledger считает ${moneyRange(household)} — используется расчёт Ledger${
      row.discrepancy ? " (расхождение больше 5 000 €: условия по доходу — нет данных)" : ""}` : null,
    row.missing === null && row.state === "estimate" ? "оценка на сегодня, год не завершён" : null,
  ].filter(Boolean);
  const source = household?.source === "owner" ? "анкета" : row.missing === null ? `расчёт Ledger за ${row.year}` : "нет данных";
  return { label: `Доход за ${row.year}`, text: parts.join(", "), source };
}

function activityText(owner: AgentProfileView["owner"]) {
  const before = owner.previousYear;
  return [
    owner.autonomo === null ? "autónomo: нет данных (профиль IRPF не заведён)" : owner.autonomo ? `autónomo с ${owner.autonomoSince}`
      : owner.autonomoEndedIn !== null ? `не autónomo: деятельность прекращена в ${owner.autonomoEndedIn}` : "не autónomo",
    owner.irpfMethod ? `IRPF: ${owner.irpfMethod === "simplified" ? "упрощённая прямая оценка" : "нормальная прямая оценка"}` : null,
    owner.vatRegime ? vatLabels[owner.vatRegime] : "IVA: нет данных",
    owner.taxResidence ? residenceCountry(owner.taxResidence) : null,
    before ? `в ${before.year}: ${before.autonomo === null ? "autónomo — нет данных" : before.autonomo ? "autónomo" : "не autónomo"}${
      before.regime === "article93" ? ", особый режим ст. 93" : ""}${before.taxResidence ? `, ${residenceCountry(before.taxResidence)}` : ""}` : null,
  ].filter(Boolean).join(", ");
}

/** The profile the agent sees, line by line, in the owner's words, each with its source. */
export function profileLines(profile: AgentProfileView): ProfileLine[] {
  const { household, owner, housing, jointFiling } = profile;
  const form = "анкета";
  return [
    { label: "Регион", text: `${region(profile.region)}${profile.province ? `, провинция ${profile.province.name}` : ""}${profile.municipality
      ? `, ${profile.municipality}` : profile.municipalitySet ? ", муниципалитет задан (название не передаётся)" : ""}`, source: profile.region ? form : "нет данных" },
    { label: "Домохозяйство", text: `${household.members} чел.${household.married ? ", в браке" : ""}${household.children.length
      ? `, дети: ${household.children.map(child => yearRange(child.age)).join(", ")} лет` : ""}${household.otherMembers ? `, другие: ${household.otherMembers}` : ""}`,
    source: household.familyQuestionnaire ? "анкета семьи «IRPF» и анкета" : "нет данных: анкета семьи «IRPF»" },
    yearLine(profile.income.previous),
    yearLine(profile.income.current),
    { label: "Владелец", text: person(owner), source: form },
    { label: "Деятельность", text: activityText(owner), source: "«Налоговое планирование» и «IRPF»" },
    { label: "Супруг(а)", text: profile.spouse ? person(profile.spouse) : "нет по анкете семьи", source: profile.spouse ? form : "анкета семьи «IRPF»" },
    { label: "Общая подача", text: jointFiling ? `${jointFiling.available ? "доступна" : "недоступна"}, ${jointFiling.year}: ${
      jointFiling.selected === "joint" ? "общая" : "индивидуальная"}` : "нет данных", source: jointFiling ? `«IRPF» за ${jointFiling.year}` : "нет данных" },
    { label: "Жильё", text: housing ? [tenureLabels[housing.tenure], housing.contractYears ? `договор ${yearRange(housing.contractYears)}` : null,
      housing.monthlyRent ? `${moneyRange(housing.monthlyRent)} в месяц` : null].filter(Boolean).join(", ") : "не указано", source: housing ? form : "нет данных" },
    { label: "Учёба", text: profile.studies.length ? profile.studies.map(row => `${row.who === "owner" ? "владелец" : row.who === "spouse" ? "супруг(а)"
      : `ребёнок ${row.who.slice(6)}`}: ${row.institution === "public" ? "государственный" : "частный"} вуз, ${region(row.region)}, ${
      levelLabels[row.level as keyof typeof levelLabels] ?? row.level}, с ${row.since}${row.feeYear ? `, ${moneyRange(row.feeYear)} в год` : ""}`).join("; ") : "нет",
    source: form },
    { label: "Темы", text: profile.topics.length ? profile.topics.map(topic => opportunityTopicLabels[topic as OpportunityTopic] ?? topic).join(", ") : "все",
      source: form },
  ];
}

/** The key facts the profile lacks: conditions on them read «no data». */
export function profileGaps(profile: AgentProfileView): string[] {
  const late = [profile.income.previous, profile.income.current].filter(row => row.missing?.endsWith("расчёт года не ответил"))
    .map(row => `расчёт ${row.year} года (не ответил)`);
  return [...late,
    profile.income.previous.householdIncome ? null : `доход семьи за ${profile.income.previous.year} год`,
    profile.owner.citizenship === null ? "гражданство" : null,
    profile.owner.residence === null ? "вид резидентства" : null,
  ].filter((item): item is string => item !== null);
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
