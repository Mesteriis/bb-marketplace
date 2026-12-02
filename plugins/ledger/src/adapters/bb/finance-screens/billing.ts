import { createElement as h, useRef } from "react";
import type { z } from "zod";
import { billingSchemas as schemas, type BillingKey, type manualInput, type selection } from "../../../core/billing/contracts.ts";
import { MonthClose, OutgoingInvoices, type MonthCloseProps, type OutgoingInvoicesProps } from "../../../ui/billing-archive/index.ts";
import { button, useScreenAction } from "../../../ui/billing-archive/controls.ts";
import { LedgerClientError } from "../client/errors.ts";
import { FinanceBoundary, downloadFinanceFile, useFinanceData } from "./resource.ts";
import { requireSelection, type FinanceClient, type FinanceRpc } from "./rpc.ts";

type BillingSelection = z.infer<typeof selection>;
type Party = { clientId: string; contract: { id: string; clientId: string } };
type ClosePanelProps = Party & {
  client: FinanceClient;
  month: string;
  compensations: BillingSelection["compensations"];
  confirmationId?: string;
  manualRates?: z.infer<typeof manualInput>;
  projectName: (id: string) => string;
  closeAllowed?: boolean;
};

function matches(key: BillingKey, value: BillingKey) {
  return key.contractId === value.contractId && key.month === value.month;
}

export function MonthClosePanel({ client, ...props }: ClosePanelProps) {
  return h(FinanceBoundary, {
    client, scope: "time",
    selection: JSON.stringify([props.clientId, props.contract, props.month, props.compensations, props.confirmationId, props.manualRates]),
    render: rpc => h(CloseData, { ...props, rpc }),
  });
}

function CloseData({ rpc, clientId, contract, month, compensations, confirmationId, manualRates, projectName, closeAllowed }: Omit<ClosePanelProps, "client"> & { rpc: FinanceRpc }) {
  const confirmation = useRef(confirmationId);
  const action = useScreenAction();
  const key = { contractId: contract.id, month };
  const { data, refresh } = useFinanceData<Extract<MonthCloseProps["data"], { status: "ready" }>["value"]>(async () => {
    requireSelection(contract.clientId === clientId);
    const selection = schemas["billing.preview"].input.parse({ ...key, compensations, confirmationId: confirmation.current });
    const preview = await rpc("billing.preview", selection, schemas["billing.preview"].output);
    const latest = await rpc("billing.latest", key, schemas["billing.latest"].output);
    requireSelection(preview.calculation.month === month && preview.calculation.contract.contractId === contract.id
      && (latest === null ? preview.savedVersion === 0 : matches(key, latest) && preview.savedVersion === latest.version));
    return { kind: "preview", selection, preview, latest };
  });
  return h("div", null, h(MonthClose, {
    access: "allowed", data, projectName, closeAllowed,
    async onClose(input) {
      requireSelection(closeAllowed !== false && data.status === "ready" && data.value.kind === "preview"
        && JSON.stringify(schemas["billing.close"].input.parse(input)) === JSON.stringify(
          schemas["billing.close"].input.parse({ ...data.value.selection, expectedVersion: data.value.preview.savedVersion, expectedDigest: data.value.preview.digest }),
        ));
      try {
        const saved = await rpc("billing.close", input, schemas["billing.close"].output);
        requireSelection(matches(key, saved));
        return saved;
      } finally {
        await refresh();
      }
    },
  }), manualRates && data.status === "error" && contract.clientId === clientId
    && button("Подтвердить ручной курс", () => void action.run(async () => {
      const input = schemas["billing.confirmRates"].input.parse({ ...key, snapshot: manualRates });
      const confirmed = await rpc("billing.confirmRates", input, schemas["billing.confirmRates"].output);
      confirmation.current = confirmed.id;
      await refresh();
      return "Курс подтверждён";
    }), action.busy), action.feedback);
}

type InvoicePanelProps = Party & { client: FinanceClient; months: readonly string[]; archive: string };

