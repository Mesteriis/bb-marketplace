import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { OverviewInsights } from "../../src/ui/insights/overview.ts";

const root = createRoot(document.getElementById("root"));
const data = [{
  currency: "RUB",
  periods: [{ id: "sep", label: "Сентябрь 2026", receivedMinor: "100000000", spentMinor: "217000" }],
  payments: null,
}, {
  currency: "EUR",
  periods: [
    { id: "aug", label: "Август 2026", receivedMinor: "3450", spentMinor: "500" },
    { id: "sep", label: "Сентябрь 2026", receivedMinor: null, spentMinor: "-200" },
  ],
  payments: { periodLabel: "Сентябрь 2026", paid: 3, partial: 0, unpaid: 1 },
}];
window.showOverview = (status, overrides) => root.render(h(OverviewInsights, {
  state: status === "ready" ? {
    status,
    data: overrides ? data.map(item => item.currency === "EUR"
      ? { ...item, payments: { ...item.payments, ...overrides } } : item) : data,
  } : { status },
}));
window.showOverview("ready");
