import { useEffect, useId, useState } from "react";
import type { JiraConnection } from "../../../core/registry/model.ts";
import { describeIssue } from "../primitives.tsx";

export type ProjectJira = {
  /** The client's own connections; other clients' connections are never offered. */
  connections: readonly JiraConnection[];
  /** Projects visible to a connection's Jira account. Absent without the time scope. */
  projects?(instance: string): Promise<{ key: string; name: string }[]>;
};

type Catalog = { instance: string } & (
  | { state: "loading" }
  | { state: "ready"; projects: { key: string; name: string }[] }
  | { state: "error"; reason: string }
);

function host(origin: string) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/**
 * The project's tracker link: a connection of the same client and a project key.
 * A stored instance without a connection stays selectable and is saved unchanged.
 */
export function JiraProjectFields({ jira, instance: storedInstance, projectKey: storedKey }: {
  jira: ProjectJira;
  instance?: string;
  projectKey?: string;
}) {
  const helpId = useId();
  const [instance, setInstance] = useState(storedInstance ?? "");
  const [catalog, setCatalog] = useState<Catalog>();
  // A key typed while the list loads survives the switch to the list.
  const [typed, setTyped] = useState("");
  const connection = jira.connections.find(item => item.instance === instance);
  const load = connection && !connection.disabled ? jira.projects : undefined;

  useEffect(() => {
    if (!load || !instance) return;
    let current = true;
    setCatalog({ instance, state: "loading" });
    load(instance).then(projects => { if (current) setCatalog({ instance, state: "ready", projects }); },
      issue => { if (current) setCatalog({ instance, state: "error", reason: describeIssue(issue) }); });
    return () => { current = false; };
  }, [load, instance]);

  const known = jira.connections.some(item => item.instance === storedInstance);
  const keepKey = instance === storedInstance ? storedKey : undefined;
  const list = catalog?.instance === instance ? catalog : undefined;
  let manualReason: string | undefined;
  if (instance && !connection) manualReason = `Подключение «${instance}» не создано: ключ проекта вводится вручную.`;
  else if (connection?.disabled) manualReason = "Подключение отключено: ключ проекта вводится вручную.";
  else if (connection && !jira.projects) manualReason = "Список проектов Jira доступен при доступе к учёту времени: введите ключ вручную.";
  else if (list?.state === "error") manualReason = `Список проектов Jira недоступен: ${list.reason} Введите ключ вручную.`;

  return <>
    <label>Подключение Jira
      <select name="jiraInstance" value={instance} onChange={event => {
        setInstance(event.target.value);
        setTyped("");
      }}>
        <option value="">Без трекера</option>
        {jira.connections.map(item => <option key={item.id} value={item.instance}>
          {item.instance} — {host(item.origin)}{item.disabled ? " (отключено)" : ""}
        </option>)}
        {storedInstance && !known && <option value={storedInstance}>{storedInstance} — не подключено</option>}
      </select>
    </label>
    {instance && (manualReason || !list || list.state !== "ready"
      ? <div className="lw-jira-key">
        <label>Проект в Jira<input key={`manual:${instance}`} name="jiraProjectKey" required maxLength={128}
          pattern="[A-Z][A-Z0-9_]*" title="Ключ проекта Jira латинскими заглавными буквами, например EDGR"
          defaultValue={typed || keepKey} onChange={event => setTyped(event.target.value.trim())} aria-describedby={helpId} /></label>
        <small id={helpId} role={list?.state === "error" ? "alert" : undefined}>
          {manualReason ?? "Загружается список проектов Jira…"}
        </small>
      </div>
      : <label>Проект в Jira
        <select key={`list:${instance}`} name="jiraProjectKey" required defaultValue={typed || keepKey || ""}>
          <option value="">Выберите проект Jira</option>
          {typed && typed !== keepKey && !list.projects.some(project => project.key === typed) &&
            <option value={typed}>{typed} — введено вручную</option>}
          {keepKey && !list.projects.some(project => project.key === keepKey) &&
            <option value={keepKey}>{keepKey} — нет в списке Jira</option>}
          {list.projects.map(project => <option key={project.key} value={project.key}>{project.key} — {project.name}</option>)}
        </select>
      </label>)}
  </>;
}
