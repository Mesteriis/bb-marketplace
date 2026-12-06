// A synthetic autónomo profile through the plugin's own RPC: a business, a client with an EUR contract settled on a
// BBVA account, bank receipts imported from CSV. No real names, accounts or amounts.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { setup } from "../server/fixture.ts";

export type Call = <T = any>(method: string, input?: object) => Promise<T>;
const business = { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } };

export async function settlementStand(t: TestContext, receipts: { id: string; date: string; amount: string }[], now = "2026-12-21T10:00:00Z") {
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
    // K1c: an invoice is issued only with the parties' addresses and the issuer's NIF (RD 1619/2012 art. 6.1.d, 6.1.e).
    { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "DE", taxId: "DE999999999", taxKind: "eu_business",
      address: "Musterstraße 1, 10115 Berlin" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: account });
  // K1b: the contract's invoice series; Ledger numbers its invoices `DEAL/<year>/<n>`.
  const series = { contractId: "deal", code: "DEAL" };
  await call("invoices.setSeries", { ...series, confirmation: (await call<{ token: string }>("invoices.previewSeries", series)).token });
  if (receipts.length) {
    const content = ["id,date,amount,currency,description", ...receipts.map(row => `${row.id},${row.date},${row.amount},EUR,Synthetic client payment`)]
      .join("\n") + "\n";
    const preview = await call<{ token: string }>("accounts.previewImport", { id: account, format: "csv", content });
    await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: preview.token });
  }
  const scope = { clientId: "client", contractId: "deal" };

  /**
   * The owner starts a year with 0 as the card does when the contract has no earlier document of that year (K1c: no
   * year starts by itself). A year already started, giving numbers, or with earlier documents is left as it is.
   */
  async function startEmptyYear(year: number, contractId = "deal") {
    const view = await call<{ code: string | null }>("invoices.series", { contractId });
    if (!view.code) return;
    const change = { contractId, code: view.code, lastBefore: { year, n: 0 } };
    let token: string;
    try {
      token = (await call<{ token: string; taken: number[] }>("invoices.previewSeries", change)).token;
    } catch {
      return;
    }
    await call("invoices.setSeries", { ...change, confirmation: token });
  }
  /** A manual invoice issued through its preview; `start` — the owner starts an empty year first (startEmptyYear). */
  async function issue(issuedOn: string, lines: { description: string; minor: string; vat?: string; rate?: string; compensation?: object }[],
    extra: object = {}, start = true) {
    if (start) await startEmptyYear(Number(issuedOn.slice(0, 4)), (extra as { contractId?: string }).contractId ?? "deal");
    const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { ...scope, issuedOn, period: null,
      currency: "EUR", note: "", lines: lines.map(line => ({ vat: "client", ...line })), ...extra } });
    const id = draft.id.slice("manual:".length);
    const { token: confirmation } = await call("invoices.previewIssue", { id });
    return call("invoices.issue", { id, confirmation });
  }
  /** A receipt spread as given, through its preview. */
  async function pay(operationId: string, allocations: { invoiceId: string; minor: string }[], feeMinor = "0", requestId = randomUUID()) {
    const input = { operation: { account, id: operationId }, ...scope, feeMinor, allocations };
    const { token: confirmation } = await call("settlements.previewPayment", input);
    return { input: { requestId, ...input, confirmation }, payment: await call("settlements.applyPayment", { requestId, ...input, confirmation }) };
  }
  /** The owner starts the series' year with the suggested last number before Ledger (K1c), as the card's dialog does. */
  async function startSeries(contractId = "deal") {
    const view = await call<{ code: string; start: { year: number; suggested: number } | null }>("invoices.series", { contractId });
    if (!view.start) return;
    const change = { contractId, code: view.code, lastBefore: { year: view.start.year, n: view.start.suggested } };
    await call("invoices.setSeries", { ...change, confirmation: (await call<{ token: string }>("invoices.previewSeries", change)).token });
  }
  /** The owner's correction of the register when the check shows a discrepancy (K1c: writes wait for it); dated today. */
  async function repair() {
    if ((await call<{ ok: boolean }>("settlements.check")).ok) return false;
    const on = new Date().toISOString().slice(0, 10);
    const { token: confirmation } = await call<{ token: string }>("settlements.previewRepair", { on });
    await call("settlements.repair", { requestId: randomUUID(), on, confirmation });
    return true;
  }
  return { ...host, call, token, account, scope, issue, pay, travel, startSeries, startEmptyYear, repair };
}
