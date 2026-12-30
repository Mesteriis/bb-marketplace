import type { CommonKey } from "../../core/i18n/keys/common.ts";
import type { UiShellKey } from "../../core/i18n/keys/ui-shell.ts";
import { ru } from "../i18n/ru.ts";
import { UI_SHELL_RU } from "../i18n/ru/ui-shell.ts";
import { createTranslator, type Translator } from "../i18n/translator.ts";

export type ShellKey = UiShellKey | CommonKey;
export type ShellTranslator = Translator<ShellKey>;

// Until the integrator adds the `ui-shell` area to the aggregators, the shell merges it itself.
// Strict under the test runner like `t` (C-I18-1); outside it a missing key shows the key, never an empty string.
function underTest(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.VITEST !== undefined || env?.NODE_ENV === "test";
}

export const shellT: ShellTranslator = createTranslator({ ...ru, ...UI_SHELL_RU }, { strict: underTest() });
