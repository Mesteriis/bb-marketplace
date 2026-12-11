// «Документы и взаиморасчёты» of the chosen contract wired to `invoices.*`, `settlements.*` and the bank's unmatched
// receipts. Every write goes through its preview's token; request ids are made here once per action.
import { createElement as h, type ReactNode } from "react";
import { z } from "zod";
import { formatInvoiceNumber } from "../../../core/invoices/numbering.ts";
import { settlementSchemas as schemas } from "../../../core/settlements/contract.ts";
import { spainTaxRpcSchemas } from "../../../core/spain-tax/contract.ts";
import { SettlementsScreen, type SettlementsData } from "../../../ui/settlements/index.tsx";
import { bankRpcContract } from "../composition/bank-contract.ts";
import { downloadFinanceFile, FinanceBoundary, useFinanceData } from "./resource.ts";
import { requireSelection, type FinanceClient, type FinanceRpc } from "./rpc.ts";
import { LedgerClientError } from "../client/index.ts";

/** A draft refused by a rule of its lines (a quantity × price that is not the sum…): the server's own words, not «Данные не прошли проверку». */
async function drafted<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.code === "invalid" && error.reason) throw new Error(error.reason);
    throw error;
  }
}

type Contract = { id: string; clientId: string };
type PanelProps = { client: FinanceClient; contract: Contract; account: string | null; currency: string;
  /** The wide dashboard, W3b: the page's block above the settlements and the neighbouring sub-pages beside them. */
  lead?: ReactNode; near?: ReactNode };

export function SettlementsPanel({ client, ...props }: PanelProps) {
  return h(FinanceBoundary, {
    client, scope: "archive", selection: JSON.stringify([props.contract, props.account, props.currency]),
    render: rpc => h(SettlementsData, { ...props, rpc }),
  });
}

/** A request id (UUID v4); `randomUUID` exists only in secure contexts, `getRandomValues` everywhere. */
function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const manualId = (id: string) => {
  requireSelection(id.startsWith("manual:"));
  return id.slice("manual:".length);
};

