import type { I18nKey } from "../../core/i18n/index.ts";
import { formatNumber } from "./format.ts";
import { plural } from "./plural.ts";
import { PLACEHOLDER, ru } from "./ru.ts";

export type Params = Readonly<Record<string, string | number>>;
export type Translator<K extends string = string> = (key: K, params?: Params) => string;

function render(key: string, template: string, params: Params): string {
  return template.replace(PLACEHOLDER, (_m, name: string, forms: string | undefined) => {
    const value = params[name];
    if (value === undefined) throw new Error(`i18n: ключ «${key}»: не передан параметр «${name}»`);
    if (forms !== undefined) {
      if (typeof value !== "number") throw new Error(`i18n: ключ «${key}»: параметр «${name}» для форм должен быть числом`);
      const [one, few, many] = forms.slice(1).split("|") as [string, string, string];
      return plural(value, [one, few, many]);
    }
    return typeof value === "number" ? formatNumber(value) : value;
  });
}

/** Strict translators throw on an unknown key; lax ones show the key (never an empty string). */
export function createTranslator(catalogue: Readonly<Record<string, string>>, options: { strict: boolean }): Translator {
  return (key, params = {}) => {
    const template = Object.hasOwn(catalogue, key) ? catalogue[key] : undefined;
    if (template === undefined) {
      if (options.strict) throw new Error(`i18n: неизвестный ключ «${key}»`);
      return key;
    }
    return render(key, template, params);
  };
}

function testMode(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.VITEST !== undefined || env?.NODE_ENV === "test";
}

/** The application translator: keys are typed, so a misspelt key does not compile (C-I18-1). */
export const t: Translator<I18nKey> = createTranslator(ru, { strict: testMode() });
