export const sectionGroups = [
  { title: "Рабочий стол", items: [
    { id: "overview", title: "Обзор", symbol: "◈" },
    { id: "history", title: "История", symbol: "◷" },
    { id: "personal", title: "Личные финансы", symbol: "◑" },
    { id: "forecast", title: "Прогноз", symbol: "◠" },
    { id: "budget", title: "Бюджет", symbol: "◔" },
    { id: "cashflow", title: "Конверты", symbol: "◫" },
    { id: "subscriptions", title: "Подписки", symbol: "↻" },
  ] },
  { title: "Реестр", items: [
    { id: "clients", title: "Клиенты", symbol: "◇" },
    { id: "accounts", title: "Банковские счета", symbol: "▭" },
    { id: "zenmoney", title: "ZenMoney", symbol: "⟳" },
  ] },
  { title: "Операции", items: [
    { id: "migration", title: "Перенос MacTower", symbol: "⇄" },
    { id: "inbox", title: "Очередь", symbol: "◈" },
    { id: "triage", title: "Разбор", symbol: "◉" },
    { id: "deadlines", title: "Сроки", symbol: "◷" },
    { id: "time", title: "Время и встречи", symbol: "◴" },
    { id: "month", title: "Месяц договора", symbol: "◧" },
    { id: "close", title: "Закрытие месяца", symbol: "✓" },
  ] },
  { title: "Документы", items: [
    { id: "contracts", title: "Договоры", symbol: "▤" },
    { id: "documents", title: "Документы", symbol: "▣" },
    { id: "invoices", title: "Счета", symbol: "≡" },
    { id: "expenses", title: "Расходы и компенсации", symbol: "◇" },
    { id: "bank", title: "Банковская сверка", symbol: "⇆" },
  ] },
  { title: "Отчётность", items: [
    { id: "taxHome", title: "Сводка", symbol: "◈" },
    { id: "tax", title: "Налоговое планирование", symbol: "▥" },
    { id: "spainTax", title: "Налоги Испании", symbol: "€" },
    { id: "radar", title: "Фискальный радар", symbol: "◎" },
    { id: "irpf", title: "IRPF", symbol: "%" },
    { id: "books", title: "Книги", symbol: "▤" },
    { id: "periods", title: "Периоды", symbol: "▦" },
    { id: "quarter", title: "Квартальный пакет", symbol: "▦" },
    { id: "archive", title: "Архив AEAT", symbol: "□" },
  ] },
  { title: "Хранение", items: [
    { id: "backup", title: "Резервные копии", symbol: "▣" },
  ] },
] as const;

export type LedgerSection = (typeof sectionGroups)[number]["items"][number]["id"];

export const sectionTitles = Object.fromEntries(
  sectionGroups.flatMap(({ items }) => [...items]).map(({ id, title }) => [id, title]),
) as Record<LedgerSection, string>;

/** Sections that do not depend on the client, contract or settlement month: no context bar above them. */
export const contextFreeSections: ReadonlySet<LedgerSection> = new Set<LedgerSection>(["overview", "inbox", "triage", "deadlines", "forecast", "cashflow", "taxHome", "zenmoney", "subscriptions", "budget", "spainTax", "radar", "irpf", "books", "periods"]);
