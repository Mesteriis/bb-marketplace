import { createElement as h } from "react";
import { issuanceChannel } from "../../../core/billing/calculation.ts";
import { billingSchemas as schemas, type BillingKey } from "../../../core/billing/contracts.ts";
import type { InvoiceKey } from "../../../core/reconciliation/invoice.ts";
import { InvoiceYear, type InvoiceYearData } from "../../../ui/billing-archive/index.ts";
import { invoiceKeyId, type Balance, type LedgerInvoice, type Outgoing } from "../../../ui/billing-archive/invoice-year.ts";
import { bankRpcContract } from "../composition/bank-contract.ts";
import { settlementSchemas } from "../../../core/settlements/contract.ts";
import { LedgerClientError } from "../client/errors.ts";
import { FinanceBoundary, downloadFinanceFile, useFinanceData } from "./resource.ts";
import { mapLimited } from "./limited.ts";
import { requireSelection, type FinanceClient, type FinanceRpc } from "./rpc.ts";

type Contract = { id: string; clientId: string };
type PanelProps = {
  client: FinanceClient;
  /** The chosen autónomo contract: its outgoing invoices join the table. */
  contract?: Contract;
  /** The archive of the MacTower invoices to show: the contract's, or every unassigned one without a client. */
  showImported: boolean;
  year: number;
  onYear(year: number): void;
  /** The archive name Ledger issues invoices under, for payment states. */
  issuedArchive: string;
  /** Invoices linked to the bank reconciliation for this selection; only these get a payment state. */
  payable: readonly InvoiceKey[];
  outgoingNote?: string;
};

function matches(key: BillingKey, value: BillingKey) {
  return key.contractId === value.contractId && key.month === value.month;
}

/** «Счета» for a year: outgoing invoices, the MacTower archive and their payment states, read with the existing RPCs. */
export function InvoiceYearPanel({ client, ...props }: PanelProps) {
  return h(FinanceBoundary, {
    client, scope: "time",
    selection: JSON.stringify([props.contract, props.showImported, props.year, props.payable]),
    render: rpc => h(InvoiceYearData, { ...props, rpc }),
  });
}

async function outgoingOf(rpc: FinanceRpc, contract: Contract, year: number) {
  // The months are read side by side, four at a time; a stale year's answers are dropped by rpc as before.
  const months = await mapLimited(Array.from({ length: 12 }, (_, index) => index + 1), 4, async index => {
    const versions: Outgoing[] = [];
    const key = schemas["billing.latest"].input.parse({ contractId: contract.id, month: `${year}-${String(index).padStart(2, "0")}` });
    const latest = await rpc("billing.latest", key, schemas["billing.latest"].output);
    if (!latest) return versions;
    requireSelection(matches(key, latest));
    for (let version = latest.version; version > 0; version--) {
      const versionKey = { ...key, version };
      const close = version === latest.version ? latest : await rpc("billing.version", versionKey, schemas["billing.version"].output);
      requireSelection(matches(key, close) && close.version === version);
      try {
        const documents = await rpc("billing.documents", versionKey, schemas["billing.documents"].output);
        requireSelection(documents.every(item => matches(key, item) && item.version === version));
        versions.push({ close, documents: { status: "ready", value: documents } });
      } catch (error) {
        rpc.assertCurrent();
        versions.push({ close, documents: { status: "error", message: error instanceof Error ? error.message : "Оригиналы недоступны." } });
      }
    }
    return versions;
  });
  return months.flat();
}

