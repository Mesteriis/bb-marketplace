import type { TelegramLanguage } from "./i18n/index.tsx";

const numberFormats = {
  en: new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }),
  ru: new Intl.NumberFormat("ru", { maximumFractionDigits: 2 }),
};
const units = { en: ["B", "KiB", "MiB", "GiB"], ru: ["Б", "КиБ", "МиБ", "ГиБ"] };

export function formatSize(bytes: number, language: TelegramLanguage) {
  const power = bytes < 1024 ? 0 : bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
  return `${numberFormats[language].format(bytes / 1024 ** power)} ${units[language][power]}`;
}
