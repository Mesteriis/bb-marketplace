// «Сводка» of the area «Налоги»: a digest of the year's taxes read from the cashflow; its rows lead to the sections
// that explain them. One read, nothing written.
import { cashflowViewSchema } from "../../../core/cashflow/contract.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { TaxHome } from "../../../ui/tax-home/index.ts";
import "../../../ui/tax-home/tax-home.css";
import { useLiveFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

export function ConnectedTaxHome(props: LedgerScreenProps) {
  if (!props.session.scopes.includes("archive")) return <Notice tone="warning">Сводка налогов доступна с правом на архив.</Notice>;
  return <TaxHomeData {...props} />;
}

function TaxHomeData({ call, navigate }: Pick<LedgerScreenProps, "call" | "navigate">) {
  const { data } = useLiveFinanceData(async () => cashflowViewSchema.parse(await call("cashflow.view", {})));
  return <TaxHome data={data} onOpen={navigate} />;
}
