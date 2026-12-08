// The mockup's invoice (design/ledger-invoice-print/v2-*.html, invented data) and a Spanish invoice with IVA 21 % and the
// IRPF retention, as invoice views for form 2; a fixture QR matrix (a pattern, not a real code).
import type { FormParties } from "../../src/core/invoices/forms.ts";
import type { InvoiceView } from "../../src/core/invoices/model.ts";

const base = { source: "manual", year: 2026, dated: "issued", state: "issued", voided: null } as const;
export const mockupInvoice = {
  ...base, id: "manual:00000000-0000-4000-8000-000000000001", clientId: "northwind", contractId: "nw", number: "1", reference: "NW/2026/1",
  issuedOn: "2026-12-08", operationOn: "2026-10-31", period: "October 2026", currency: "USD", totalMinor: "360000", baseMinor: "360000",
  note: "Contract reference: Master Service Agreement No. 2026-09/EX dated 27 September 2026; Statement of Work dated 31 October 2026. Service period: 1–31 October 2026 (inclusive).\nPayment is due within 15 business days after the last of the following occurs: (i) both Parties sign the SOW, (ii) both Parties sign the corresponding Certificate of Acceptance, and (iii) the Customer receives this correctly issued invoice referencing the SOW.",
  lines: [{ description: "Backend development and integration services and deliverables identified in Section 6 of the SOW. The fee includes all consideration for the assignment of exclusive intellectual property rights under Section 5 of the SOW. No separate assignment fee is charged.",
    minor: "360000", vat: "client", rate: null, vatMinor: "0" }],
} as unknown as InvoiceView;
export const mockupParties: FormParties = {
  issuer: { name: "IVAN EJEMPLO SOLER", taxId: "X0000000T", address: "Carrer de l'Exemple, 12, 3º 2ª, 08000\nBarcelona, Spain", country: null },
  recipient: { name: "NORTHWIND DEVICES LLC", taxId: "400000000", address: "Example st., 2, Central district\nTbilisi, Georgia", country: "GE" },
  treatment: "non_eu", payment: { iban: "ES0000000000000000000000", bic: "EXAMESMMXXX", dueOn: "2026-12-29" },
};
export const spanishInvoice = {
  ...base, id: "manual:00000000-0000-4000-8000-000000000002", clientId: "cliente", contractId: "es", number: "7", reference: "ES/2026/7",
  issuedOn: "2026-12-08", period: "2026-11", currency: "EUR", totalMinor: "1060000", baseMinor: "1000000", note: "",
  retention: { rate: "15", minor: "150000" },
  lines: [{ description: "Servicios de desarrollo de software, noviembre de 2026", minor: "1000000", vat: "domestic", rate: "21", vatMinor: "210000" }],
} as unknown as InvoiceView;
export const spanishParties: FormParties = {
  issuer: { name: "IVAN EJEMPLO SOLER", taxId: "X0000000T", address: "Carrer de l'Exemple, 12, 3º 2ª, 08000 Barcelona", country: null },
  recipient: { name: "Cliente Ejemplo, S.L.", taxId: "B00000000", address: "Calle Ficticia, 1, 28001 Madrid", country: "ES" },
  treatment: "domestic", payment: { iban: "ES0000000000000000000000", bic: "EXAMESMMXXX", dueOn: "2026-12-23" },
};
/** A 29×29 matrix with the three finder squares and a checker inside: a stand-in for a version-3 QR code. */
export const fixtureQr = Array.from({ length: 29 }, (_, r) => Array.from({ length: 29 }, (_, c) => {
  const finder = (r0: number, c0: number) => r >= r0 && r < r0 + 7 && c >= c0 && c < c0 + 7
    && (r === r0 || r === r0 + 6 || c === c0 || c === c0 + 6 || (r >= r0 + 2 && r <= r0 + 4 && c >= c0 + 2 && c <= c0 + 4));
  if (r < 8 && c < 8 || r < 8 && c > 20 || r > 20 && c < 8) return finder(0, 0) || finder(0, 22) || finder(22, 0);
  return (r * 7 + c * 3) % 5 < 2;
}));
