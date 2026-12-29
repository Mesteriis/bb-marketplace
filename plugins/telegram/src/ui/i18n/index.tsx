import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import russian from "./ru.json";
import russianForms from "./ru-plural.json";

export type TelegramLanguage = "en" | "ru";
type Translated<T> = T extends string ? string : T;
export type Translate = {
  <T>(message: T, values?: readonly unknown[]): Translated<T>;
  /** The same language, for labels that follow a number. */
  readonly plural: Plural;
};

export function resolveTelegramLanguage(preference: unknown, system: readonly string[], shell?: string): TelegramLanguage {
  if (preference === "en" || preference === "ru") return preference;
  // BB's stock shell uses `en` even when the device prefers another language.
  if (shell && /^ru(?:[-_]|$)/i.test(shell)) return "ru";
  for (const tag of system) {
    const language = tag.toLowerCase().split(/[-_]/)[0];
    if (language === "ru" || language === "en") return language;
  }
  return "en";
}

const messages: Readonly<Record<string, string>> = russian;

const fill = (text: string, values: readonly unknown[] | undefined) => values
  ? text.replace(/\{(\d+)\}/g, (placeholder, index: string) => Number(index) < values.length ? String(values[Number(index)]) : placeholder)
  : text;
// Keys are written without the spaces around them; the translation keeps them.
const keyOf = (message: string) => message.trim().replace(/\s+/g, " ");
const inPlaceOf = (message: string, translation: string) => message.replace(/\S[\s\S]*\S|\S/u, () => translation);

/** A label that follows a number. The keys are the English singular and plural; forms may hold the number as {0}. */
export type Plural = (count: number, one: string, other: string, values?: readonly unknown[]) => string;

export function makeTelegramTranslator(language: TelegramLanguage): Translate {
  const translate = <T,>(message: T, values?: readonly unknown[]): Translated<T> => {
    if (typeof message !== "string") return message as Translated<T>;
    const key = keyOf(message);
    const translated = language === "ru" && Object.hasOwn(messages, key) ? inPlaceOf(message, messages[key]!) : message;
    return fill(translated, values) as Translated<T>;
  };
  const rules = new Intl.PluralRules(language);
  const plural: Plural = (count, one, other, values) => {
    const forms = language === "ru" ? (russianForms as Record<string, string[]>)[keyOf(other)] : undefined;
    // Fractions fall under "other" and read like the numbers 2 to 4. PluralRules rounds to three digits
    // first, which would read 1.000000005 as one, so a fraction never reaches it.
    const category = Number.isInteger(count) ? rules.select(count) : "other";
    const form = forms?.[category === "one" ? 0 : category === "many" ? 2 : 1];
    return form ? fill(inPlaceOf(other, form.trim()), values) : translate(count === 1 ? one : other, values);
  };
  return Object.assign(translate, { plural });
}

export const makeTelegramPlural = (language: TelegramLanguage): Plural => makeTelegramTranslator(language).plural;

type LocaleValue = { locale: TelegramLanguage; t: Translate; plural: Plural };
const localeValue = (locale: TelegramLanguage): LocaleValue => {
  const t = makeTelegramTranslator(locale);
  return { locale, t, plural: t.plural };
};
const english = localeValue("en");
const Locale = createContext<LocaleValue>(english);
export function useTelegramLocale() { return useContext(Locale); }

function subscribe(listener: () => void) {
  window.addEventListener("languagechange", listener);
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  return () => {
    observer.disconnect();
    window.removeEventListener("languagechange", listener);
  };
}

function systemLanguage() {
  return resolveTelegramLanguage("auto", navigator.languages?.length ? navigator.languages : [navigator.language], document.documentElement.lang);
}

export function TelegramLocaleProvider({ preference, children }: { preference?: unknown; children: ReactNode }) {
  const system = useSyncExternalStore(subscribe, systemLanguage, () => "en" as const);
  const locale = preference === "ru" || preference === "en" ? preference : system;
  const value = useMemo(() => localeValue(locale), [locale]);
  return <Locale.Provider value={value}>{children}</Locale.Provider>;
}
