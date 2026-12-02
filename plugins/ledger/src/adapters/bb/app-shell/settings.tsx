import { registryRecord } from "../../../core/registry/model.ts";
import { BusinessSettings, JiraSummary, LedgerSettings, type JiraSummaryGroup } from "../../../ui/settings/index.tsx";
import { jiraConnectionSchemas } from "../jira/contract.ts";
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

function host(origin: string) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

function JiraSettings({ rpc, openClient }: { rpc: FinanceRpc; openClient?(clientId: string, clientName: string): void }) {
  const { data } = useFinanceData(async () => {
    const [connections, clients] = await Promise.all([
      rpc("jira.connections", {}, jiraConnectionSchemas["jira.connections"].output),
      loadRegistryKinds((kind, after) => rpc("registry.list", { kind, ...(after === undefined ? {} : { after }), limit: 100 }, registryPage),
        ["client"]),
    ]);
    const groups = new Map<string, JiraSummaryGroup>();
    for (const { connection, status } of connections.items) {
      if (connection.kind !== "jiraConnection") continue;
      const owner = clients.find(item => item.id === connection.clientId);
      const clientName = owner?.kind === "client" ? owner.name : connection.clientId;
      const group = groups.get(connection.clientId) ?? { clientId: connection.clientId, clientName, connections: [] };
      group.connections.push({ id: connection.id, instance: connection.instance, host: host(connection.origin), status: status.label });
      groups.set(connection.clientId, group);
    }
    return {
      groups: [...groups.values()].sort((a, b) => a.clientName.localeCompare(b.clientName, "ru")),
      fallbacks: connections.file.map(item => ({ instance: item.instance, host: host(item.origin), overridden: item.overridden })),
    };
  });
  if (data.status === "loading") return <p role="status">Загрузка подключений Jira…</p>;
  if (data.status === "error") return <p role="alert">Не удалось загрузить подключения Jira.</p>;
  return <JiraSummary {...data.value} openClient={openClient} />;
}

export function ConnectedSettings({ client, openClient }: {
  client?: FinanceClient;
  openClient?(clientId: string, clientName: string): void;
}) {
  return <LedgerSettings>
    {client ? <FinanceBoundary client={client} scope="registry" selection="settings"
      render={rpc => <>
        <RegistrySettings rpc={rpc} />
        <JiraSettings rpc={rpc} openClient={openClient} />
      </>} />
      : <p role="status">Загрузка Ledger…</p>}
  </LedgerSettings>;
}
