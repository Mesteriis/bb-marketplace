import { createElement as h } from "react";
import type { ImportedInvoice } from "../../core/billing/contracts.ts";
import { card, money } from "../expense-reconciliation/controls.ts";
import { accessStatus, button, grid, resourceStatus, useScreenAction, type Resource } from "./controls.ts";

export function ImportedInvoices({ data, onDownload }: {
  data: Resource<readonly ImportedInvoice[]>;
  onDownload: (invoice: ImportedInvoice) => Promise<void>;
}) {
  const action = useScreenAction();
  if (action.denied) return accessStatus("denied");
  return h("div", null, grid(card("Общий архив MacTower",
    data.status !== "ready" ? resourceStatus(data)
      : data.value.length === 0 ? h("p", null, "Архивных счетов пока нет.")
      : data.value.map(invoice =>
        h("article", { key: JSON.stringify([invoice.archive, invoice.year, invoice.number]), className: "ledger-billing-record" },
          h("h3", null, `${invoice.period} · счёт № ${invoice.number}`),
          h("p", null, money(invoice.minor, invoice.currency)),
          button("Открыть архивный оригинал", () => void action.run(() => onDownload(invoice)), action.busy))),
  )), action.feedback);
}
