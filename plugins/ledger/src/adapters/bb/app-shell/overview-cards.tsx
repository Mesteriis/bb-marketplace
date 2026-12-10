// The two cards of «Обзор», stage B: what waits for the owner («Требует внимания») and the clients' invoices («Счета и
// поступления»). Reads that exist, each on its own, so a slow or failed one never holds the others; nothing is written.
import { accountsRpcSchemas } from "../../../core/accounts/contract.ts";
import { contractReviewRpcSchemas } from "../../../core/contract-review/contract.ts";
import { contractActionRpcSchemas } from "../../../core/contract-review/package-run.ts";
import { periodsRpcSchemas } from "../../../core/periods/contract.ts";
import { radarRpcSchemas } from "../../../core/radar/contract.ts";
import { settlementSchemas } from "../../../core/settlements/contract.ts";
import { zenmoneyRpcSchemas } from "../../../core/zenmoney/contract.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import { Attention } from "../../../ui/overview/attention.ts";
import type { AttentionId } from "../../../ui/overview/attention-model.ts";
import { InvoicesCard, type InvoicesData } from "../../../ui/overview/invoices-card.ts";
import { invoiceRows, latestInvoices, receivedLine, receivedOf } from "../../../ui/overview/invoices-model.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

type Props = Pick<LedgerScreenProps, "call" | "session" | "navigate" | "setContext">;
type ContractRef = { clientId: string; clientName: string; contractId: string; reference: string };

const count = <T,>(data: Resource<T>, of: (value: T) => number): Resource<number> =>
  data.status === "ready" ? { status: "ready", value: of(data.value) } : data;

/** «Требует внимания»: seven sources, one row each. The contracts' rows need the registry right; without it they are silent. */
export function OverviewAttention({ call, session, navigate, setContext }: Props) {
  const registry = session.scopes.includes("registry");
  const zenmoney = useFinanceData(async () => zenmoneyRpcSchemas["zenmoney.view"].output.parse(await call("zenmoney.view", {})).decisions.length).data;
  const transfers = useFinanceData(async () => accountsRpcSchemas["accounts.transfers"].output.parse(await call("accounts.transfers", {})).suggested.length).data;
  const findings = useFinanceData(async () => periodsRpcSchemas["periods.check"].output.parse(await call("periods.check", {})).findings.length).data;
  const dry = useFinanceData(async () => periodsRpcSchemas["periods.view"].output.parse(await call("periods.view", {})).dryCount).data;
  const reviews = useFinanceData(async (): Promise<ContractRef[]> => registry
    ? contractReviewRpcSchemas["contractReview.pending"].output.parse(await call("contractReview.pending", {})).items : []).data;
  const deadlines = useFinanceData(async (): Promise<ContractRef[]> => registry
    ? contractActionRpcSchemas["contractActions.pending"].output.parse(await call("contractActions.pending", {})).items : []).data;
  const radar = useFinanceData(async () => {
    const { header } = radarRpcSchemas["radar.summary"].output.parse(await call("radar.summary", {}));
    return header.laws.length + header.opportunities.filter(row => row.place === "queue").length;
  }).data;
  const places: Record<Exclude<AttentionId, "reviews" | "deadlines">, Parameters<Props["navigate"]>[0]> = {
    zenmoney: "zenmoney", transfers: "accounts", periods: "periods", dry: "periods", radar: "radar" };
  /** The first contract of the list opens on its review, as the notices of «Обзор» open it. */
  const contract = (items: Resource<ContractRef[]>) => {
    const item = items.status === "ready" ? items.value[0] : undefined;
    if (item) setContext(current => ({ ...current, client: { id: item.clientId, label: item.clientName },
      contract: { id: item.contractId, label: item.reference }, project: undefined, reviewTab: true }));
    navigate("contracts");
  };
  return <Attention sources={[
    { id: "zenmoney", data: zenmoney }, { id: "transfers", data: transfers }, { id: "periods", data: findings }, { id: "dry", data: dry },
    { id: "reviews", data: count(reviews, items => items.length) }, { id: "deadlines", data: count(deadlines, items => items.length) },
    { id: "radar", data: radar },
  ]} onOpen={id => id === "reviews" ? contract(reviews) : id === "deadlines" ? contract(deadlines) : navigate(places[id])} />;
}

/**
 * «Счета и поступления»: the latest invoices with what is left to pay and the month's payments. `expected` — the
 * cashflow's «Ожидаемые поступления по счетам», so the card and the figure above it say one sum.
 */
export function OverviewInvoices({ call, navigate, clients, today, expected }: Pick<Props, "call" | "navigate"> & {
  clients: ReadonlyMap<string, string>; today: string; expected: Resource<string>;
}) {
  const { data } = useFinanceData(async () => {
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
