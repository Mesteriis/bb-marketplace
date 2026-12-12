import { diagnosticsRpcSchemas } from "../../../core/diagnostics/contract.ts";
import { Diagnostics } from "../../../ui/settings/diagnostics.tsx";
import { useSyncExternalStore, type ReactNode } from "react";
import { z } from "zod";
import { registryRecord } from "../../../core/registry/model.ts";
import { Button } from "../../../ui/kit/button.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";
import { BusinessSettings, JiraSummary, LedgerSettings, type JiraSummaryGroup } from "../../../ui/settings/index.tsx";
import { jiraConnectionSchemas } from "../jira/contract.ts";
import { OfficialRates } from "../../../ui/settings/official-rates.tsx";
import { russiaTaxRpcSchemas } from "../../../core/russia-tax/contract.ts";
import { spainTaxRpcSchemas } from "../../../core/spain-tax/contract.ts";
import { FinanceBoundary, useFinanceData } from "../finance-screens/resource.ts";
import type { FinanceClient, FinanceRpc } from "../finance-screens/rpc.ts";
import { loadRegistryKinds, registryPage } from "../work-screen/rpc.ts";

function RegistrySettings({ rpc }: { rpc: FinanceRpc }) {
  const { data, refresh } = useFinanceData(() => loadRegistryKinds(
    (kind, after) => rpc("registry.list", { kind, ...(after === undefined ? {} : { after }), limit: 100 }, registryPage),
    ["business", "client", "contract", "settlement"],
  ));
  if (data.status === "loading") return <p role="status">Загрузка реквизитов Ledger…</p>;
  if (data.status === "error") return <div className="ledger-settings-section">
    <Notice tone="error">Не удалось загрузить реквизиты Ledger.</Notice>
    <div><Button rank="secondary" onClick={() => void refresh()}>Повторить загрузку</Button></div>
  </div>;

  return <BusinessSettings records={data.value} operations={{
    add: input => rpc("registry.add", input, registryRecord),
    update: (record, expected) => rpc("registry.update", { record, expected }, registryRecord),
    exportCard: input => rpc("registry.cardExport", input, cardFileSchema),
    cardAccounts: input => rpc("registry.cardAccounts", input, z.strictObject({ items: z.strictObject({ id: z.string(), label: z.string(), currency: z.string() }).array(),
      linked: z.strictObject({ id: z.string(), label: z.string() }).array() })),
  }} onDone={() => void refresh()} />;
}

const cardFileSchema = z.strictObject({ name: z.string(), contentType: z.string(), contentBase64: z.base64() });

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
  if (data.status === "error") return <Notice tone="error">Не удалось загрузить подключения Jira.</Notice>;
  return <JiraSummary {...data.value} openClient={openClient} />;
}

/** Both official sources' state and «Обновить» (rates history slice): the archive's RPC, the same steps as the schedule's. */
function RatesSettings({ rpc }: { rpc: FinanceRpc }) {
  const { data: ecb, refresh: refreshEcb } = useFinanceData(() => rpc("spainTax.ecbRates", {}, spainTaxRpcSchemas["spainTax.ecbRates"].output));
  const { data: cbr, refresh: refreshCbr } = useFinanceData(() => rpc("russiaTax.cbrHistory", {}, russiaTaxRpcSchemas["russiaTax.cbrHistory"].output));
  return <OfficialRates ecb={ecb} cbr={cbr} refresh={async () => {
    // Both run; one source's refusal does not stop the other, and the table shows each one's own error.
    const results = await Promise.allSettled([rpc("spainTax.refreshEcbRates", {}, spainTaxRpcSchemas["spainTax.refreshEcbRates"].output),
      rpc("russiaTax.refreshCbrHistory", {}, russiaTaxRpcSchemas["russiaTax.refreshCbrHistory"].output)]);
    await Promise.all([refreshEcb(), refreshCbr()]);
    const refused = results.flatMap(result => result.status === "rejected" ? [result.reason instanceof Error ? result.reason.message : "запрос не выполнен."] : []);
    if (refused.length) throw new Error(refused.join(" "));
  }} />;
}

/** «Диагностика»: the times of the calls since the plugin started, read when the settings open. */
function DiagnosticsSettings({ rpc }: { rpc: FinanceRpc }) {
  const { data } = useFinanceData(async () => (await rpc("diagnostics.timings", {}, diagnosticsRpcSchemas["diagnostics.timings"].output)).rows);
  return <Diagnostics timings={data} />;
}

const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });

export function ConnectedSettings({ client, openClient, back }: {
  client?: FinanceClient;
  openClient?(clientId: string, clientName: string): void;
  /** The way back to the app, drawn by the host. */
  back?: ReactNode;
}) {
  const session = useSyncExternalStore(client?.subscribe ?? noSubscribe, () => client?.getSession() ?? null, () => null);
  const access = session && session.expiresAt > Date.now()
    // A trusted BB session is renewed by the client: it has no end to show.
    ? { open: true, ...session.renewing ? {} : { until: time.format(new Date(session.expiresAt)) }, scopes: session.scopes }
    : { open: false, scopes: [] };
  return <LedgerSettings back={back} access={access}>
    {client ? <FinanceBoundary client={client} scope="registry" selection="settings"
      render={rpc => <>
        <RegistrySettings rpc={rpc} />
        <JiraSettings rpc={rpc} openClient={openClient} />
      </>} />
      : <p role="status">Загрузка Ledger…</p>}
    {client && session?.scopes.includes("archive") && <FinanceBoundary client={client} scope="archive" selection="settings-rates"
      render={rpc => <><RatesSettings rpc={rpc} /><DiagnosticsSettings rpc={rpc} /></>} />}
  </LedgerSettings>;
}

const noSubscribe = () => () => {};
