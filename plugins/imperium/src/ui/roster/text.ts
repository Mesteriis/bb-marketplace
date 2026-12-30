// The translator of the roster screen.
import type { UiRosterKey } from "../../core/i18n/keys/ui-roster.ts";
import { ru } from "../i18n/ru.ts";
import { UI_ROSTER_RU } from "../i18n/ru/ui-roster.ts";
import { createTranslator, type Translator } from "../i18n/translator.ts";

export type RosterTranslator = Translator<UiRosterKey | "common.cancel" | "common.retry" | "common.loading">;

function underTest(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.VITEST !== undefined || env?.NODE_ENV === "test";
}

export const rosterT: RosterTranslator = createTranslator(ru, { strict: underTest() });

/** A name for a value of a closed list (department, right); the value itself when the area has none. */
export function nameOf(t: RosterTranslator, kind: "department" | "right", value: string): string {
  const key = `roster.${kind}.${value}` as UiRosterKey;
  return Object.hasOwn(UI_ROSTER_RU, key) ? t(key) : value;
}

/** A phrase of the area by a key made from the server's value; null: the area has none. */
export const phrase = (t: RosterTranslator, key: string, params: Record<string, string> = {}): string | null =>
  Object.hasOwn(UI_ROSTER_RU, key) ? t(key as UiRosterKey, params) : null;
