import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { document as invoiceDocument } from "../../src/core/billing/contracts.ts";
import { invoiceBalance } from "../../src/core/reconciliation/payment.ts";
import { planForecast } from "../../src/core/tax-planning/calculation.ts";
import { InvoiceDisclosure, PaymentDisclosure, TaxForecastDisclosure } from "../../src/ui/disclosure/index.ts";

const record = invoiceDocument.parse({
  contractId: "itq", month: "2026-10", version: 1, kind: "issued", number: "ITQ-42",
  issuedOn: "2026-11-02", name: "invoice.pdf", channel: "Канал по договору",
  reference: "Подтверждение выпуска", revision: 1, sha256: "a".repeat(64),
  bytes: 42, recordedBy: "owner", recordedAt: "2026-11-02T10:00:00Z",
});
const payment = { netMinor: "3500", feeMinor: "50" };
const balance = invoiceBalance({ currency: "EUR", minor: "10000" }, [payment]);
const forecast = await planForecast(
  { profileId: "iva", taxpayerId: "business", on: "2026-09-10" },
  { id: "iva", taxpayerId: "business", startsOn: "2026-01-01", endsBefore: null,
    verification: { checkedOn: "2026-01-02", gestor: "Gestoría", reference: "036" },
    regime: { territory: "common", rule: "vat-general", cadence: "quarterly" } },
  null,
  { read: () => ({ source: "Реестр IVA", gaps: [], data: {
    entries: [{ side: "output", recognizedOn: "2026-09-10", vatMinor: "2100" }],
  } }) },
);

const root = document.getElementById("root");
if (!root) throw new Error("Контейнер тестовой панели отсутствует");
createRoot(root).render(h("main", null,
  h(InvoiceDisclosure, { document: record }, h("button", { type: "button" }, "Открыть выпущенный оригинал")),
  h(PaymentDisclosure, { proposal: {
    payment, balance, invoice: { archive: "test", year: 2026, number: 42 },
    operation: { account: "test", id: "op-42", date: "2026-11-03", minor: "3500", currency: "EUR", description: "" },
  } }),
  h(TaxForecastDisclosure, { forecast }),
));
