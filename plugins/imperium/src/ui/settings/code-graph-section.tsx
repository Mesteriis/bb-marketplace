import { useState } from "react";
import type { CodeGraphSettingsPort } from "../code-graph.ts";
import type { ProjectsPort } from "../ports.ts";
import { projectsT as t } from "../projects/server-badge.tsx";
import { useRead } from "../state/use-read.ts";
import { CodeGraphSettings } from "./code-graph-settings.tsx";

const STYLE = `
details[data-part="code-graph-settings"] { border: 1px solid var(--border); border-radius: 8px; }
details[data-part="code-graph-settings"] > summary { padding: 12px; }
[data-part="graph-project"] { display: grid; gap: 8px; min-width: 0; padding: 8px 12px 12px; }
[data-part="graph-project"] > label { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
[data-part="graph-project"] > label select { max-width: 100%; }
`;

export function CodeGraphSection({ projectId, projects, port, group }: {
  projectId: string | null; projects: Pick<ProjectsPort, "list">; port: CodeGraphSettingsPort; group: string;
}) {
  const [open, setOpen] = useState(false);
  return <details name={group} data-part="code-graph-settings" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("projects.graph.settings")}</summary>
    <style>{STYLE}</style>
    {open && <div data-part="graph-project"><GraphProject projectId={projectId} projects={projects} port={port}/></div>}
  </details>;
}

function GraphProject({ projectId, projects, port }: {
  projectId: string | null; projects: Pick<ProjectsPort, "list">; port: CodeGraphSettingsPort;
}) {
  const [picked, pick] = useState<string>();
  const { data: response, load } = useRead(
    async () => ({ value: await projects.list().catch(() => undefined) }), "graph-projects",
  );
  if (!response) return <p role="status">{t("common.loading")}</p>;
  if (!response.value) return <p role="alert">{t("projects.details.failed")} <button type="button" onClick={load}>{t("common.retry")}</button></p>;
  const rows = response.value.projects;
  const selected = rows.find(row => row.projectId === (picked ?? projectId))?.projectId ?? "";
  return <>
    <label>{t("projects.dialog.target")} <select value={selected} onChange={event => pick(event.currentTarget.value)}>
      <option value="">{t("projects.graph.chooseProject")}</option>
      {rows.map(row => <option key={row.projectId} value={row.projectId}>{row.name}</option>)}
    </select></label>
    {selected && <CodeGraphSettings projectId={selected} port={port}/>}
  </>;
}
