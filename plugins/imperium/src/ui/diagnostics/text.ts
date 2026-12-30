// The strings of «Диагностика» and the two ways a value may be missing: the whole section («не подключён») and one field
// («неизвестно»). Neither is ever read as «all is well».
import type { UiDiagnosticsKey } from "../../core/i18n/keys/ui-diagnostics.ts";
import { ru } from "../i18n/ru.ts";
import { createTranslator, type Translator } from "../i18n/translator.ts";

export type DiagTranslator = Translator<UiDiagnosticsKey | "common.cancel" | "common.retry" | "common.loading">;

function underTest(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.VITEST !== undefined || env?.NODE_ENV === "test";
}

export const diagT: DiagTranslator = createTranslator(ru, { strict: underTest() });

export type Fields = Readonly<Record<string, unknown>>;

export const fieldsOf = (value: unknown): Fields | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : null);

/** A value the server names: its own text; `null` — «нет»; anything else — «неизвестно». */
export function shown(t: DiagTranslator, value: unknown): string {
  if (value === null) return t("diag.none");
  return typeof value === "string" && value !== "" ? value : t("diag.unknown");
}
