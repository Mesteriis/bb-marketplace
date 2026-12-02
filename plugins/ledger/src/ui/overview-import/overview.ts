import { createElement as h, Fragment } from "react";
import { Card, Empty, LoadState, Row, Screen } from "./primitives.ts";
import type { OverviewData, OverviewProps } from "./types.ts";

function overviewRows(rows: OverviewData["tasks"], empty: string, openTask?: OverviewProps["openTask"]) {
  return rows.length ? rows.map(({ id, title, detail, status, completed }) => h(Row, {
    key: id, title, detail,
    end: h(Fragment, null,
      status && h("span", { className: "lo-badge" }, status),
      openTask && !completed && h("button", {
        type: "button", className: "lo-secondary", "aria-label": `Открыть задачу «${title}»`,
        onClick: () => openTask(id),
      }, "Открыть")),
  })) : h(Empty, { children: empty });
}

export function OverviewScreen({ state, showTitle = true, openClose, openTask, openHistory }: OverviewProps) {
  const title = showTitle ? "Обзор" : undefined;
  if (state.status !== "ready") {
    return h(Screen, { title, children: h(LoadState, { status: state.status, empty: "Нет данных за период." }) });
  }

  const { period, metrics, tasks, history } = state.data;
  return h(Screen, {
    title,
    children: [
      period && h("section", { key: "period", className: "lo-card lo-hero" },
        h("div", null, h("small", null, "Отчётный период"), h("h2", null, period.label), h("p", null, period.status)),
        openClose && h("button", { type: "button", className: "lo-primary", onClick: openClose }, "К закрытию месяца")),
      metrics.length > 0 && h("div", { key: "metrics", className: "lo-metrics" }, metrics.map(metric =>
        h("article", { key: metric.label, className: "lo-card" },
          h("h3", null, metric.label), h("strong", { className: "lo-value" }, metric.value),
          metric.detail && h("small", null, metric.detail)))),
      h("div", { key: "details", className: "lo-grid" },
        h(Card, { title: "Задачи месяца", children: overviewRows(tasks, "Нет задач за период.", openTask) }),
        h(Card, { title: "Последние события", children: h(Fragment, null,
          overviewRows(history, "Нет событий за период."),
          openHistory && h("div", { className: "lo-actions" },
            h("button", { type: "button", className: "lo-secondary", onClick: openHistory }, "Вся история"))) })),
    ],
  });
}
