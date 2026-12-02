import { bankRpcContract } from "../composition/bank-contract.ts";
import type { AccountingSelection } from "../reconciliation/accounting.ts";
import { z } from "zod";
import { archiveRecord } from "../../../core/tax-archive/model.ts";
import { compare, comparisonResult, scopedLinkAnnualPayment, scopedMatchPayment, paymentMatch, type SavedForecast } from "../../../core/tax-planning/model.ts";
import type { TaxPlanningOperations } from "../../../ui/tax-planning/contracts.ts";
import { requireSelection, type FinanceRpc } from "./rpc.ts";

const archivePage = z.object({ items: z.array(archiveRecord), next: z.int().positive().nullable() });

export function taxPayments(rpc: FinanceRpc, accounts: readonly string[], version: (id: string) => SavedForecast, context?: AccountingSelection) {
  async function* records(kind: "period" | "declaration" | "payment", periodId?: string) {
    let after: number | null = 0;
    while (after !== null) {
      const cursor: number = after;
      const page = await rpc("taxArchive.list", { kind, periodId, after: cursor, limit: 100 }, archivePage);
      requireSelection(page.next === null || page.next > cursor);
      for (const row of page.items) {
        requireSelection(row.kind === kind && (row.kind === "period" || row.periodId === periodId));
        yield row;
      }
      after = page.next;
    }
  }

  async function annualChoices(id: string) {
    const forecast = version(id);
    const { basis, rule, period, forms, deadline } = forecast.result;
    if (basis.kind !== "confirmed" || rule.id !== "vat-annual" || forms.length || !period || !deadline) return [];
    for await (const row of records("period")) {
      if (row.kind !== "period" || row.taxpayerId !== forecast.selection.taxpayerId || row.year !== period.year || row.code !== "0A") continue;
      const declarations = new Set<string>();
      for await (const declaration of records("declaration", row.id)) {
        if (declaration.kind === "declaration" && !["100", "390"].includes(declaration.model)) declarations.add(declaration.id);
      }
      const payments = [];
      for await (const payment of records("payment", row.id)) {
        if (payment.kind === "payment" && declarations.has(payment.declarationId)) {
          const { id, paidOn, minor, reference } = payment;
          payments.push({ id, paidOn, minor, reference });
        }
      }
      return payments;
    }
    return [];
  }

  async function bankChoices(selection: z.output<typeof compare>, paymentId: string, account: string) {
    version(selection.id);
    requireSelection(accounts.includes(account));
    const data = await rpc("taxPlanning.compare", { ...selection, clientId: context?.clientId ?? selection.clientId }, comparisonResult);
    const payment = data.payments.find(row => row.id === paymentId && !row.bank);
    if (!payment) return [];
    const operations = await rpc("bank.unmatched", { account, ...context }, bankRpcContract["bank.unmatched"].output);
    return operations
      .filter(row => row.account === account && row.currency === "EUR" && row.date === payment.paidOn &&
        BigInt(row.minor) === -BigInt(payment.minor))
      .map(row => ({ id: row.id, label: row.description ? `${row.id} · ${row.description}` : row.id }));
  }

  return {
    accounts, bankChoices, annualChoices,
    async match(selection, input) {
      requireSelection((await bankChoices(selection, input.paymentId, input.account)).some(row => row.id === input.operationId));
      const saved = await rpc("taxPlanning.matchPayment", scopedMatchPayment.parse({ ...input, clientId: context?.clientId ?? selection.clientId }), paymentMatch);
      requireSelection(saved.paymentId === input.paymentId && saved.account === input.account && saved.operationId === input.operationId);
    },
    async linkAnnual(input) {
      requireSelection((await annualChoices(input.id)).some(row => row.id === input.paymentId));
      requireSelection(await rpc("taxPlanning.linkAnnualPayment", scopedLinkAnnualPayment.parse({ ...input, clientId: context?.clientId }), z.boolean()));
    },
  } satisfies NonNullable<TaxPlanningOperations["payments"]>;
}
