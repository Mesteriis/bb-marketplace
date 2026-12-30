export const I18N_RULE_TEXT = {
  i18n_missing_key: "нет перевода",
  i18n_fallback_used: "используется запасная локаль",
  i18n_syntax: "ошибка синтаксиса сообщения",
  i18n_placeholder_name: "имена плейсхолдеров отличаются",
  i18n_placeholder_type: "типы плейсхолдеров отличаются",
  i18n_plural_category: "не хватает формы множественного числа",
  i18n_extra_key: "ключа нет в исходной локали",
} as const;

export type I18nRule = keyof typeof I18N_RULE_TEXT;

export interface TranslationFinding {
  readonly id: string;
  readonly path: string;
  readonly key: string;
  readonly locale: string;
  readonly rule: I18nRule;
  readonly kind: "violation" | "info";
}

const flat = (text: string): string => text.replace(/[\p{C}\s]+/gu, " ").slice(0, 320);

export function translationFindingText(path: string, key: string | null, locale: string, rule: I18nRule): string {
  return `${flat(path)} — ${flat(key ?? "")} (${locale}): ${I18N_RULE_TEXT[rule]}`;
}
