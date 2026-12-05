// Words and form drafts of «Фискальный радар».
import type { RadarHeaderView, RadarRun } from "../../core/radar/contract.ts";
import type { Finding, LawTopic } from "../../core/radar/model.ts";
import { fingerprintOf } from "../../core/radar/sources.ts";
import { formatDay } from "../kit/dates.ts";

/** The first publication of the change among the finding's sources; the consolidated text of a law never is one. */
const publicationOf = (finding: Finding) => finding.sources.find(row => fingerprintOf(row) !== null) ?? finding.sources[0];

export const topicLabels: Record<LawTopic, string> = { irpf: "IRPF", iva: "IVA", reta: "RETA", invoicing: "Счета", depreciation: "Амортизация",
  deadlines: "Сроки", international: "Международное" };

export const statusText: Record<RadarRun["status"], string> = { researching: "ищет", verifying: "проверка", done: "готово",
  no_result: "нет результата", no_source_access: "нет доступа к источникам", failed: "сбой", expired: "истёк срок",
  not_configured: "не настроен проект", skipped: "пропущен" };

export const weekdayLabels = ["понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"];

/** «с налогового периода 2027», «с 01.02.2027 по 30.06.2027». */
export function effectText(effect: Finding["effect"]) {
  if (effect.scope === "period") {
    const first = effect.from.slice(0, 4);
    if (!effect.until) return `с налогового периода ${first}`;
    const last = effect.until.slice(0, 4);
    return last === first ? `налоговый период ${first}` : `налоговые периоды ${first}–${last}`;
  }
  return `с ${formatDay(effect.from)}${effect.until ? ` по ${formatDay(effect.until)}` : ""}`;
}

const madrid = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric",
  hour: "2-digit", minute: "2-digit" });
export const momentText = (at: string) => madrid.format(new Date(at)).replace(",", "");

export function runLine(run: Pick<RadarRun, "startedAt" | "trigger" | "status" | "counts">) {
  const { proposed, verified, rejected } = run.counts;
  return `${momentText(run.startedAt)} · ${run.trigger === "schedule" ? "по расписанию" : "вручную"} · ${statusText[run.status]} · `
    + `предложено ${proposed}, подтверждено ${verified}, отклонено ${rejected}`;
}

export type RuleDraft = { scope: "date" | "period"; from: string | null; until: string | null; fromYear: string; untilYear: string;
  source: string; basis: string; priority?: string; unit?: string; cap?: string };

/** The last day of the finding's versions after a repeal: the day before it, or the tax period before the first one the
 * repeal acts on. */
export const endDay = (finding: Finding) => finding.effect.scope === "period"
  ? `${Number(finding.effect.from.slice(0, 4)) - 1}-12-31` : dayBefore(finding.legal.since);

const euroText = (minor: string) => `${minor.slice(0, -2) || "0"},${minor.slice(-2).padStart(2, "0")}`;

/** The final version after convalidación: the temporary version's sums, a priority one above it, and as its source the
 * publication of the convalidación (the source of the last legal status) without the mark. */
export function finalDraft(finding: Finding, temporary: { unitLimitMinor: string | null; annualCapMinor: string | null; priority: number | null }): RuleDraft {
  const confirmation = finding.sources.find(row => row.url === finding.legal.source && fingerprintOf(row) !== null) ?? publicationOf(finding);
  return { ...ruleDraft(finding), source: `Радар: ${confirmation.publicationId} ${confirmation.url}`.slice(0, 500),
    basis: `convalidación: заменяет временную версию; ${confirmation.publicationId}`.slice(0, 500),
    priority: String((temporary.priority ?? 0) + 1),
    ...temporary.unitLimitMinor ? { unit: euroText(temporary.unitLimitMinor) } : {},
    ...temporary.annualCapMinor ? { cap: euroText(temporary.annualCapMinor) } : {} };
}

export const roleText = { created: "создана", provisional: "временная", final: "окончательная" } as const;

const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** The threshold form filled from a finding: its effect, its publication as the source (a provisional norm marked
 * «Временная»), and for a repealed norm the end of the version — the day before the repeal, or the tax period before
 * the first one the repeal acts on. */
export function ruleDraft(finding: Finding): RuleDraft {
  const source = publicationOf(finding);
  const basis = `${finding.legal.provisional ? "Временная (до convalidación): " : ""}Радар: ${source.publicationId} ${source.url}`.slice(0, 500);
  const common = { source: basis, basis: `lex posterior: ${source.publicationId}`.slice(0, 500) };
  const { effect } = finding;
  if (finding.legal.status === "repealed_or_replaced") {
    if (effect.scope === "period") {
      return { scope: "period", from: null, until: null, fromYear: "", untilYear: String(Number(effect.from.slice(0, 4)) - 1), ...common };
    }
    return { scope: "date", from: null, until: dayBefore(finding.legal.since), fromYear: "", untilYear: "", ...common };
  }
  if (effect.scope === "period") {
    return { scope: "period", from: null, until: null, fromYear: effect.from.slice(0, 4), untilYear: effect.until?.slice(0, 4) ?? "", ...common };
  }
  return { scope: "date", from: effect.from, until: effect.until, fromYear: "", untilYear: "", ...common };
}

/** «300 000 € — 24,5 %»: a sum is read whole, its group spaces and the space before its sign never break. */
export const unbroken = (text: string) => text.replace(/(\d) (?=\d)/gu, "$1\u00a0").replace(/(\d) (?=[€%])/gu, "$1\u00a0");

/** «законы в очереди 1 · возможности в очереди 2, в работе 0 · ближайший срок 30.10.2026»: the radar's summary in one line
 * (its main chat's header, «Фискальный радар», the card of «Обзор»). */
export function radarSummaryLine(header: RadarHeaderView) {
  const queue = header.opportunities.filter(row => row.place === "queue").length;
  const working = header.opportunities.length - queue;
  return `законы в очереди ${header.laws.length} · возможности в очереди ${queue}, в работе ${working}${
    header.deadlines[0] ? ` · ближайший срок ${formatDay(header.deadlines[0].on)}` : ""}`;
}
