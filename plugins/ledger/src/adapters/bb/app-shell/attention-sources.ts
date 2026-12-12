// What waits for the owner, read once for «Требует внимания» of «Обзор» and for «Очередь» of Inbox: seven sources, each
// on its own, so a slow or failed one never holds the others. A source the session may not read is not asked.
import { accountsRpcSchemas } from "../../../core/accounts/contract.ts";
import { contractReviewRpcSchemas } from "../../../core/contract-review/contract.ts";
import { contractActionRpcSchemas } from "../../../core/contract-review/package-run.ts";
import { periodsRpcSchemas } from "../../../core/periods/contract.ts";
import { radarRpcSchemas } from "../../../core/radar/contract.ts";
import { zenmoneyRpcSchemas } from "../../../core/zenmoney/contract.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import type { AttentionId, AttentionSource } from "../../../ui/overview/attention-model.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

type Props = Pick<LedgerScreenProps, "call" | "session" | "navigate" | "setContext">;
type ContractRef = { clientId: string; clientName: string; contractId: string; reference: string };

const count = <T,>(data: Resource<T>, of: (value: T) => number): Resource<number> =>
  data.status === "ready" ? { status: "ready", value: of(data.value) } : data;

/** The sources with their counts, which rights the session has, and the way to a source's screen. */
export function useAttentionSources({ call, session, navigate, setContext }: Props) {
  const registry = session.scopes.includes("registry");
  const archive = session.scopes.includes("archive");
  const zenmoney = useFinanceData(async () => archive ? zenmoneyRpcSchemas["zenmoney.view"].output.parse(await call("zenmoney.view", {})).decisions.length : 0).data;
  const transfers = useFinanceData(async () => archive ? accountsRpcSchemas["accounts.transfers"].output.parse(await call("accounts.transfers", {})).suggested.length : 0).data;
  const findings = useFinanceData(async () => archive ? periodsRpcSchemas["periods.check"].output.parse(await call("periods.check", {})).findings.length : 0).data;
  const dry = useFinanceData(async () => archive ? periodsRpcSchemas["periods.view"].output.parse(await call("periods.view", {})).dryCount : 0).data;
  const reviews = useFinanceData(async (): Promise<ContractRef[]> => registry
    ? contractReviewRpcSchemas["contractReview.pending"].output.parse(await call("contractReview.pending", {})).items : []).data;
  const deadlines = useFinanceData(async (): Promise<ContractRef[]> => registry
    ? contractActionRpcSchemas["contractActions.pending"].output.parse(await call("contractActions.pending", {})).items : []).data;
  const radar = useFinanceData(async () => {
    if (!archive) return 0;
    const { header } = radarRpcSchemas["radar.summary"].output.parse(await call("radar.summary", {}));
    return header.laws.length + header.opportunities.filter(row => row.place === "queue").length;
  }).data;
  const places: Record<Exclude<AttentionId, "reviews" | "deadlines">, Parameters<Props["navigate"]>[0]> = {
    // The proposed transfers are decided one by one in «Разбор».
    zenmoney: "zenmoney", transfers: "triage", periods: "periods", dry: "periods", radar: "radar" };
  /** The first contract of the list opens on its review, as the notices of «Обзор» open it. */
  const contract = (items: Resource<ContractRef[]>) => {
    const item = items.status === "ready" ? items.value[0] : undefined;
    if (item) setContext(current => ({ ...current, client: { id: item.clientId, label: item.clientName },
      contract: { id: item.contractId, label: item.reference }, project: undefined, reviewTab: true }));
    navigate("contracts");
  };
  const sources: AttentionSource[] = [
    { id: "zenmoney", data: zenmoney }, { id: "transfers", data: transfers }, { id: "periods", data: findings }, { id: "dry", data: dry },
    { id: "reviews", data: count(reviews, items => items.length) }, { id: "deadlines", data: count(deadlines, items => items.length) },
    { id: "radar", data: radar },
  ];
  return { sources, rights: { registry, archive },
    open: (id: AttentionId) => id === "reviews" ? contract(reviews) : id === "deadlines" ? contract(deadlines) : navigate(places[id]) };
}
