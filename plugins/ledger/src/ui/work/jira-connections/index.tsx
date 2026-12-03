import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "../../kit/button.tsx";
import { jiraConnection, jiraInstanceName, type JiraConnection } from "../../../core/registry/model.ts";
import { describeIssue, Empty, Feedback, Form, Row, useMutation, value as fieldValue } from "../primitives.tsx";
import { recordId } from "../registry-forms/ids.ts";
import type { JiraCheck, JiraConnectionItem, JiraOperations } from "../types.ts";

type Project = { clientId: string; jiraInstance?: string; jiraProjectKey?: string };

/** Loads one client's connections; `refresh` reloads them after a change. */
export function useJiraConnections(jira: JiraOperations | undefined, clientId: string | undefined) {
  const [state, setState] = useState<{ clientId?: string; items?: JiraConnectionItem[]; error?: string }>({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!jira || !clientId) return;
    let current = true;
    jira.list(clientId).then(items => { if (current) setState({ clientId, items }); },
      issue => { if (current) setState({ clientId, error: describeIssue(issue) }); });
    return () => { current = false; };
  }, [jira, clientId, revision]);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const loaded = state.clientId === clientId ? state : {};
  return { items: loaded.items, error: loaded.error, refresh };
}

/** `https://Name.Atlassian.net/` → `https://name.atlassian.net`; anything unparsable is left for the schema to reject. */
function normalizedOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.pathname === "/" && !url.search && !url.hash ? url.origin : value;
  } catch {
    return value;
  }
}

function host(origin: string) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** Instance suggested for a new connection: the single one the client's projects already name. */
function suggestedInstance(clientId: string, projects: readonly Project[], items: readonly JiraConnectionItem[]) {
  const taken = new Set(items.map(item => item.connection.instance));
  const named = new Set(projects.flatMap(project => project.clientId === clientId && project.jiraInstance &&
    !taken.has(project.jiraInstance) ? [project.jiraInstance] : []));
  return named.size === 1 ? [...named][0] : undefined;
}

export function JiraConnections({ clientId, jira, canEdit, projects, items, error, refresh }: {
  clientId: string;
  jira: JiraOperations;
  canEdit: boolean;
  projects: readonly Project[];
  items?: readonly JiraConnectionItem[];
  error?: string;
  refresh(): void;
}) {
  const headingId = useId();
  const [editor, setEditor] = useState<{ id?: string; round?: number }>();
  const [checks, setChecks] = useState<Record<string, JiraCheck | string>>({});
  const [saved, setSaved] = useState<{ text: string; warning: boolean }>();
  const mutation = useMutation(refresh);
  const canSave = canEdit && !!jira.save;
  function open(next: typeof editor) {
    setSaved(undefined);
    setEditor(next);
  }
  const edited = items?.find(item => item.connection.id === editor?.id)?.connection;

  async function check(id: string) {
    setChecks(previous => ({ ...previous, [id]: "Проверяется…" }));
    try {
      const result = await jira.check(id);
      setChecks(previous => ({ ...previous, [id]: result }));
    } catch (issue) {
      setChecks(previous => ({ ...previous, [id]: describeIssue(issue) }));
    }
    refresh();
  }

  return <section className="lw-stack lw-jira" aria-labelledby={headingId}>
    <h3 id={headingId}>Подключения Jira</h3>
    <small>Ключ API хранится в Credential Vault и после сохранения не показывается.</small>
    {error && <p className="lw-notice" role="alert">{error}</p>}
    {!items && !error && <p role="status">Загружаются подключения Jira…</p>}
    {items && !items.length && <Empty>У клиента нет подключений Jira.</Empty>}
    {items?.map(({ connection, status }) => {
      const result = checks[connection.id];
      return <div key={connection.id} className="lw-record" role="group" aria-label={`Подключение ${connection.instance}`}>
        <Row title={connection.instance} detail={`${host(connection.origin)} · ${connection.email}`}>
          <span className={status.state === "connected" ? "lw-badge" : "lw-badge lw-warning"}>{status.label}</span>
        </Row>
        <div className="lw-actions">
          {!connection.disabled && <Button onClick={() => void check(connection.id)}>Проверить подключение</Button>}
          {canSave && <Button rank="quiet" aria-expanded={editor?.id === connection.id}
            onClick={() => open(editor?.id === connection.id ? undefined : { id: connection.id })}>
            {connection.disabled ? "Включить" : "Изменить"}
          </Button>}
          {canSave && jira.disable && !connection.disabled && <Button rank="quiet" disabled={mutation.pending}
            onClick={() => void mutation.run(async () => {
              await jira.disable!(connection.id, connection);
              setChecks(({ [connection.id]: _, ...rest }) => rest);
            }, "Подключение отключено.")}>Отключить</Button>}
        </div>
        {typeof result === "string" && <p role="status">{result}</p>}
        {result && typeof result !== "string" && <CheckResult result={result} />}
      </div>;
    })}
    <Feedback mutation={mutation} />
    {saved && (saved.warning
      ? <p role="alert" className="lw-notice">{saved.text}</p>
      : <p role="status">{saved.text}</p>)}
    {canSave && items && <div className="lw-actions">
      <Button aria-expanded={!!editor && !editor.id} onClick={() => open(editor && !editor.id ? undefined : {})}>
        Добавить подключение
      </Button>
    </div>}
    {canSave && items && editor && (!editor.id || edited) && <ConnectionForm key={`${editor.id ?? "new"}:${editor.round ?? 0}`}
      clientId={clientId} value={edited} items={items} jira={jira}
      suggestion={edited ? undefined : suggestedInstance(clientId, projects, items)}
      onSaved={(message, saved) => {
        setSaved({ text: message, warning: !!saved.warning });
        if (edited) setChecks(({ [edited.id]: _, ...rest }) => rest);
        // A refused key write keeps the form open on the saved record, with an empty key field.
        setEditor(current => saved.warning ? { id: saved.connection.id, round: (current?.round ?? 0) + 1 } : undefined);
        refresh();
      }} />}
  </section>;
}

