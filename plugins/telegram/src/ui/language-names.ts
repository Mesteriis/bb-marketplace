import type { TelegramLanguage } from "./i18n/index.tsx";

/** A language's name in the interface language, capitalized for a list entry or a caption; an unknown code stays a code. */
export function languageName(code: string, locale: TelegramLanguage) {
  const name = new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
  return name === code ? code : name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

export function languageOptions<T extends string>(codes: readonly T[], locale: TelegramLanguage) {
  return codes.map((value) => ({ value, label: languageName(value, locale) }))
    .sort((a, b) => a.label.localeCompare(b.label, locale));
}
