import type { TransferStep } from "../core/transfer-ports.ts";
import { SIGN_IDS, type Severity, type Sign, type SignId } from "../core/types.ts";

import { formatMb } from "../core/format.ts";

export { formatMb };

const STEP_LABELS: Record<TransferStep, string> = {
  "asking-old": "Старый агент пишет передачу…",
  spawning: "Создаётся новый тред…",
  "waiting-copy": "Новый агент копирует файлы…",
  archived: "Перенос завершён, старый тред в архиве",
  moved: "Работа перенесена",
  failed: "Перенос остановлен",
};

export function stepLabel(step: TransferStep): string {
  return STEP_LABELS[step];
}

const SIGN_NAMES: Record<SignId, string> = {
  "heavy-history": "Тяжёлая история",
  "stream-drops": "Обрывы потока",
  "context-limit": "Контекст на пределе",
  "slow-start": "Медленный ответ",
};

export function signName(id: SignId): string {
  return SIGN_NAMES[id];
}

export const NO_DATA = "нет данных";

const SEVERITY_LABELS: Record<Severity, string> = {
  ok: "норма",
  warn: "внимание",
  critical: "критично",
  unknown: NO_DATA,
};

/** The state of a sign as a word, so it is not told by colour alone. */
export function severityLabel(severity: Severity): string {
  return SEVERITY_LABELS[severity];
}

function seconds(ms: number): string {
  return `${Math.round(ms / 1000)} с`;
}

export function formatSignValue(sign: Sign): string {
  if (sign.severity === "unknown" || sign.value === null) return NO_DATA;
  switch (sign.id) {
    case "heavy-history":
      return formatMb(sign.value);
    case "stream-drops":
      return String(sign.value);
    case "context-limit":
      return `${sign.value}%`;
    case "slow-start":
      return seconds(sign.value);
  }
}

type Forms = readonly [one: string, few: string, many: string];

const DROP_FORMS: Forms = ["обрыв", "обрыва", "обрывов"];
const TURN_FORMS: Forms = ["ход", "хода", "ходов"];

/** «1 обрыв», «3 обрыва», «5 обрывов», «11 обрывов»: the Russian plural form that goes with the number. */
function plural(count: number, [one, few, many]: Forms): string {
  const tens = count % 100;
  const last = count % 10;
  const form = tens >= 11 && tens <= 14 ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
  return `${count} ${form}`;
}

/** Warn and critical thresholds in the unit of the sign's value. */
export function formatThreshold(sign: Sign): string {
  const { warnAt, criticalAt } = sign;
  switch (sign.id) {
    case "heavy-history":
      return criticalAt === null ? formatMb(warnAt) : `${formatMb(warnAt)} / ${formatMb(criticalAt)}`;
    case "stream-drops":
      // The critical limit is a run of failed turns, not a count of drops.
      return criticalAt === null
        ? plural(warnAt, DROP_FORMS)
        : `${plural(warnAt, DROP_FORMS)} / ${plural(criticalAt, TURN_FORMS)} подряд`;
    case "context-limit":
      return criticalAt === null ? `${warnAt}%` : `${warnAt}% / ${criticalAt}%`;
    case "slow-start":
      return criticalAt === null ? seconds(warnAt) : `${seconds(warnAt)} / ${seconds(criticalAt)}`;
  }
}

const TITLE = "Тред перегружен";

/** The texts of the two most severe signs: critical before warn, then in sign order. */
export function bannerTitle(signs: readonly Sign[]): string {
  const rank = (sign: Sign) => (sign.severity === "critical" ? 0 : 1);
  const worst = signs
    .filter((sign) => sign.severity === "critical" || sign.severity === "warn")
    .sort((a, b) => rank(a) - rank(b) || SIGN_IDS.indexOf(a.id) - SIGN_IDS.indexOf(b.id))
    .slice(0, 2);
  return worst.length === 0 ? TITLE : `${TITLE}: ${worst.map((sign) => sign.text).join("; ")}`;
}

/** The new thread's name for a sentence: quoted, or a plain phrase when the title is unknown. */
export function newThreadName(title: string | null): string {
  return title === null ? "новый тред" : `«${title}»`;
}
