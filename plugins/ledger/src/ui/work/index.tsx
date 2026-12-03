import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { Button } from "../kit/button.tsx";
import { AccountingProfile } from "./accounting-profile/index.tsx";
import { EmploymentDocuments, type EmploymentDocumentsProps } from "./employment-documents/index.tsx";
import { businessUsesTimeZone } from "../../core/registry/business-contours.ts";
import { Contracts } from "./contracts.tsx";
import { BusinessForm, ClientForm, ProjectForm } from "./registry-forms/index.tsx";
import { JiraConnections, useJiraConnections } from "./jira-connections/index.tsx";
import { Time } from "./time.tsx";
import { MeetingTasks } from "./meetings/tasks.tsx";
import { Card, Empty, Row, describeIssue } from "./primitives.tsx";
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
  const businesses = registry.records.filter(record => record.kind === "business");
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
  const clientTitle = client?.name ?? (registry.canEdit && !businesses.length && !clients.length
    ? "Предприниматель" : "Клиенты реестра");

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
    {screen === "clients" && registryReady && <Card title={clientTitle}>
      <ClientRegistry key={`registry:${client?.id ?? ""}`} {...{ registry, businesses, client, projects, project }}
        meetings={time.meetingQueue} canEditTime={time.canEdit}
        hasClients={clients.length > 0} />
      {client && settlementForContract && <AccountingProfile clientId={client.id}
        contracts={contracts} selectedContractId={workspace?.contractId} selectContract={workspace?.selectContract}
        settlementForContract={settlementForContract} setSettlement={registry.canEdit ? setSettlement : undefined} />}
      {client && settlementForContract && workspace?.employmentCall && <ClientEmploymentDocuments key={`employment:${client.id}`}
        clientId={client.id} contracts={contracts} lookup={settlementForContract} call={workspace.employmentCall} />}
    </Card>}
    {screen === "contracts" && registryReady && (client
      ? <Contracts key={client.id} registry={registry} client={client} projects={projects} projectId={project?.id} />
      : <Empty>Выберите клиента, чтобы увидеть договоры.</Empty>)}
    {screen === "time" && <Time key={client?.id ?? ""} time={time} month={workspace?.month}
      initialTab={workspace?.timeTab} onInitialTab={workspace?.clearTimeTab} external={workspace?.external} contracts={contracts} projects={registry.records.filter(record => record.kind === "project")}
      projectIds={registryReady && client ? new Set(project ? [project.id] : projects.map(item => item.id)) : undefined}
      allowAssignments={registryReady && !!client} />}
  </div>;
}

/** A folding block whose content mounts, and loads, only when opened. */
function LazyDetails({ summary, children }: { summary: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{summary}</summary>
    {open && children}
  </details>;
}

type ClientRecord<K extends "business" | "client" | "project"> =
  Extract<WorkScreensProps["registry"]["records"][number], { kind: K }>;

function ClientRegistry({ registry, businesses, client, projects, project, hasClients, meetings, canEditTime }: {
  registry: WorkScreensProps["registry"];
  meetings?: WorkScreensProps["time"]["meetingQueue"];
  canEditTime: boolean;
  businesses: readonly ClientRecord<"business">[];
  client?: ClientRecord<"client">;
  projects: readonly ClientRecord<"project">[];
  project?: ClientRecord<"project">;
  hasClients: boolean;
}) {
  const [editor, setEditor] = useState<{ kind: "business" | "client" | "project"; id?: string; projectScope?: string }>();
  const jira = registry.jira;
  const connections = useJiraConnections(jira, client?.id);
  const projectJira = useMemo(() => ({
    connections: connections.items?.map(item => item.connection) ?? [],
    projects: jira?.projects && client ? (instance: string) => jira.projects!(client.id, instance) : undefined,
  }), [connections.items, jira, client]);
  if (editor?.kind === "project" && editor.id && editor.projectScope !== project?.id) setEditor(undefined);
  const { canEdit, operations, records } = registry;
  const canUpdate = canEdit && !!operations.update;
  const business = businesses.find(item => item.id === editor?.id);
  const editedProject = projects.find(item => item.id === editor?.id);
  const onDone = () => setEditor(current => current === editor ? undefined : current);
  const formProps = { operations, records, onDone };

  function action(kind: NonNullable<typeof editor>["kind"], label: string, id?: string) {
    const active = editor?.kind === kind && editor.id === id;
    return <Button rank={kind === "client" && !id ? "primary" : kind === "project" && id ? "quiet" : "secondary"} aria-expanded={active}
      onClick={() => setEditor(active ? undefined : { kind, id, projectScope: project?.id })}>{label}</Button>;
  }

  if (canEdit && !businesses.length && !hasClients) {
    return <BusinessForm showTimeZone={false} {...formProps} />;
  }

  const firstClient = canEdit && !hasClients && businesses.length > 0;
  const canCreateClient = canEdit && !firstClient && businesses.length > 0;
  const showClientForm = (firstClient && !editor) || (canEdit && editor?.kind === "client" && (!editor.id || canUpdate));
  return <div className="lw-stack">
    {canUpdate && businesses.map(item => <Row key={item.id} title={item.name} detail="Предприниматель">
      {action("business", "Изменить предпринимателя", item.id)}
    </Row>)}
    {canUpdate && editor?.kind === "business" && business && <BusinessForm key={business.id} value={business}
      showTimeZone={businessUsesTimeZone(records, business.id)} {...formProps} />}
    {(canCreateClient || canEdit && client) && <div className="lw-actions">
      {canCreateClient && action("client", "Новый клиент")}
      {client && canUpdate && action("client", "Изменить клиента", client.id)}
      {client && action("project", "Новый проект")}
    </div>}
    {showClientForm
      ? <ClientForm key={editor?.id ? `edit:${editor.id}` : "create"} value={editor?.id ? client : undefined} businesses={businesses} {...formProps} />
      : !client && !firstClient && <Empty>{hasClients
        ? "Выберите клиента, чтобы увидеть его проекты."
        : "В реестре пока нет клиентов."}</Empty>}
    {client && !projects.length && <Empty>У клиента пока нет проектов.</Empty>}
    {client && (project ? [project] : projects).map(item =>
      <div key={item.id}>
        <Row title={item.name} detail={item.jiraInstance ?? "Без Jira"}>
          <div className="lw-actions">
            {item.jiraProjectKey && <span className="lw-badge">{item.jiraProjectKey}</span>}
            {canUpdate && action("project", "Изменить проект", item.id)}
          </div>
        </Row>
        {meetings && <LazyDetails summary="Задачи для встреч">
          <MeetingTasks operations={meetings} projectId={item.id} projectName={item.name} canEdit={canEditTime} />
        </LazyDetails>}
      </div>)}
    {client && canEdit && editor?.kind === "project" && (!editor.id || canUpdate && editedProject) &&
      <ProjectForm key={editor.id ? `edit:${editor.id}` : "create"} value={editedProject} clientId={client.id} jira={projectJira} {...formProps} />}
    {client && jira && <JiraConnections clientId={client.id} jira={jira} canEdit={canEdit} projects={projects}
      items={connections.items} error={connections.error} refresh={connections.refresh} />}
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