export function OutgoingInvoicesPanel({ client, ...props }: InvoicePanelProps) {
  return h(FinanceBoundary, {
    client, scope: "time",
    selection: JSON.stringify([props.clientId, props.contract, props.months, props.archive]),
    render: rpc => h(InvoiceData, { ...props, rpc }),
  });
}

function InvoiceData({ rpc, clientId, contract, months, archive }: Omit<InvoicePanelProps, "client"> & { rpc: FinanceRpc }) {
  type Invoices = Extract<OutgoingInvoicesProps["data"], { status: "ready" }>["value"];
  const { data, refresh } = useFinanceData<Invoices>(async () => {
    requireSelection(contract.clientId === clientId);
    const versions: Invoices["versions"][number][] = [];
    const historical: Invoices["historical"][number][] = [];
    for (const month of new Set(months)) {
      const key = schemas["billing.latest"].input.parse({ contractId: contract.id, month });
      const latest = await rpc("billing.latest", key, schemas["billing.latest"].output);
      if (latest) {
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
      }
      // This RPC serves the single archived invoice for the agreed October 2026 close.
      if (month === "2026-10") {
        try {
          const { contentBase64: _file, ...record } = await rpc("billing.historical", key, schemas["billing.historical"].output);
          if (record.archive === archive) historical.push({ ...key, ...record });
        } catch (error) {
          if (!(error instanceof LedgerClientError && error.code === "not_found")) throw error;
        }
      }
    }
    return { versions, historical };
  });
  return h(OutgoingInvoices, {
    access: "allowed", data,
    async onAttach(input) {
      const version = data.status === "ready" && data.value.versions.find(({ close }) => matches(close, input) && close.version === input.version);
      requireSelection(!!version && version.documents.status === "ready" &&
        version.close.calculation.contract.issuanceChannel === input.channel);
      const issued = version.documents.value.find(item => item.kind === "issued");
      requireSelection(input.kind === "issued" ? !issued && data.status === "ready" &&
        data.value.versions.find(({ close }) => matches(close, input))?.close.version === input.version :
        !!issued && issued.number === input.number && issued.issuedOn === input.issuedOn && issued.reference === input.reference);
      const recorded = await rpc("billing.attach", schemas["billing.attach"].input.parse(input), schemas["billing.attach"].output);
      requireSelection(matches(recorded, input) && recorded.version === input.version && recorded.kind === input.kind);
      await refresh();
    },
    async onOpenDraft(input) {
      requireSelection(data.status === "ready" && data.value.versions.some(({ close }) => matches(close, input) && close.version === input.version));
      const file = await rpc("billing.preparePdf", input, schemas["billing.preparePdf"].output);
      rpc.assertCurrent();
      downloadFinanceFile(`invoice-${input.month}-draft-v${input.version}.pdf`, file.contentBase64, "application/pdf");
    },
    async onOpenOriginal(input) {
      const bundle = data.status === "ready" && data.value.versions.find(({ close }) => matches(close, input) && close.version === input.version);
      const document = bundle && bundle.documents.status === "ready" && bundle.documents.value.find(item => item.revision === input.revision);
      if (!document) throw new LedgerClientError("invalid");
      const file = await rpc("billing.file", input, schemas["billing.file"].output);
      requireSelection(file.sha256 === document.sha256);
      rpc.assertCurrent();
      downloadFinanceFile(document.name, file.contentBase64, "application/pdf");
    },
    async onOpenHistorical(input) {
      const record = data.status === "ready" && data.value.historical.find(item => matches(input, item));
      if (!record) throw new LedgerClientError("invalid");
      const file = await rpc("billing.historical", input, schemas["billing.historical"].output);
      requireSelection(file.archive === archive && file.sha256 === record.sha256);
      rpc.assertCurrent();
      downloadFinanceFile(`invoice-${file.number}.pdf`, file.contentBase64, "application/pdf");
    },
  });
}
