// Settings of the plugin and their mapping onto the core's thresholds.
import type { PluginSettingDescriptors } from "@get-bb/plugin-sdk";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../../core/thresholds.ts";

const D = DEFAULT_THRESHOLDS;

export const settingDescriptors = {
  heavyWarnBytes: {
    type: "number",
    label: "Вложения: предупреждение, байт",
    description: "Вес аудио, изображений и base64 в истории Codex, с которого появляется предупреждение.",
    default: D.heavyWarnBytes,
  },
  heavyCriticalBytes: {
    type: "number",
    label: "Вложения: критический уровень, байт",
    description: "Вес вложений, с которого история считается перегруженной.",
    default: D.heavyCriticalBytes,
  },
  dropsWarn: {
    type: "number",
    label: "Обрывы потока: предупреждение",
    description: "Сколько обрывов потока за последние ходы считается предупреждением.",
    default: D.dropsWarn,
  },
  failedTurnsCritical: {
    type: "number",
    label: "Ходов с обрывом подряд: критический уровень",
    description: "Сколько последних ходов подряд должны упасть с обрывом потока.",
    default: D.failedTurnsCritical,
  },
  contextWarnPct: {
    type: "number",
    label: "Контекст: предупреждение, %",
    description: "Заполнение окна контекста, с которого появляется предупреждение.",
    default: D.contextWarnPct,
  },
  contextCriticalPct: {
    type: "number",
    label: "Контекст: критический уровень, %",
    description: "Заполнение окна контекста, при котором сжатие уже не помогает.",
    default: D.contextCriticalPct,
  },
  compactionRecentTurns: {
    type: "number",
    label: "Недавнее сжатие: ходов",
    description: "Сжатие считается недавним, если после него прошло меньше этого числа ходов.",
    default: D.compactionRecentTurns,
  },
  slowStartMs: {
    type: "number",
    label: "Медленный старт ответа, мс",
    description: "Задержка до первого элемента ответа, с которой старт считается медленным.",
    default: D.slowStartMs,
  },
  slowStartTurns: {
    type: "number",
    label: "Медленных стартов подряд",
    description: "Сколько последних ходов подряд должны стартовать медленно.",
    default: D.slowStartTurns,
  },
  codexHome: {
    type: "string",
    label: "Каталог Codex на машине треда (необязательно)",
    description: "Пусто — берётся CODEX_HOME или ~/.codex. Нужен абсолютный путь на машине, где работает тред.",
    default: "",
  },
  autoArchive: {
    type: "boolean",
    label: "Архивировать старый тред после переноса",
    description:
      "Выключено: автоматическая архивация самим плагином ещё не проверена на живом переносе. Перенос останавливается на шаге «перенесено», архивировать можно вручную кнопкой.",
    default: false,
  },
} as const satisfies PluginSettingDescriptors;

const THRESHOLD_KEYS = Object.keys(DEFAULT_THRESHOLDS) as (keyof Thresholds)[];

/** A value that is not a positive finite number falls back to its default. */
export function toThresholds(values: Partial<Record<keyof Thresholds, number>>): Thresholds {
  const result = { ...DEFAULT_THRESHOLDS };
  for (const key of THRESHOLD_KEYS) {
    const value = values[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) result[key] = value;
  }
  return result;
}