function InvoiceYearData({ rpc, contract, showImported, year, onYear, issuedArchive, payable, outgoingNote }:
  Omit<PanelProps, "client"> & { rpc: FinanceRpc }) {
  const { data, refresh } = useFinanceData<InvoiceYearData>(async () => {
    const outgoing = contract ? await outgoingOf(rpc, contract, year) : [];
    const problems: string[] = [];
    let imported: InvoiceYearData["imported"] = [];
    if (showImported) {
      imported = (await rpc("billing.importedList", contract ? { contractId: contract.id } : {}, schemas["billing.importedList"].output))
        .filter(invoice => invoice.period.startsWith(`${year}-`));
    }
    // Payment states only for invoices the reconciliation knows; a refusal leaves the plain state.
    const balances = new Map<string, Balance>();
    const wanted = new Set([
      ...imported.map(invoice => invoiceKeyId(invoice.archive, invoice.year, invoice.number)),
      ...outgoing.flatMap(({ documents }) => documents.status === "ready" ? documents.value.filter(item => item.kind === "issued")
        .map(item => invoiceKeyId(issuedArchive, Number(item.issuedOn.slice(0, 4)), item.number)) : []),
    ]);
    for (const key of payable) {
      const id = invoiceKeyId(key.archive, key.year, key.number);
      if (!wanted.has(id)) continue;
      try {
        const balance = await rpc("bank.balance", { ...key, ...contract ? { clientId: contract.clientId, contractId: contract.id } : {} },
          bankRpcContract["bank.balance"].output);
        balances.set(id, balance);
      } catch {
        rpc.assertCurrent();
        problems.push("Состояние оплаты части счетов недоступно.");
        break;
      }
    }
    // Invoices issued in Ledger (K1 audit): the same catalog as «Документы и взаиморасчёты»; without access, a note.
    const ledger: LedgerInvoice[] = [];
    if (contract) {
      try {
        const views = (await rpc("invoices.list", { clientId: contract.clientId, contractId: contract.id }, settlementSchemas["invoices.list"].output))
          .filter(row => row.source === "manual" && row.state !== "draft" && row.issuedOn.startsWith(`${year}-`));
        for (const view of views) {
          const total = (BigInt(view.totalMinor) + (view.rectifications ?? []).reduce((sum, row) => sum + BigInt(row.amountMinor), 0n)).toString();
          const rest = view.state === "void" ? null : (await rpc("invoices.get", { id: view.id }, settlementSchemas["invoices.get"].output)).restMinor;
          ledger.push({ id: view.id, reference: view.reference ?? view.number, issuedOn: view.issuedOn, period: view.period, currency: view.currency,
            months: view.lines.flatMap(line => line.calculation ? [line.calculation.month] : []), totalMinor: total,
            state: rest === null ? "Аннулирован" : BigInt(rest ?? "0") <= 0n ? "Оплачен" : BigInt(rest ?? "0") < BigInt(total) ? "Оплачен частично" : "Выставлен" });
        }
      } catch {
        rpc.assertCurrent();
        problems.push("Счета, выпущенные в Ledger, недоступны: нужен доступ к «Документам и взаиморасчётам».");
      }
    }
    return { outgoing, imported, balances, issuedArchive, problems, ledger };
  });
  return h(InvoiceYear, {
    access: "allowed", year, onYear, data, outgoingNote,
    async onAttach(input) {
      const version = data.status === "ready" && data.value.outgoing.find(({ close }) => matches(close, input) && close.version === input.version);
      requireSelection(!!version && version.documents.status === "ready" && issuanceChannel(version.close.calculation) === input.channel);
      const issued = version.documents.value.find(item => item.kind === "issued");
      requireSelection(input.kind === "issued" ? !issued && data.status === "ready" &&
        Math.max(...data.value.outgoing.filter(({ close }) => matches(close, input)).map(({ close }) => close.version)) === input.version :
        !!issued && issued.number === input.number && issued.issuedOn === input.issuedOn && issued.reference === input.reference);
      const recorded = await rpc("billing.attach", schemas["billing.attach"].input.parse(input), schemas["billing.attach"].output);
      requireSelection(matches(recorded, input) && recorded.version === input.version && recorded.kind === input.kind);
      await refresh();
    },
    async onOpenDraft(input) {
      requireSelection(data.status === "ready" && data.value.outgoing.some(({ close }) => matches(close, input) && close.version === input.version));
      const file = await rpc("billing.preparePdf", input, schemas["billing.preparePdf"].output);
      rpc.assertCurrent();
      downloadFinanceFile(`invoice-${input.month}-draft-v${input.version}.pdf`, file.contentBase64, "application/pdf");
    },
    async onOpenOriginal(input) {
      const bundle = data.status === "ready" && data.value.outgoing.find(({ close }) => matches(close, input) && close.version === input.version);
      const document = bundle && bundle.documents.status === "ready" && bundle.documents.value.find(item => item.revision === input.revision);
      if (!document) throw new LedgerClientError("invalid");
      const file = await rpc("billing.file", input, schemas["billing.file"].output);
      requireSelection(file.sha256 === document.sha256);
      rpc.assertCurrent();
      downloadFinanceFile(document.name, file.contentBase64, "application/pdf");
    },
    async onOpenLedger(id) {
      const file = await rpc("invoices.print", { id }, settlementSchemas["invoices.print"].output);
      rpc.assertCurrent();
      downloadFinanceFile(file.name, file.contentBase64, "application/pdf");
    },
    async onOpenImported({ archive, year: invoiceYear, number, sha256 }) {
      const file = await rpc("billing.importedFile", { archive, year: invoiceYear, number, ...contract ? { contractId: contract.id } : {} },
        schemas["billing.importedFile"].output);
      requireSelection(file.sha256 === sha256);
      rpc.assertCurrent();
      downloadFinanceFile(`invoice-${invoiceYear}-${number}.pdf`, file.contentBase64, "application/pdf");
    },
  });
}
