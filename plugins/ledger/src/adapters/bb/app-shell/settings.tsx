import { registryRecord } from "../../../core/registry/model.ts";
import { BusinessSettings, LedgerSettings } from "../../../ui/settings/index.tsx";
import { FinanceBoundary, useFinanceData } from "../finance-screens/resource.ts";
import type { FinanceClient, FinanceRpc } from "../finance-screens/rpc.ts";
import { loadRegistryKinds, registryPage } from "../work-screen/rpc.ts";

function RegistrySettings({ rpc }: { rpc: FinanceRpc }) {
  const { data, refresh } = useFinanceData(() => loadRegistryKinds(
    (kind, after) => rpc("registry.list", { kind, ...(after === undefined ? {} : { after }), limit: 100 }, registryPage),
    ["business", "client", "contract", "settlement"],
  ));
  if (data.status === "loading") return <p role="status">Загрузка реквизитов Ledger…</p>;
  if (data.status === "error") return <div>
    <p role="alert">Не удалось загрузить реквизиты Ledger.</p>
    <button type="button" onClick={() => void refresh()}>Повторить загрузку</button>
  </div>;

  return <BusinessSettings records={data.value} operations={{
    add: input => rpc("registry.add", input, registryRecord),
    update: (record, expected) => rpc("registry.update", { record, expected }, registryRecord),
  }} onDone={() => void refresh()} />;
}

export function ConnectedSettings({ client }: { client?: FinanceClient }) {
  return <LedgerSettings>
    {client ? <FinanceBoundary client={client} scope="registry" selection="settings"
      render={rpc => <RegistrySettings rpc={rpc} />} />
      : <p role="status">Загрузка Ledger…</p>}
  </LedgerSettings>;
}
