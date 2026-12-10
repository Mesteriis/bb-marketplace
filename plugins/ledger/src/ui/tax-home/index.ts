// The first page of «Налоги» (the prototype's `07-taxes.png`): three figures, the nearest obligations, how the reserve
// covers them and the ways to the reporting sections. State-free; the adapter reads the cashflow and opens sections.
import { createElement as h } from "react";
import type { CashflowView } from "../../core/cashflow/contract.ts";
import { taxHome, type TaxHomeTarget } from "./model.ts";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
/** The sections of the area the page leads to. */
export type TaxHomeSection = TaxHomeTarget | "irpf" | "tax" | "books" | "periods" | "quarter" | "archive" | "radar";

const reporting: readonly [TaxHomeSection, string, string][] = [
  ["spainTax", "Налоги Испании", "IVA и счета поставщиков по кварталам"],
  ["irpf", "IRPF", "Годовая декларация, вычеты, доход из России"],
  ["tax", "Налоговое планирование", "Профиль и прогноз налогов года"],
  ["books", "Книги", "Книги учёта доходов и расходов"],
  ["periods", "Периоды", "Поданные и закрытые кварталы"],
  ["quarter", "Квартальный пакет", "Документы квартала для бухгалтера"],
  ["archive", "Архив AEAT", "Поданные декларации и платежи"],
  ["radar", "Фискальный радар", "Изменения законов и возможности"],
];

export function TaxHome({ data, onOpen }: { data: Resource<CashflowView>; onOpen(section: TaxHomeSection): void }) {
  if (data.status === "loading") return h("section", { className: "ledger-taxhome", "aria-label": "Сводка налогов" }, h("p", { role: "status" }, "Загрузка налогов…"));
  if (data.status === "error") return h("section", { className: "ledger-taxhome", "aria-label": "Сводка налогов" }, h("p", { role: "alert" }, data.message));
  const view = taxHome(data.value);
  return h("section", { className: "ledger-taxhome", "aria-label": "Сводка налогов" },
    h("div", { className: "ledger-taxhome-bar" },
      h("p", { className: "ledger-taxhome-note" }, "Испания · резервы, прогноз, уплата и сроки"),
      h("span", { className: "ledger-badge", "data-tone": "warning" }, view.tag)),
    h("div", { className: "ledger-taxhome-figures" }, view.figures.map(figure => h("article", { key: figure.id, className: "ledger-taxhome-figure", "data-figure": figure.id, "aria-label": figure.label },
      h("p", { className: "ledger-taxhome-label" }, figure.label),
      h("strong", { className: "ledger-taxhome-value" }, figure.value),
      h("p", { className: "ledger-taxhome-note" }, figure.note)))),
    view.russia && h("p", { className: "ledger-taxhome-note" }, `Россия: ${view.russia}`),
    h("div", { className: "ledger-taxhome-grid" },
      h("section", { className: "ledger-taxhome-card", "aria-label": "Календарь обязательств" },
        h("header", null, h("h2", null, "Календарь обязательств"), h("p", { className: "ledger-taxhome-note" }, "Авансы Modelo 130 и IVA · сроки по расчёту Ledger")),
        view.calendar.length
          ? h("ul", { className: "ledger-taxhome-rows" }, view.calendar.map(row => h("li", { key: row.label, "data-tone": row.tone },
            h("span", { className: "ledger-taxhome-row-text" }, row.label),
            h("strong", { className: "ledger-taxhome-row-value" }, row.value),
            h("button", { type: "button", className: "ledger-text-link", "aria-label": `Детали: ${row.label}`, onClick: () => onOpen(row.target) }, "Детали"))))
          : h("p", { className: "ledger-taxhome-note" }, "Обязательств к сроку нет.")),
      h("section", { className: "ledger-taxhome-card", "aria-label": "Покрытие резерва" },
        h("header", null, h("h2", null, "Покрытие резерва"), h("p", { className: "ledger-taxhome-note" }, "Что уже лежит на счетах autónomo")),
        view.coverage ? [
          view.coverage.percent !== null && h("strong", { key: "percent", className: "ledger-taxhome-percent", "data-tone": view.coverage.percent >= 100 ? "success" : "warning" }, `${view.coverage.percent} %`),
          view.coverage.percent !== null && h("div", { key: "bar", role: "progressbar", "aria-label": "Покрытие резерва", "aria-valuemin": 0, "aria-valuemax": 100,
            "aria-valuenow": Math.min(100, view.coverage.percent), className: "ledger-taxhome-progress" }, h("i", { style: { inlineSize: `${Math.min(100, view.coverage.percent)}%` } })),
          h("dl", { key: "rows", className: "ledger-taxhome-pairs" }, view.coverage.rows.map(([label, value]) => h("div", { key: label }, h("dt", null, label), h("dd", null, value)))),
          view.coverage.overdue && h("p", { key: "overdue", className: "ledger-taxhome-problem" }, view.coverage.overdue),
          h("p", { key: "text", className: "ledger-taxhome-note" }, view.coverage.text),
        ] : h("p", { className: "ledger-taxhome-note" }, "Покрытие не считается: авансы Modelo 130 не посчитаны."))),
    h("section", { className: "ledger-taxhome-card", "aria-label": "Отчётность и бухгалтерия" },
      h("header", null, h("h2", null, "Отчётность и бухгалтерия"), h("p", { className: "ledger-taxhome-note" }, "Разделы области — открываются по необходимости")),
      h("ul", { className: "ledger-taxhome-rows" }, reporting.map(([section, title, detail]) => h("li", { key: section },
        h("span", { className: "ledger-taxhome-row-text" }, h("strong", null, title), h("span", { className: "ledger-taxhome-note" }, detail)),
        h("button", { type: "button", className: "ledger-text-link", "aria-label": `Открыть: ${title}`, onClick: () => onOpen(section) }, "Открыть"))))));
}
