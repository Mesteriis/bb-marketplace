import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { OrganizationCardView } from "../registry-card/index.tsx";
import { RowList } from "../kit/row-list.tsx";
import { ClientTerritory } from "./client-territory.tsx";
import { clientFacts, clientRows, projectRows } from "./clients-model.ts";
import { JiraConnections, useJiraConnections } from "./jira-connections/index.tsx";
import { MeetingTasks, useMeetingTasks } from "./meetings/tasks.tsx";
import { BusinessForm, ClientForm, ProjectForm } from "./registry-forms/index.tsx";
import type { MeetingOperations, WorkScreensProps } from "./types.ts";

type Registry = WorkScreensProps["registry"];
type RecordOf<K extends "business" | "client" | "project"> = Extract<Registry["records"][number], { kind: K }>;
type Editor = { kind: "client" | "project"; id?: string; projectScope?: string };

export interface ClientsScreenProps {
  registry: Registry;
  client?: RecordOf<"client">;
  /** The project chosen in the context bar: a project form open for another one closes. */
  project?: RecordOf<"project">;
  meetings?: MeetingOperations;
  canEditTime: boolean;
  select(clientId: string): void;
  /** Whether an open form holds changes not saved yet: opening another client then asks first. */
  onUnsaved?(unsaved: boolean): void;
  /** What each client was invoiced in the month: the list's figure. Absent without the archive right. */
  invoiced?: { caption: string; text(clientId: string): string };
  /** The chosen client's money, above its requisites. */
  summary?: ReactNode;
  /** The way to edit the business, which lives in the plugin settings. */
  businessLink?: ReactNode;
  /** The client's contract and account, and its employment documents. */
  children?: ReactNode;
}

/** «Клиенты»: the client list on the left, the chosen client's card on the right. A form opens in place of the card. */
export function ClientsScreen({ registry, client, project, meetings, canEditTime, select, onUnsaved, invoiced, summary, businessLink, children }: ClientsScreenProps) {
  const [editor, setEditor] = useState<Editor>();
  const firstClient = registry.canEdit && !registry.records.some(record => record.kind === "client");
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const unsaved = useChangedForms(card);
  useEffect(() => {
    onUnsaved?.(unsaved);
    return () => onUnsaved?.(false);
  }, [unsaved, onUnsaved]);
  const { canEdit, operations, records } = registry;
  const businesses = records.filter(record => record.kind === "business");
  const rows = clientRows(records);
  if (editor?.kind === "project" && editor.id && editor.projectScope !== project?.id) setEditor(undefined);
  const onDone = () => setEditor(current => current === editor ? undefined : current);
  const canUpdate = canEdit && !!operations.update;

  if (canEdit && !businesses.length && !rows.length) {
    return <section className="lw-card" aria-label="Предприниматель">
      <div className="lw-card-head"><h2>Предприниматель</h2></div>
      <BusinessForm showTimeZone={false} operations={operations} records={records} onDone={onDone} />
    </section>;
  }

  const canCreateClient = canEdit && !firstClient;
  const creating = editor?.kind === "client" && !editor.id;
  const toggle = (next: Editor) => setEditor(current =>
    current?.kind === next.kind && current.id === next.id ? undefined : { ...next, projectScope: project?.id });

  return <div className="ledger-clients">
    <section className="ledger-clients-list" aria-label="Все клиенты">
      <div className="ledger-clients-head">
        <h2>Все клиенты</h2>
        {canCreateClient && <Button rank="primary" aria-expanded={creating} onClick={() => toggle({ kind: "client" })}>Новый клиент</Button>}
      </div>
      {invoiced && rows.length > 0 && <p className="ledger-clients-caption">{invoiced.caption}</p>}
      {rows.length ? <RowList label="Клиенты" items={rows.map(row => ({
        id: row.id, title: row.name,
        // With the month's sum in the row the projects' count moves into the detail.
        detail: [row.contour, ...row.country === "—" ? [] : [row.country], ...invoiced ? [row.projects] : []].join(" · "),
        meta: invoiced ? invoiced.text(row.id) : row.projects,
        current: row.id === client?.id,
        action: row.id === client?.id ? undefined : { label: "Открыть", accessibleName: `Открыть клиента ${row.name}`, onClick: () => select(row.id) },
      }))} /> : <EmptyState>В реестре пока нет клиентов.</EmptyState>}
    </section>
    <div className="ledger-clients-card" ref={setCard}>
      {firstClient || creating
        ? <EditorCard title="Новый клиент" onCancel={firstClient ? undefined : () => setEditor(undefined)}>
          <ClientForm key="create" rank={firstClient ? "primary" : "secondary"} businesses={businesses} operations={operations} records={records} onDone={onDone} />
        </EditorCard>
        : client ? <ClientCard key={client.id} {...{ registry, client, editor, meetings, canEditTime, canUpdate, onDone, toggle, businessLink, summary }}
          close={() => setEditor(undefined)}>{children}</ClientCard>
        : <EmptyState>Выберите клиента в списке, чтобы увидеть его карточку.</EmptyState>}
    </div>
  </div>;
}

