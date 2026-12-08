// FX income: a synthetic autónomo with a client outside the EU (Georgia, B2B) whose contract is settled in USD on the
// owner's EUR account at BBVA — the bank converts the client's dollars. No real names, accounts or amounts.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { setup } from "../server/fixture.ts";

export type Call = <T = any>(method: string, input?: object) => Promise<T>;
const business = { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } };

export async function fxStand(t: TestContext, receipts: { id: string; date: string; amount: string }[], now = "2026-11-03T10:00:00Z") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const host = await setup(t);
  let token = await host.unlock();
  const call: Call = (method, input = {}) => host.rpc(method, { token, ...input }) as never;
  /** Moves the stand's clock to `day` (10:00 UTC) and opens a fresh owner session there. */
  async function travel(day: string) {
    t.mock.timers.setTime(Date.parse(`${day}T10:00:00Z`));
    token = await host.unlock();
  }
  const { id: account } = await call<{ id: string }>("accounts.create", business);
  for (const row of [
    { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "devco", businessId: "biz", name: "Synthetic Devices LLC", country: "GE", taxId: "GE000000000", taxKind: "non_eu_business",
      address: "1 Synthetic Avenue, 0100 Tbilisi" },
    { kind: "contract", id: "devco", clientId: "devco", reference: "MSA 2026-01/SY", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "devco", contractId: "devco", contour: "autonomo", currency: "USD", accountId: account });
  const series = { contractId: "devco", code: "DEV", lastBefore: { year: 2026, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call<{ token: string }>("invoices.previewSeries", series)).token });
  if (receipts.length) {
    const content = ["id,date,amount,currency,description", ...receipts.map(row => `${row.id},${row.date},${row.amount},EUR,Synthetic devices payment`)]
      .join("\n") + "\n";
    const preview = await call<{ token: string }>("accounts.previewImport", { id: account, format: "csv", content });
    await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: preview.token });
  }
  const scope = { clientId: "devco", contractId: "devco" };
  /** A manual USD invoice issued through its preview. */
  async function issue(issuedOn: string, lines: { description: string; minor: string }[], period: string | null = null) {
    const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { ...scope, issuedOn, period,
      currency: "USD", note: "", lines: lines.map(line => ({ vat: "client", ...line })) } });
    const id = draft.id.slice("manual:".length);
    const { token: confirmation } = await call("invoices.previewIssue", { id });
    return call("invoices.issue", { id, confirmation });
  }
  return { ...host, call, account, scope, issue, travel };
}

/**
 * Slice 2b: one EUR account at BBVA settles two contracts of the autónomo — a client paying in EUR (contract `acme`,
 * bound first, with bank history imported) and the client outside the EU invoiced in USD (contract `devco`, bound to
 * the same account afterwards). Synthetic.
 */
export async function sharedStand(t: TestContext, receipts: { id: string; date: string; amount: string }[], now = "2026-11-25T10:00:00Z") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const host = await setup(t);
  const token = await host.unlock();
  const call: Call = (method, input = {}) => host.rpc(method, { token, ...input }) as never;
  const { id: account } = await call<{ id: string }>("accounts.create", business);
  for (const row of [
    { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "acme", businessId: "biz", name: "Synthetic Corp", country: "US", taxId: "US000000000", taxKind: "non_eu_business",
      address: "1 Synthetic Street, Austin TX" },
    { kind: "contract", id: "acme", clientId: "acme", reference: "Services 2025", conversion: { kind: "none" } },
    { kind: "client", id: "devco", businessId: "biz", name: "Synthetic Devices LLC", country: "GE", taxId: "GE000000000", taxKind: "non_eu_business",
      address: "1 Synthetic Avenue, 0100 Tbilisi" },
    { kind: "contract", id: "devco", clientId: "devco", reference: "MSA 2026-01/SY", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "acme", contractId: "acme", contour: "autonomo", currency: "EUR", accountId: account });
  for (const [contractId, code] of [["acme", "ACME"], ["devco", "DEV"]]) {
    const series = { contractId, code, lastBefore: { year: 2026, n: 0 } };
    await call("invoices.setSeries", { ...series, confirmation: (await call<{ token: string }>("invoices.previewSeries", series)).token });
  }
  async function importReceipts(rows: { id: string; date: string; amount: string }[]) {
    const content = ["id,date,amount,currency,description", ...rows.map(row => `${row.id},${row.date},${row.amount},EUR,Synthetic payment`)].join("\n") + "\n";
    const preview = await call<{ token: string; counts: object }>("accounts.previewImport", { id: account, format: "csv", content });
    await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: preview.token });
    return preview;
  }
  if (receipts.length) await importReceipts(receipts);
  const bindDevco = () => call("registry.setSettlement", { clientId: "devco", contractId: "devco", contour: "autonomo", currency: "USD", accountId: account });
  async function issue(contractId: "acme" | "devco", issuedOn: string, minor: string) {
    const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: contractId, contractId, issuedOn, period: null,
      currency: contractId === "acme" ? "EUR" : "USD", note: "", lines: [{ vat: "client", description: "Development", minor }] } });
    const id = draft.id.slice("manual:".length);
    const { token: confirmation } = await call("invoices.previewIssue", { id });
    return call("invoices.issue", { id, confirmation });
  }
  return { ...host, call, account, importReceipts, bindDevco, issue };
}
