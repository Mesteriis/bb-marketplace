import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import russian from "./ru.json";
import russianForms from "./ru-plural.json";

export type TelegramLanguage = "en" | "ru";
type Translated<T> = T extends string ? string : T;
export type Translate = <T>(message: T, values?: readonly unknown[]) => Translated<T>;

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

export function makeTelegramTranslator(language: TelegramLanguage): Translate {
  return <T,>(message: T, values?: readonly unknown[]): Translated<T> => {
    if (typeof message !== "string") return message as Translated<T>;
    const key = message.trim().replace(/\s+/g, " ");
    const translated = language === "ru" && Object.hasOwn(messages, key)
      ? message.replace(/\S[\s\S]*\S|\S/u, () => messages[key]!) : message;
    return (values ? translated.replace(/\{(\d+)\}/g, (placeholder, index: string) =>
      Number(index) < values.length ? String(values[Number(index)]) : placeholder) : translated) as Translated<T>;
  };
}

/** A label that follows a number. The keys are the English singular and plural; forms may hold the number as {0}. */
export type Plural = (count: number, one: string, other: string, values?: readonly unknown[]) => string;

export function makeTelegramPlural(language: TelegramLanguage): Plural {
  const tr = makeTelegramTranslator(language);
  const rules = new Intl.PluralRules(language);
  return (count, one, other, values) => {
    const forms = language === "ru" ? (russianForms as Record<string, string[]>)[other] : undefined;
    // Fractions fall under "other" and read like the numbers 2 to 4.
    const category = rules.select(count);
    const form = forms?.[category === "one" ? 0 : category === "many" ? 2 : 1];
    if (!form) return tr(count === 1 ? one : other, values);
    return values ? form.replace(/\{(\d+)\}/g, (placeholder, index: string) =>
      Number(index) < values.length ? String(values[Number(index)]) : placeholder) : form;
  };
}

type LocaleValue = { locale: TelegramLanguage; t: Translate; plural: Plural };
const english: LocaleValue = { locale: "en", t: makeTelegramTranslator("en"), plural: makeTelegramPlural("en") };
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
  const value = useMemo(() => ({ locale, t: makeTelegramTranslator(locale), plural: makeTelegramPlural(locale) }), [locale]);
  return <Locale.Provider value={value}>{children}</Locale.Provider>;
}
