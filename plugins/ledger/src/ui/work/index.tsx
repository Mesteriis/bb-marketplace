import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { AccountingProfile } from "./accounting-profile/index.tsx";
import { EmploymentDocuments, type EmploymentDocumentsProps } from "./employment-documents/index.tsx";
import { Contracts } from "./contracts.tsx";
import { Time } from "./time.tsx";
import { ClientsScreen } from "./clients.tsx";
import { Empty, describeIssue } from "./primitives.tsx";
import type { WorkScreensProps } from "./types.ts";
import "./work.css";

export type { WorkScreensProps, TimeOperations, RegistryOperations } from "./types.ts";

const headings = {
  clients: ["Реестр", "Клиенты"],
  contracts: ["Документы", "Договоры"],
  time: ["Операции", "Время и встречи"],
} as const;

type Selection = { client: string; project: string };
export const WorkSelection = createContext<{
  /** The host's context bar owns client, project and month; the screens do not repeat the selectors. */
  external?: boolean;
  month?: string;
  selection: Selection;
  employmentCall?: EmploymentDocumentsProps["call"];
  contractId?: string;
  /** Open «Время и встречи» on this tab once. */
  timeTab?: "meetings";
  clearTimeTab?(): void;
  selectContract?: (contract: EmploymentDocumentsProps["contracts"][number] | undefined) => void;
  select(next: Selection, names: { client?: string; project?: string }): void;
} | undefined>(undefined);

export function WorkScreens({ screen, showHeading = true, registry, time }: WorkScreensProps) {
  const [localSelection, selectLocal] = useState<Selection>({ client: "", project: "" });
  const workspace = useContext(WorkSelection);
  const selection = workspace?.selection ?? localSelection;
  const clients = registry.records.filter(record => record.kind === "client");
  const client = clients.find(record => record.id === selection.client);
  const projects = registry.records.filter(record => record.kind === "project")
    .filter(record => record.clientId === client?.id);
  const project = projects.find(record => record.id === selection.project);
  function select(next: Selection) {
    if (!workspace) {
      selectLocal(next);
      return;
    }
    workspace.select(next, {
      client: clients.find(record => record.id === next.client)?.name,
      project: projects.find(record => record.id === next.project)?.name,
    });
  }
  const registryReady = !registry.loading && !registry.error;
  const { settlementForContract, setSettlement } = registry.operations;
  const contracts = useMemo(() => registry.records.filter(record => record.kind === "contract")
    .filter(record => record.clientId === client?.id), [registry.records, client?.id]);
  const [eyebrow, title] = headings[screen];

  return <div className="ledger-work">
    {showHeading && <header className="lw-intro"><p>{eyebrow}</p><h1>{title}</h1></header>}
    {registry.loading && <p role="status">Загружается реестр…</p>}
    {registry.error && <p className="lw-notice" role="alert">{describeIssue(registry.error)}</p>}
    {registryReady && !workspace?.external && <div className="lw-fields lw-scope">
      <label>Клиент
        <select value={client?.id ?? ""} onChange={event => select({ client: event.target.value, project: "" })}>
          <option value="">Выберите клиента</option>
          {clients.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label>Проект
        <select value={project?.id ?? ""} disabled={!client || !projects.length}
          onChange={event => select({ client: client?.id ?? "", project: event.target.value })}>
          <option value="">{client && !projects.length ? "У клиента нет проектов" : "Все проекты клиента"}</option>
          {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
    </div>}
    {screen === "clients" && registryReady && <ClientsScreen key={client?.id ?? ""} registry={registry} client={client} project={project}
      meetings={time.meetingQueue} canEditTime={time.canEdit} select={id => select({ client: id, project: "" })}>
      {client && settlementForContract && <AccountingProfile clientId={client.id}
        contracts={contracts} selectedContractId={workspace?.contractId} selectContract={workspace?.selectContract}
        settlementForContract={settlementForContract} setSettlement={registry.canEdit ? setSettlement : undefined} />}
      {client && settlementForContract && workspace?.employmentCall && <ClientEmploymentDocuments key={`employment:${client.id}`}
        clientId={client.id} contracts={contracts} lookup={settlementForContract} call={workspace.employmentCall} />}
    </ClientsScreen>}
    {screen === "contracts" && registryReady && (client
      ? <Contracts key={client.id} registry={registry} client={client} projects={projects} projectId={project?.id} />
      : <Empty>Выберите клиента, чтобы увидеть договоры.</Empty>)}
    {screen === "time" && <Time key={client?.id ?? ""} time={time} month={workspace?.month}
      initialTab={workspace?.timeTab} onInitialTab={workspace?.clearTimeTab} external={workspace?.external} contracts={contracts} projects={registry.records.filter(record => record.kind === "project")}
      projectIds={registryReady && client ? new Set(project ? [project.id] : projects.map(item => item.id)) : undefined}
      allowAssignments={registryReady && !!client} />}
  </div>;
}

function ClientEmploymentDocuments({ clientId, contracts, lookup, call }: EmploymentDocumentsProps & {
  lookup: NonNullable<WorkScreensProps["registry"]["operations"]["settlementForContract"]>;
}) {
  const [eligible, setEligible] = useState<{ source: typeof contracts; rows: typeof contracts }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    setError(false);
    void Promise.all(contracts.map(async contract => {
      const binding = await lookup({ clientId, contractId: contract.id });
      return binding?.contour === "employment" && binding.clientId === clientId &&
        binding.contractId === contract.id ? contract : null;
    })).then(rows => {
      if (current) setEligible({ source: contracts, rows: rows.filter(row => row !== null) });
    }, () => {
      if (current) setError(true);
    });
    return () => { current = false; };
  }, [clientId, contracts, lookup]);

  if (error) return <p role="alert">Не удалось загрузить список трудовых договоров.</p>;
  if (eligible?.source !== contracts) return <p role="status">Загружаются трудовые договоры…</p>;
  return <EmploymentDocuments clientId={clientId} contracts={eligible.rows} call={call} />;
}
