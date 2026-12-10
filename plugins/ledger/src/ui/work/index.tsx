import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { AccountingProfile, type AccountChoice } from "./accounting-profile/index.tsx";
import { EmploymentDocuments, type EmploymentDocumentsProps } from "./employment-documents/index.tsx";
import { Contracts } from "./contracts.tsx";
import { Time } from "./time.tsx";
import { ClientsScreen } from "./clients.tsx";
import { ClientMoney, type ClientMoneyPort } from "./client-money.tsx";
import { useInvoicedByClient } from "./client-money-list.ts";
import { ClientBalanceCard, type ClientBalances } from "../settlements/client-balance.tsx";
import type { SeriesPort } from "./contract-series.tsx";
import type { ContractReviewPort } from "../contract-review/index.tsx";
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
  /** What a client owes by the settlements register (all contracts, per currency); absent without the archive right. */
  clientBalances?: (clientId: string, signal: AbortSignal) => Promise<ClientBalances>;
  /** The clients' invoices and payments of the month; absent without the archive right. */
  clientMoney?: ClientMoneyPort;
  /** Opens the sheet «Новый счёт»; absent when the session may not issue invoices. */
  newInvoice?(): void;
  /** Opens another section for the chosen client. */
  openSection?(section: "contracts" | "invoices"): void;
  /** The contract's invoice series (K1c); absent without the archive right. */
  invoiceSeries?: SeriesPort;
  /** «Юридическая оценка» of a contract; absent without the registry right. */
  contractReview?: ContractReviewPort;
  /** Open the chosen contract's card on «Юридическая оценка» (from «Обзор»). */
  reviewTab?: boolean;
  /** The owner's accounts to pick a contract's settlement account from; absent without the right to read them. */
  accountChoices?: () => Promise<readonly AccountChoice[]>;
  contractId?: string;
  /** Open «Время и встречи» on this tab once. */
  timeTab?: "meetings";
  clearTimeTab?(): void;
  /** An open registry form holds unsaved changes: the host asks before the context bar opens another client. */
  setUnsaved?(unsaved: boolean): void;
  /** The host's link to the businesses in the plugin settings, shown on the client card. */
  settingsLink?: React.ReactNode;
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
  // Opening another client from the selector or the list asks first while a form holds unsaved changes.
  const unsaved = useRef(false);
  const [pending, setPending] = useState<Selection>();
  const setUnsaved = workspace?.setUnsaved;
  const onUnsaved = useCallback((value: boolean) => {
    unsaved.current = value;
    setUnsaved?.(value);
  }, [setUnsaved]);
  function requestSelect(next: Selection) {
    if (unsaved.current && next.client !== selection.client) setPending(next);
    else select(next);
  }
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
  // The client's contracts in the employment contour, from the settlements the registry already holds.
  const employmentContracts = useMemo(() => contracts.filter(contract => registry.records.some(record =>
    record.kind === "settlement" && record.contractId === contract.id && record.clientId === contract.clientId && record.contour === "employment")),
  [contracts, registry.records]);
  const [eyebrow, title] = headings[screen];
  const invoiced = useInvoicedByClient(screen === "clients" ? workspace?.clientMoney : undefined);
  const openSection = workspace?.openSection;
  const balance = client && workspace?.clientBalances && <ClientBalanceCard key={`balance:${client.id}`} clientId={client.id} read={workspace.clientBalances} />;

  return <div className="ledger-work">
    {showHeading && <header className="lw-intro"><p>{eyebrow}</p><h1>{title}</h1></header>}
    {registry.loading && <p role="status">Загружается реестр…</p>}
    {registry.error && <Notice tone="error">{describeIssue(registry.error)}</Notice>}
    {registryReady && !workspace?.external && <div className="lw-scope"><FieldGrid>
      <Field label="Клиент">{control => <select {...control} value={client?.id ?? ""} onChange={event => requestSelect({ client: event.target.value, project: "" })}>
        <option value="">Выберите клиента</option>
        {clients.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}</Field>
      <Field label="Проект">{control => <select {...control} value={project?.id ?? ""} disabled={!client || !projects.length}
        onChange={event => select({ client: client?.id ?? "", project: event.target.value })}>
        <option value="">{client && !projects.length ? "У клиента нет проектов" : "Все проекты клиента"}</option>
        {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}</Field>
    </FieldGrid></div>}
    {screen === "clients" && registryReady && <ClientsScreen key={client?.id ?? ""} registry={registry} client={client} project={project}
      meetings={time.meetingQueue} canEditTime={time.canEdit} select={id => requestSelect({ client: id, project: "" })} onUnsaved={onUnsaved} businessLink={workspace?.settingsLink}
      invoiced={invoiced} summary={client && (workspace?.clientMoney
        ? <ClientMoney key={`money:${client.id}`} clientId={client.id} clientName={client.name} read={workspace.clientMoney.card}
          onContracts={openSection && (() => openSection("contracts"))} onNewInvoice={workspace.newInvoice}
          onAllInvoices={openSection && (() => openSection("invoices"))}>{balance}</ClientMoney>
        : balance)}>
      {client && settlementForContract && <AccountingProfile clientId={client.id}
        contracts={contracts} selectedContractId={workspace?.contractId} selectContract={workspace?.selectContract}
        settlementForContract={settlementForContract} setSettlement={registry.canEdit ? setSettlement : undefined}
        accounts={workspace?.accountChoices} />}
      {client && workspace?.employmentCall && employmentContracts.length > 0 && <EmploymentDocuments key={`employment:${client.id}`}
        clientId={client.id} contracts={employmentContracts} call={workspace.employmentCall} />}
    </ClientsScreen>}
    {screen === "contracts" && registryReady && (client
      ? <Contracts key={client.id} registry={registry} client={client} projects={projects} projectId={project?.id} />
      : <Empty>Выберите клиента, чтобы увидеть договоры.</Empty>)}
    {screen === "time" && <Time key={client?.id ?? ""} time={time} month={workspace?.month}
      initialTab={workspace?.timeTab} onInitialTab={workspace?.clearTimeTab} external={workspace?.external} contracts={contracts} projects={registry.records.filter(record => record.kind === "project")}
      projectIds={registryReady && client ? new Set(project ? [project.id] : projects.map(item => item.id)) : undefined}
      allowAssignments={registryReady && !!client} />}
    {pending && <ConfirmDialog title="Несохранённые изменения" confirm="Открыть без сохранения"
      onCancel={() => setPending(undefined)}
      onConfirm={() => { unsaved.current = false; select(pending); setPending(undefined); }}>
      <p>Изменения в форме не сохранены. Открыть другого клиента без сохранения?</p>
    </ConfirmDialog>}
  </div>;
}
