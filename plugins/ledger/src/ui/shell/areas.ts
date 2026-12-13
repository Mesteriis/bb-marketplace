import { sectionTitles, type LedgerSection } from "./sections.ts";

/** The eight areas of the navigation; each holds sections as sub-sections, the first one opens by default. */
export const areas = [
  { id: "overview", title: "Обзор", subtitle: "Бизнес и личные финансы", sections: ["overview"] },
  { id: "inbox", title: "Inbox", subtitle: "Всё, что ждёт решения", sections: ["inbox", "triage", "deadlines", "time"] },
  { id: "cashflow", title: "Cash Flow", subtitle: "Прогноз, бюджет и конверты", sections: ["forecast", "budget", "cashflow"] },
  { id: "work", title: "Работа и счета", subtitle: "От выполненной работы до денег на счёте",
    sections: ["invoices", "month", "clients", "contracts", "expenses", "close"] },
  { id: "finance", title: "Финансы", subtitle: "Счета, операции и подписки",
    sections: ["personal", "accounts", "subscriptions", "zenmoney", "bank"] },
  { id: "taxes", title: "Налоги", subtitle: "Резервы, прогноз, уплата и сроки",
    sections: ["taxHome", "spainTax", "irpf", "tax", "books", "periods", "quarter", "archive", "radar"] },
  { id: "documents", title: "Документы", subtitle: "Договоры, счета и файлы", sections: ["documents"] },
  { id: "settings", title: "Настройки", subtitle: "Копии, история и перенос", sections: ["backup", "history", "migration"] },
] as const satisfies readonly { id: string; title: string; subtitle: string; sections: readonly LedgerSection[] }[];

export type LedgerArea = (typeof areas)[number]["id"];

const owner = new Map<LedgerSection, LedgerArea>(areas.flatMap(area => area.sections.map(section => [section, area.id] as const)));

export function areaOf(section: LedgerSection): LedgerArea {
  return owner.get(section) ?? "overview";
}

export function areaById(id: LedgerArea) {
  return areas.find(area => area.id === id)!;
}

/** «Перенос MacTower» is opened only by its own link: it has no place in the navigation. */
const unlisted: ReadonlySet<LedgerSection> = new Set<LedgerSection>(["migration"]);

/** The sub-navigation of an area: nothing when its only section carries the area's own title. */
export function subSections(id: LedgerArea): readonly { id: LedgerSection; title: string }[] {
  const area = areaById(id);
  const sections = (area.sections as readonly LedgerSection[]).filter(section => !unlisted.has(section));
  if (sections.length === 1 && sectionTitles[sections[0]] === area.title) return [];
  return sections.map(section => ({ id: section, title: sectionTitles[section] }));
}