function SettlementsData({ rpc, contract, account, currency, lead, near }: Omit<PanelProps, "client"> & { rpc: FinanceRpc }) {
  const scope = { clientId: contract.clientId, contractId: contract.id };
  const { data, refresh } = useFinanceData<SettlementsData>(async () => {
    const invoices = await rpc("invoices.list", scope, schemas["invoices.list"].output);
    requireSelection(invoices.every(row => row.contractId === contract.id));
    const { moves } = await rpc("settlements.moves", scope, schemas["settlements.moves"].output);
    const balances = await rpc("settlements.balances", { clientId: contract.clientId }, schemas["settlements.balances"].output);
    const open = await rpc("settlements.openInvoices", scope, schemas["settlements.openInvoices"].output);
    const check = await rpc("settlements.check", {}, schemas["settlements.check"].output);
    const receipts = account ? (await rpc("bank.unmatched", { account, ...scope }, bankRpcContract["bank.unmatched"].output))
      .filter(row => BigInt(row.minor) > 0n) : [];
    const rests: Record<string, string | null> = {};
    for (const invoice of invoices) {
      if (invoice.state === "draft") rests[invoice.id] = null;
      else rests[invoice.id] = moves.filter(move => move.invoiceId === invoice.id).reduce((sum, move) => sum + BigInt(move.minor), 0n).toString();
    }
    const saved = await rpc("invoices.series", { contractId: contract.id }, schemas["invoices.series"].output);
    // The number the next issue takes, made by the one function of the core.
    const series = { code: saved.code, lastBefore: saved.lastBefore, fixed: saved.fixed, nextReference: saved.next ? formatInvoiceNumber(saved.next) : null };
    const documents: Record<string, SettlementsData["documents"][string]> = {};
    for (const invoice of invoices.filter(row => row.state !== "draft" && row.reference)) {
      documents[invoice.id] = await rpc("invoices.documents", { invoiceId: invoice.id }, schemas["invoices.documents"].output);
    }
    const months = await rpc("invoices.monthsToInvoice", { contractId: contract.id }, schemas["invoices.monthsToInvoice"].output);
    const expenses = await rpc("invoices.dueExpenses", { clientId: contract.clientId, currency }, schemas["invoices.dueExpenses"].output);
    // A contract in another currency: the owner's rates of its invoices (fx income); none asked for a contract in EUR.
    const saleRates = currency === "EUR" ? undefined : Object.fromEntries((await rpc("spainTax.saleRates", {}, spainTaxRpcSchemas["spainTax.saleRates"].output))
      .filter(row => invoices.some(invoice => invoice.id === row.invoiceId)).map(({ invoiceId, ...rate }) => [invoiceId, rate]));
    const rateNotes = currency === "EUR" ? undefined : Object.fromEntries((await rpc("spainTax.autoRateNotes", {}, spainTaxRpcSchemas["spainTax.autoRateNotes"].output))
      .filter(row => invoices.some(invoice => invoice.id === row.invoiceId)).map(row => [row.invoiceId, row.note]));
    return { invoices, rests, moves, check, open, currency, series, documents, months, expenses,
      balances: balances.filter(row => row.contractId === contract.id), receipts, ...saleRates ? { saleRates } : {}, ...rateNotes ? { rateNotes } : {} };
  });
  return h(SettlementsScreen, {
    access: "allowed", clientId: contract.clientId, contractId: contract.id, data, lead, near,
    async onCreate(fields) {
      await drafted(rpc("invoices.createDraft", { requestId: uuid(), fields }, schemas["invoices.createDraft"].output));
      await refresh();
    },
    async onDraftFromMonth(month) {
      const draft = await rpc("invoices.draftFromMonth", { requestId: uuid(), contractId: contract.id, month }, schemas["invoices.draftFromMonth"].output);
      await refresh();
      return draft.id;
    },
    async onUpdate(id, revision, fields) {
      await drafted(rpc("invoices.updateDraft", { id: manualId(id), expectedRevision: revision, fields }, schemas["invoices.updateDraft"].output));
      await refresh();
    },
    async onPreviewIssue(id) {
      const preview = await rpc("invoices.previewIssue", { id: manualId(id) }, schemas["invoices.previewIssue"].output);
      return { token: preview.token, warnings: preview.warnings };
    },
    async onIssue(id, confirmation, acceptSpanishVat) {
      await rpc("invoices.issue", { id: manualId(id), confirmation, ...acceptSpanishVat ? { acceptSpanishVat: true as const } : {} },
        schemas["invoices.issue"].output);
      await refresh();
    },
    async onPreviewVoid(id, on, reason) {
      return (await rpc("invoices.previewVoid", { id: manualId(id), on, reason }, schemas["invoices.previewVoid"].output)).token;
    },
    async onVoid(id, on, reason, confirmation) {
      await rpc("invoices.void", { requestId: uuid(), id: manualId(id), on, reason, confirmation }, schemas["invoices.void"].output);
      await refresh();
    },
    async onProposeSaleRate(invoiceId) {
      return rpc("spainTax.proposeSaleRate", { invoiceId }, spainTaxRpcSchemas["spainTax.proposeSaleRate"].output);
    },
    async onSetSaleRate(invoiceId, rate) {
      await rpc("spainTax.setSaleRate", { invoiceId, ...rate }, spainTaxRpcSchemas["spainTax.setSaleRate"].output);
      await refresh();
    },
    async onPropose(receipt, feeMinor, coveredMinor) {
      return (await rpc("settlements.proposeAllocation", { operation: { account: receipt.account, id: receipt.id }, ...scope, feeMinor,
        ...coveredMinor ? { coveredMinor } : {} },
        schemas["settlements.proposeAllocation"].output)).allocations;
    },
    async onPreviewPayment(receipt, feeMinor, allocations, coveredMinor) {
      const preview = await rpc("settlements.previewPayment", { operation: { account: receipt.account, id: receipt.id }, ...scope, feeMinor,
        ...coveredMinor ? { coveredMinor } : {}, allocations }, schemas["settlements.previewPayment"].output);
      // A receipt in EUR against another currency: the fee entered is the bank's, kept for the link as the owner typed it.
      return { allocations: preview.allocations, advanceMinor: preview.advanceMinor, token: preview.token, feeMinor: preview.bank?.feeMinor ?? preview.feeMinor,
        // What the owner should know before confirming (a receipt dated before an invoice it pays: a prepayment).
        warnings: preview.warnings, ...preview.bank ? { coveredMinor, bank: preview.bank, rate: preview.rate } : {} };
    },
    async onApplyPayment(receipt, preview, allocations) {
      await rpc("settlements.applyPayment", { requestId: uuid(), operation: { account: receipt.account, id: receipt.id }, ...scope,
        feeMinor: preview.feeMinor, ...preview.coveredMinor ? { coveredMinor: preview.coveredMinor } : {}, allocations, confirmation: preview.token },
        schemas["settlements.applyPayment"].output);
      await refresh();
    },
    async onPreviewOffset(invoiceId, minor, on) {
      return rpc("settlements.previewOffset", { ...scope, invoiceId, minor, on }, schemas["settlements.previewOffset"].output);
    },
    async onPreviewRepair(on) {
      return rpc("settlements.previewRepair", { on }, schemas["settlements.previewRepair"].output);
    },
    async onRepair(on, confirmation) {
      await rpc("settlements.repair", { requestId: uuid(), on, confirmation }, schemas["settlements.repair"].output);
      await refresh();
    },
    async onPreviewNumber(conflict, choice) {
      return rpc("settlements.previewNumber", { contractId: conflict.contractId, year: conflict.year, number: conflict.number, choice },
        schemas["settlements.previewNumber"].output);
    },
    async onDecideNumber(conflict, choice, confirmation) {
      await rpc("settlements.decideNumber", { requestId: uuid(), contractId: conflict.contractId, year: conflict.year, number: conflict.number,
        choice, confirmation }, schemas["settlements.decideNumber"].output);
      await refresh();
    },
    async onPreviewRectify(invoiceId, on, reason, lines, ground) {
      return rpc("invoices.previewRectify", { id: manualId(invoiceId), on, reason, lines, ...ground ? { ground } : {} }, schemas["invoices.previewRectify"].output);
    },
    async onRectify(invoiceId, on, reason, lines, confirmation, ground) {
      await rpc("invoices.rectify", { requestId: uuid(), id: manualId(invoiceId), on, reason, lines, confirmation, ...ground ? { ground } : {} },
        schemas["invoices.rectify"].output);
      await refresh();
    },
    async onPrint(id) {
      const file = await rpc("invoices.print", { id }, schemas["invoices.print"].output);
      downloadFinanceFile(file.name, file.contentBase64, "application/pdf");
    },
    async onPreviewDocument(invoiceId, kind, on) {
      const preview = await rpc("invoices.previewDocument", { invoiceId, kind, on }, schemas["invoices.previewDocument"].output);
      return { number: preview.number, content: preview.content, token: preview.token };
    },
    async onCreateDocument(invoiceId, kind, on, confirmation) {
      const made = await rpc("invoices.createDocument", { requestId: uuid(), invoiceId, kind, on, confirmation }, schemas["invoices.createDocument"].output);
      await refresh();
      return made.id;
    },
    async onPreviewUnlink(paymentId, on, reason) {
      const preview = await rpc("settlements.previewUnlink", { paymentId, on, reason }, schemas["settlements.previewUnlink"].output);
      return { moves: preview.moves.map(move => ({ date: move.date, kind: move.kind, minor: move.minor, currency: move.currency })), token: preview.token };
    },
    async onUnlink(paymentId, on, reason, confirmation) {
      await rpc("settlements.unlink", { requestId: uuid(), paymentId, on, reason, confirmation }, z.unknown());
      await refresh();
    },
    async onOffset(invoiceId, minor, on, confirmation) {
      await rpc("settlements.offset", { requestId: uuid(), ...scope, invoiceId, minor, on, confirmation }, z.unknown());
      await refresh();
    },
  });
}