function EditorCard({ title, onCancel, children }: { title: string; onCancel?(): void; children: ReactNode }) {
  return <section className="lw-card ledger-clients-editor" aria-label={title}>
    <div className="ledger-clients-head">
      <h2>{title}</h2>
      {onCancel && <Button rank="quiet" onClick={onCancel}>Отменить</Button>}
    </div>
    {children}
  </section>;
}

function ClientCard({ registry, client, editor, meetings, canEditTime, canUpdate, onDone, toggle, close, businessLink, summary, children }: {
  registry: Registry; client: RecordOf<"client">; editor?: Editor; meetings?: MeetingOperations; canEditTime: boolean; businessLink?: ReactNode; summary?: ReactNode;
  canUpdate: boolean; onDone(): void; toggle(next: Editor): void; close(): void; children?: ReactNode;
}) {
  const { canEdit, operations, records, jira } = registry;
  const [tasksOpen, setTasksOpen] = useState<string>();
  const [revision, setRevision] = useState(0);
  const connections = useJiraConnections(jira, client.id);
  const projectJira = useMemo(() => ({
    connections: connections.items?.map(item => item.connection) ?? [],
    projects: jira?.projects ? (instance: string) => jira.projects!(client.id, instance) : undefined,
  }), [connections.items, jira, client.id]);
  const projects = records.filter(record => record.kind === "project").filter(record => record.clientId === client.id);
  const formProps = { operations, records, onDone, rank: "secondary" as const };

  if (editor?.kind === "client" && editor.id === client.id && canUpdate) {
    return <EditorCard title={`Изменить клиента · ${client.name}`} onCancel={close}>
      <ClientForm key={`edit:${client.id}`} value={client} businesses={records.filter(record => record.kind === "business")} {...formProps} />
    </EditorCard>;
  }
  const edited = projects.find(item => item.id === editor?.id);
  if (editor?.kind === "project" && canEdit && (!editor.id || canUpdate && edited)) {
    return <EditorCard title={edited ? `Изменить проект · ${edited.name}` : `Новый проект · ${client.name}`} onCancel={close}>
      <ProjectForm key={edited ? `edit:${edited.id}` : "create"} value={edited} clientId={client.id} jira={projectJira} {...formProps} />
    </EditorCard>;
  }

  const facts = clientFacts(records, client);
  const tableRows: TableRow[] = projectRows(records, client.id).map(row => ({
    id: row.id,
    cells: {
      name: row.name, key: row.key, connection: row.connection,
      ...meetings ? { tasks: <TaskCount operations={meetings} projectId={row.id} revision={revision} /> } : {},
      action: <span className="ledger-cell-actions">
        {meetings && <Button rank="quiet" aria-expanded={tasksOpen === row.id} aria-label={`Задачи для встреч · ${row.name}`}
          onClick={() => setTasksOpen(current => current === row.id ? undefined : row.id)}>Задачи для встреч</Button>}
        {canUpdate && <Button rank="quiet" aria-label={`Изменить проект ${row.name}`} onClick={() => toggle({ kind: "project", id: row.id })}>Изменить проект</Button>}
      </span>,
    },
    detail: meetings && tasksOpen === row.id
      ? <MeetingTasks operations={meetings} projectId={row.id} projectName={row.name} canEdit={canEditTime} onChange={() => setRevision(value => value + 1)} />
      : undefined,
  }));
  return <section className="lw-card ledger-client" aria-label={`Клиент ${client.name}`}>
    <div className="ledger-clients-head">
      <h2>{client.name}</h2>
      {canUpdate && <Button rank="quiet" onClick={() => toggle({ kind: "client", id: client.id })}>Изменить клиента</Button>}
    </div>
    {/* The wide dashboard, W3b: the client's money and what the client is stand side by side on a wide page. */}
    {summary && <div className="ledger-client-money">{summary}</div>}
    <div className="ledger-client-about">
    <dl className="ledger-contract-facts" aria-label="Реквизиты клиента">
      {facts.map(fact => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
    </dl>
    {client.country === "ES" && client.taxKind === "es_business" && operations.territory &&
      <ClientTerritory clientId={client.id} address={client.address} operations={operations} canEdit={canUpdate} />}
    {/* «Реквизиты для договора»: the client's card for contracts and payment (the owner's word, 08.12.2026). */}
    <Disclosure label="Реквизиты для договора">
      <OrganizationCardView record={client} title={`Реквизиты для договора · ${client.legalName ?? client.name}`} canEdit={canUpdate && Boolean(operations.update)}
        onSaved={onDone} port={{ save: (next, expected) => operations.update!(next as typeof client, expected as typeof client),
          ...operations.exportCard ? { exportCard: (kind, id, language, format) => operations.exportCard!({ kind, id, language, format }) } : {} }} />
    </Disclosure>
    {businessLink && canUpdate && <p className="ledger-client-business">Предприниматель правится в настройках плагина: {businessLink}</p>}
    <div className="ledger-contract-head">
      <h3>Проекты</h3>
      {canEdit && <Button rank="secondary" onClick={() => toggle({ kind: "project" })}>Новый проект</Button>}
    </div>
    {tableRows.length ? <DataTable label="Проекты клиента" columns={[
      { key: "name", label: "Название" }, { key: "key", label: "Ключ Jira" }, { key: "connection", label: "Подключение" },
      ...meetings ? [{ key: "tasks", label: "Задачи для встреч", align: "end" as const }] : [],
      { key: "action", label: "Действия", align: "end" as const },
    ]} groups={[{ id: "projects", rows: tableRows }]} /> : <EmptyState>У клиента пока нет проектов.</EmptyState>}
    {jira && <JiraConnections clientId={client.id} jira={jira} canEdit={canEdit} projects={projects}
      items={connections.items} error={connections.error} refresh={connections.refresh} />}
    {children}
    </div>
  </section>;
}

/** How many «Задачи для встреч» a project has; reread after an edit. */
function TaskCount({ operations, projectId, revision }: { operations: MeetingOperations; projectId: string; revision: number }) {
  const { tasks, error } = useMeetingTasks(operations, projectId, revision);
  if (error) return <span title={error}>Не прочитаны</span>;
  return <>{tasks ? tasks.length : "…"}</>;
}

/**
 * Whether a form in the card has changes: any form typed into counts from its first input until it leaves the page or
 * is reset. The client, project, settlement and Jira forms all close or are recreated once saved or cancelled.
 */
function useChangedForms(root: HTMLElement | null) {
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    if (!root) return;
    const forms = new Set<HTMLFormElement>();
    const update = () => {
      for (const form of forms) if (!form.isConnected) forms.delete(form);
      setChanged(forms.size > 0);
    };
    const input = (event: Event) => {
      const form = (event.target as HTMLInputElement | null)?.form;
      if (form) forms.add(form);
      update();
    };
    const reset = (event: Event) => {
      forms.delete(event.target as HTMLFormElement);
      update();
    };
    const observer = new MutationObserver(update);
    observer.observe(root, { childList: true, subtree: true });
    root.addEventListener("input", input);
    root.addEventListener("change", input);
    root.addEventListener("reset", reset, true);
    return () => {
      observer.disconnect();
      root.removeEventListener("input", input);
      root.removeEventListener("change", input);
      root.removeEventListener("reset", reset, true);
    };
  }, [root]);
  return changed;
}