function CheckResult({ result }: { result: JiraCheck }) {
  return <div role="status" className="lw-jira-check">
    <p>{result.account ? `Учётная запись Jira: ${result.account}. ` : ""}Статус: {result.status.label}.</p>
    {result.projects.length > 0 && <ul>
      {result.projects.map(project => <li key={project.key}>{project.key} — {project.available ? "доступен" : "нет доступа"}</li>)}
    </ul>}
  </div>;
}

function ConnectionForm({ clientId, value, items, jira, suggestion, onSaved }: {
  clientId: string;
  value?: JiraConnection;
  items: readonly JiraConnectionItem[];
  jira: JiraOperations;
  suggestion?: string;
  onSaved(message: string, saved: JiraConnectionItem & { warning?: string }): void;
}) {
  const mutation = useMutation();
  const needsKey = !value || !!value.disabled;
  const instanceHelp = useId();
  const [instanceError, setInstanceError] = useState<string>();
  const keyHelp = useId();
  return <div className="lw-jira-form">
    <Form rank="secondary" label={value ? "Сохранить подключение" : "Добавить подключение Jira"} pending={mutation.pending} resetOnSuccess={false}
      submit={async data => {
        const instance = value?.instance ?? fieldValue(data, "instance");
        const name = value ? null : jiraInstanceName.safeParse(instance);
        setInstanceError(name && !name.success ? name.error.issues[0]?.message : undefined);
        if (name && !name.success) return false;
        return mutation.run(async () => {
        const taken = new Set(items.map(item => item.connection.id));
        const parsed = jiraConnection.safeParse({
          kind: "jiraConnection", id: value?.id ?? recordId(instance, taken), clientId, instance,
          origin: normalizedOrigin(fieldValue(data, "origin")), email: fieldValue(data, "email"),
        });
        if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Проверьте значения полей.");
        const apiToken = typeof data.get("apiToken") === "string" ? String(data.get("apiToken")).trim() : "";
        if (needsKey && !apiToken) throw new Error("Укажите ключ API Atlassian.");
        const saved = await jira.save!({ connection: parsed.data, ...(value ? { expected: value } : {}), ...(apiToken ? { apiToken } : {}) });
        onSaved(saved.warning ?? (value ? "Подключение сохранено." : "Подключение добавлено."), saved);
        }, "");
      }}>
      {value
        ? <label>Имя инстанса<input value={value.instance} readOnly aria-readonly /></label>
        : <div className="lw-jira-key">
          <label>Имя инстанса<input name="instance" required maxLength={128} defaultValue={suggestion}
            aria-invalid={instanceError ? true : undefined} aria-describedby={instanceError ? instanceHelp : undefined}
            onChange={() => setInstanceError(undefined)} /></label>
          {instanceError && <small id={instanceHelp} role="alert">{instanceError}</small>}
        </div>}
      <label>Адрес Jira<input name="origin" type="url" required maxLength={200} placeholder="https://имя.atlassian.net"
        defaultValue={value?.origin} /></label>
      <label>Почта учётной записи Atlassian<input name="email" type="email" required maxLength={254} autoComplete="off"
        defaultValue={value?.email} /></label>
      <div className="lw-jira-key">
        <label>Ключ API Atlassian<input name="apiToken" type="password" autoComplete="new-password" maxLength={4096}
          required={needsKey} aria-describedby={needsKey ? undefined : keyHelp} /></label>
        {!needsKey && <small id={keyHelp}>Оставьте поле пустым, чтобы сохранить прежний ключ.</small>}
      </div>
    </Form>
    <Feedback mutation={mutation} />
  </div>;
}
