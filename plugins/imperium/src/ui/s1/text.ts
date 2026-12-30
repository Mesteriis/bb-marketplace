// The strings of the S1 parts.
import type { UiS1Key } from "../../core/i18n/keys/ui-s1.ts";
import { ru } from "../i18n/ru.ts";
import { createTranslator, type Translator } from "../i18n/translator.ts";

export type S1Translator = Translator<UiS1Key | "common.cancel" | "common.retry" | "common.loading">;

function underTest(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.VITEST !== undefined || env?.NODE_ENV === "test";
}

export const s1T: S1Translator = createTranslator(ru, { strict: underTest() });
