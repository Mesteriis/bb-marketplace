import { createElement as h, Fragment, type ReactNode } from "react";
import type { output } from "zod";
import type { document as invoiceDocument } from "../../core/billing/contracts.ts";
import type { PaymentProposal } from "../expense-reconciliation/bank.tsx";
import { money } from "../expense-reconciliation/controls.ts";
import type { Forecast } from "../tax-planning/contracts.ts";
import { money as taxMoney } from "../tax-planning/controls.ts";
import { ForecastDetails } from "../tax-planning/results.ts";
import "../tax-planning/screen.css";
import "./disclosure.css";

/** Keep the browser's keyboard behavior and hide folded content from the tab order. */
export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  return h("details", { className: "ledger-disclosure" },
    h("summary", null, label),
    h("div", { className: "ledger-disclosure-body" }, children));
}

function metadata(entries: readonly (readonly [string, ReactNode])[]) {
  return h("dl", { className: "ledger-disclosure-fields" },
    entries.map(([label, value]) => h("div", { key: label },
      h("dt", null, label), h("dd", null, value))));
}

function date(value: string) {
  return h("time", { dateTime: value }, value);
}

export function InvoiceDisclosure({ document, children }: { document: output<typeof invoiceDocument>; children?: ReactNode }) {
  const title = document.kind === "signed" ? "Подписанный счёт" : "Выставленный счёт";
  return h(Disclosure, {
    label: `${title} № ${document.number} · редакция ${document.revision}`,
    children: h(Fragment, null,
      metadata([
        ["Дата выставления", date(document.issuedOn)],
        ["Канал выпуска", document.channel],
        ["Подтверждение", document.reference],
        ["Оригинал", document.name],
      ]),
      children),
  });
}

export function PaymentDisclosure({ proposal }: { proposal: Pick<PaymentProposal, "operation" | "invoice" | "payment" | "balance"> }) {
  const { operation, invoice, payment, balance } = proposal;
  const amount = (minor: string) => money(minor, balance.currency);
  return h(Disclosure, {
    label: `Платёж · ${operation.date} · ${amount(payment.netMinor)}`,
    children: metadata([
      ["Счёт", `№ ${invoice.number} · ${invoice.year}`],
      ["Назначение", operation.description || "Не указано"],
      ["По выписке", amount(payment.netMinor)],
      ["Комиссия банка", amount(payment.feeMinor)],
      ["По счёту", amount(balance.totalMinor)],
      ["Остаток по счёту", amount(balance.remainingMinor)],
    ]),
  });
}

export function TaxForecastDisclosure({ forecast }: { forecast: Forecast }) {
  const estimate = forecast.result.estimate;
  return h(Disclosure, {
    label: estimate ? `Налоговый расчёт · ${taxMoney(estimate.amountMinor)}` : "Налоговый расчёт",
    children: h(ForecastDetails, { forecast }),
  });
}
