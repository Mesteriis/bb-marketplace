// «Новый счёт» of the top bar: the sheet that drafts, previews and issues an invoice from any screen. It calls what
// «Счета» calls (`invoices.createDraft`, `updateDraft`, `previewIssue`, `issue`, `series`) and nothing else that writes.
import { civilDay } from "../../../core/time/calendar.ts";
import { formatInvoiceNumber } from "../../../core/invoices/numbering.ts";
import { settlement } from "../../../core/registry/model.ts";
import { settlementSchemas } from "../../../core/settlements/contract.ts";
import { InvoiceSheet } from "../../../ui/invoice-sheet/index.tsx";
import { contractOptions } from "../../../ui/invoice-sheet/model.ts";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { sessionRegistry } from "./context-bar.tsx";
import type { LedgerScreenProps } from "./index.ts";
import { registrySchema } from "./registry-catalog.ts";

/** The sheet shows the server's own refusal (a stale preview, a closed period), not the generic «данные изменились». */
async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}

/** A manual invoice's id as the RPCs take it. */
const manualId = (id: string) => id.startsWith("manual:") ? id.slice("manual:".length) : id;

export function ConnectedInvoiceSheet({ call, session, context, setContext, navigate, onClose }: LedgerScreenProps & { onClose(changed: boolean): void }) {
  const { data } = useFinanceData(async () => {
    const registry = registrySchema.parse(await sessionRegistry(session, call));
    const contracts = registry.contracts.flatMap(row => row.kind === "contract" ? [{ id: row.id, clientId: row.clientId, reference: row.reference }] : []);
    const bindings = new Map(await Promise.all(contracts.map(async row =>
      [row.id, settlement.nullable().parse(await call("registry.settlementForContract", { clientId: row.clientId, contractId: row.id }))] as const)));
    return { today: civilDay(new Date(), registry.timeZone),
      options: contractOptions(registry.clients.flatMap(row => row.kind === "client" ? [{ id: row.id, name: row.name }] : []), contracts, bindings) };
  });
  return <InvoiceSheet
    contracts={data.status === "ready" ? { status: "ready", value: data.value.options } : data}
    initial={context.contract?.id} client={context.client?.id} today={data.status === "ready" ? data.value.today : ""}
    onDraft={async (_contract, fields, saved) => saved
      ? settlementSchemas["invoices.updateDraft"].output.parse(await explained(call("invoices.updateDraft", { id: manualId(saved.id), expectedRevision: saved.revision, fields })))
      : settlementSchemas["invoices.createDraft"].output.parse(await explained(call("invoices.createDraft", { requestId: crypto.randomUUID(), fields })))}
    onPreview={async (contract, invoice) => {
      const preview = settlementSchemas["invoices.previewIssue"].output.parse(await explained(call("invoices.previewIssue", { id: manualId(invoice.id) })));
      // The number the issue will take, made by the one function of the core — as «Счета» shows it.
      const series = settlementSchemas["invoices.series"].output.parse(await call("invoices.series", { contractId: contract.contractId }));
      return { ...preview, nextReference: series.next ? formatInvoiceNumber(series.next) : null };
    }}
    onIssue={async (invoice, confirmation, accept) => settlementSchemas["invoices.issue"].output.parse(
      await explained(call("invoices.issue", { id: manualId(invoice.id), confirmation, ...accept ? { acceptSpanishVat: true as const } : {} })))}
    onOpenInvoices={contract => {
      setContext(current => ({ ...current, client: { id: contract.clientId, label: contract.clientName },
        contract: { id: contract.contractId, label: contract.reference }, project: undefined }));
      navigate("invoices");
    }}
    onClose={onClose} />;
}
