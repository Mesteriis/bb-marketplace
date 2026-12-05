// Words and form drafts of «Фискальный радар».
import type { RadarRun } from "../../core/radar/contract.ts";
import type { Finding, LawTopic } from "../../core/radar/model.ts";
import { formatDay } from "../kit/dates.ts";

export const topicLabels: Record<LawTopic, string> = { irpf: "IRPF", iva: "IVA", reta: "RETA", invoicing: "Счета", depreciation: "Амортизация",
  deadlines: "Сроки", international: "Международное" };

export const statusText: Record<RadarRun["status"], string> = { researching: "ищет", verifying: "проверка", done: "готово",
  no_result: "нет результата", no_source_access: "нет доступа к источникам", failed: "сбой", expired: "истёк срок",
  not_configured: "не настроен проект" };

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
  source: string; basis: string; priority?: string };

/** The last day of the finding's versions after a repeal: the day before it, or the tax period before the first one the
 * repeal acts on. */
export const endDay = (finding: Finding) => finding.effect.scope === "period"
  ? `${Number(finding.effect.from.slice(0, 4)) - 1}-12-31` : dayBefore(finding.legal.since);

/** The final version after convalidación: the finding's basis without the mark, a priority above the temporary one. */
export const finalDraft = (finding: Finding): RuleDraft => ({ ...ruleDraft(finding), priority: "2",
  basis: `convalidación: заменяет временную версию; ${finding.sources.at(-1)!.publicationId}`.slice(0, 500) });

export const roleText = { created: "создана", provisional: "временная", final: "окончательная" } as const;

const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** The threshold form filled from a finding: its effect, its publication as the source (a provisional norm marked
 * «Временная»), and for a repealed norm the end of the version — the day before the repeal, or the tax period before
 * the first one the repeal acts on. */
export function ruleDraft(finding: Finding): RuleDraft {
  const [source] = finding.sources;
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
