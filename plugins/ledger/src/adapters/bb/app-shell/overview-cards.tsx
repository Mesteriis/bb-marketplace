// The two cards of «Обзор», stage B: what waits for the owner («Требует внимания») and the clients' invoices («Счета и
// поступления»). Reads that exist, each on its own, so a slow or failed one never holds the others; nothing is written.
import { settlementSchemas } from "../../../core/settlements/contract.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import { Attention } from "../../../ui/overview/attention.ts";
import { InvoicesCard, type InvoicesData } from "../../../ui/overview/invoices-card.ts";
import { invoiceRows, latestInvoices, receivedLine, receivedOf } from "../../../ui/overview/invoices-model.ts";
import { useLiveFinanceData } from "../finance-screens/resource.ts";
import { useAttentionSources } from "./attention-sources.ts";
import type { LedgerScreenProps } from "./index.ts";

type Props = Pick<LedgerScreenProps, "call" | "session" | "navigate" | "setContext">;
/** «Требует внимания»: seven sources, one row each. The contracts' rows need the registry right; without it they are silent. */
export function OverviewAttention(props: Props) {
  const { sources, open } = useAttentionSources(props);
  return <Attention sources={sources} onOpen={open} />;
}

/**
 * «Счета и поступления»: the latest invoices with what is left to pay and the month's payments. `expected` — the
 * cashflow's «Ожидаемые поступления по счетам», so the card and the figure above it say one sum.
 */
export function OverviewInvoices({ call, navigate, clients, today, expected }: Pick<Props, "call" | "navigate"> & {
  clients: ReadonlyMap<string, string>; today: string; expected: Resource<string>;
}) {
  const { data } = useLiveFinanceData(async () => {
    const list = settlementSchemas["invoices.list"].output.parse(await call("invoices.list", {}));
    const latest = await Promise.all(latestInvoices(list).map(async invoice => ({ invoice,
      restMinor: settlementSchemas["invoices.get"].output.parse(await call("invoices.get", { id: invoice.id })).restMinor })));
    // The payments of the month: the settlements register by client, from the first day of the month through today.
    const payers = [...new Set(list.flatMap(row => row.state !== "draft" && row.clientId ? [row.clientId] : []))];
    const moves = await Promise.all(payers.map(async clientId => settlementSchemas["settlements.moves"].output
      .parse(await call("settlements.moves", { clientId, from: `${today.slice(0, 7)}-01`, through: today })).moves));
    return { latest, received: receivedLine(receivedOf(moves.flat()), today) };
  });
  // The names are put at render: the registry may come after the invoices have.
  const card: Resource<InvoicesData> = data.status !== "ready" ? data : expected.status !== "ready" ? expected
    : { status: "ready", value: { rows: invoiceRows(data.value.latest, clients), received: data.value.received, expected: expected.value } };
  return <InvoicesCard data={card} onAll={() => navigate("invoices")} />;
}
