import { useEffect, useState, type ReactNode } from "react";
import type { ProjectMapView } from "../../core/domain/introduction-map.ts";
import type { ProjectsPort } from "../ports.ts";
import { projectsT as t } from "./server-badge.tsx";
import { SchemePanel } from "./scheme-view.tsx";
import { CodeGraphStatus, CodeGraphView } from "./code-graph-view.tsx";
import type { CodeGraphViewData } from "../code-graph.ts";
import { CodeGraphSettings } from "../settings/code-graph-settings.tsx";

type Port = Pick<ProjectsPort, "map" | "removeMap" | "introduce" | "codeGraph" | "scheme">;
interface Activity {
  subscribe(listener: () => void): () => void;
  run(runId: string): Promise<{ run: { state: string } }>;
}
type Saved = NonNullable<ProjectMapView["saved"]>;
const operations = ["build", "run", "check", "install"] as const;
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long" });

const styles = `
.project-map { box-sizing:border-box; padding:8px 16px 24px; min-width:0; max-width:76rem; overflow-wrap:anywhere; display:grid; gap:24px; line-height:1.5; }
.project-map > *, .project-map section { min-width:0; }
.project-map p, .project-map ul, .project-map dl, .project-map dd, .project-map h3 { margin:0; }
.project-map h3 { font-size:16px; font-weight:600; margin-bottom:10px; }
.project-map ul { padding-left:18px; }
.project-map code { font-size:12.5px; white-space:pre-wrap; }
.project-map-state { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; color:var(--muted-foreground); font-size:13px; }
.project-map-state [role=status] { padding:2px 8px; border:1px solid var(--border); border-radius:6px; color:var(--foreground); font-weight:600; }
.project-map-actions { display:flex; flex-wrap:wrap; gap:8px; }
.project-map-parts { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr)); gap:12px; align-items:start; }
.project-map-part { box-sizing:border-box; border:1px solid var(--border); padding:14px; border-radius:12px; min-width:0; display:grid; gap:8px; }
.project-map-part h4 { margin:0; font-size:14px; font-weight:600; display:flex; flex-wrap:wrap; gap:4px 8px; }
.project-map-part h4 small { font-weight:600; }
.project-map-part[data-stale="true"] { border-style:dashed; }
.project-map details { padding:0; border:0; min-width:0; }
.project-map summary { cursor:pointer; color:var(--muted-foreground); font-size:13px; }
.project-map details > dl, .project-map details > ul { margin-top:8px; }
.project-map dt { font-size:12.5px; color:var(--muted-foreground); }
.project-map dl { display:grid; gap:10px; }
.project-map-how { grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr)); }
.project-map-tabs { display:flex; flex-wrap:wrap; gap:4px; margin:8px 16px; }
.project-map-tabs button { border-color:transparent; }
.project-map-tabs button[aria-pressed=true] { background:var(--muted); font-weight:600; }
`;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3>{title}</h3>{children}</section>;
}

function Unread({ paths }: { paths: Saved["map"]["unread"] }) {
  const groups = new Map<string, string[]>();
  for (const { path, reason } of paths) {
    const members = groups.get(reason) ?? [];
    members.push(path);
    groups.set(reason, members);
  }
  return groups.size === 0 ? <p>{t("projects.map.none")}</p> : <>
    {Array.from(groups, ([reason, members]) => <details key={reason}>
      <summary>{reason} · {members.length}</summary>
      <ul>{members.slice(0, 200).map(path => <li key={path}><code>{path}</code></li>)}</ul>
      {members.length > 200 && <p>{t("projects.map.moreUnread", { count: members.length - 200 })}</p>}
    </details>)}
  </>;
}

function Details({ saved, checked, graph, scheme }: { saved: Saved; checked: boolean; graph?: CodeGraphViewData | undefined; scheme?: ReactNode }) {
  const { map, commit, createdAt, incomplete, stale } = saved;
  const titles = new Map(map.parts.map(part => [part.key, part.title]));
  const staleKeys = new Set(stale);
  const dependents = (key: string) => map.parts.filter(other => other.dependsOn.includes(key)).map(other => other.key);
  const links = (keys: readonly string[]) => keys.map(key => titles.get(key) ?? key).join(", ");
  return <>
    <header className="project-map-state">
      <p>{t("projects.map.checkedAt", { date: date.format(createdAt) })} <code title={commit}>{commit.slice(0, 9)}</code></p>
      {stale.length > 0 && <p role="status">{t("projects.map.outdated")}</p>}
      {incomplete && <p role="status">{t("projects.map.incomplete")}</p>}
      {!checked && <p role="status">{t("projects.map.unchecked")}</p>}
    </header>
    <Section title={t("projects.map.overview")}><p>{map.overview}</p></Section>
    {scheme === undefined ? <CodeGraphView parts={map.parts} {...(graph === undefined ? {} : { graph })}/> : <>
      {graph && <CodeGraphStatus graph={graph} showLimits={false}/>}
      {scheme}
    </>}
    <Section title={t("projects.map.parts")}>
      <div className="project-map-parts">{map.parts.map(part =>
        <article className="project-map-part" key={part.key} data-stale={staleKeys.has(part.key)}>
          <h4>{part.title}{staleKeys.has(part.key) && <small> · {t("projects.map.stale")}</small>}</h4>
          <p>{part.purpose}</p>
          {(part.mainFiles.length > 0 || part.tests.length > 0 || (graph === undefined && (dependents(part.key).length > 0 || part.dependsOn.length > 0))) && <details><summary>{t("projects.map.more")}</summary><dl>
            {part.mainFiles.length > 0 && <div><dt>{t("projects.map.mainFiles")}</dt><dd><code>{part.mainFiles.join("\n")}</code></dd></div>}
            {graph === undefined && part.dependsOn.length > 0 && <div><dt>{t("projects.map.depends")}</dt><dd>{links(part.dependsOn)}</dd></div>}
            {graph === undefined && dependents(part.key).length > 0 && <div><dt>{t("projects.map.dependents")}</dt><dd>{links(dependents(part.key))}</dd></div>}
            {part.tests.length > 0 && <div><dt>{t("projects.map.tests")}</dt><dd><code>{part.tests.join("\n")}</code></dd></div>}
          </dl></details>}
        </article>)}</div>
    </Section>
    <Section title={t("projects.map.howTo")}>
      <dl className="project-map-how">{operations.map(key => <div key={key}><dt>{t(`projects.map.${key}`)}</dt>
        <dd>{map.howTo[key] === null ? t("projects.map.unknown") : <><code>{map.howTo[key]}</code> <small>· {t("projects.map.unrun")}</small></>}</dd>
      </div>)}</dl>
    </Section>
    <Section title={t("projects.map.external")}>
      {map.external.length ? <ul>{map.external.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p>{t("projects.map.none")}</p>}
    </Section>
    <Section title={t("projects.map.unread")}><Unread paths={map.unread}/></Section>
  </>;
}

function schemeFor(projectId: string, port: Port, revision: number, activity?: Activity) {
  return port.scheme === undefined ? undefined
    : <SchemePanel projectId={projectId} port={port.scheme} revision={revision}
      {...(activity === undefined ? {} : { subscribe: activity.subscribe })}/>;
}

export function ProjectMap({ projectId, port, activity }: { projectId: string; port: Port; activity?: Activity }) {
  const [view, show] = useState<Awaited<ReturnType<NonNullable<Port["map"]>>>>();
  const [error, fail] = useState(false);
  const [busy, working] = useState(false);
  const [runId, started] = useState<string>();
  const [deleteError, failDelete] = useState(false);
  const [confirm, ask] = useState<string>();
  const [revision, reload] = useState(0);
  const read = port.map;
  useEffect(() => {
    let current = true;
    if (read !== undefined) void read(projectId).then(value => {
      if (current) { show(value); fail(false); }
    }).catch(() => { if (current) fail(true); });
    return () => { current = false; };
  }, [projectId, read, revision]);

  useEffect(() => {
    if (error || view?.graph?.activity === undefined) return;
    const timer = setTimeout(() => reload(current => current + 1), 3000);
    return () => clearTimeout(timer);
  }, [view, error]);

  useEffect(() => {
    if (runId === undefined || activity === undefined) return;
    let current = true;
    let pending = false;
    let repeat = false;
    async function check() {
      if (!current) return;
      if (pending) { repeat = true; return; }
      pending = true;
      do {
        repeat = false;
        const state = await activity?.run(runId!).then(({ run }) => run.state).catch(() => undefined);
        if (!current) return;
        if (state === "done" || state === "stopped") {
          current = false;
          started(undefined);
          reload(value => value + 1);
          return;
        }
      } while (repeat);
      pending = false;
    }
    const unsubscribe = activity.subscribe(() => void check());
    void check();
    return () => { current = false; unsubscribe(); };
  }, [activity, runId]);

  function reread() {
    if (busy || view?.bindingId == null || port.introduce === undefined) return;
    working(true);
    fail(false);
    void port.introduce({ projectId, bindingId: view.bindingId, map: true, review: false, wishes: [] })
      .then(reply => {
        if (reply.ok) started(reply.introductionRunId);
        else fail(true);
      }).catch(() => fail(true)).finally(() => working(false));
  }

  function remove() {
    if (busy || confirm === undefined || port.removeMap === undefined) return;
    working(true);
    failDelete(false);
    void port.removeMap(projectId, confirm).then(() => {
      show(previous => previous === undefined ? previous : { ...previous, saved: null });
    }).catch(() => failDelete(true)).finally(() => {
      reload(current => current + 1);
      ask(undefined);
      working(false);
    });
  }

  const saved = view?.saved;
  const scheme = schemeFor(projectId, port, revision, activity);
  return <article className="project-map" aria-label={t("projects.map.title")}>
    <style>{styles}</style>
    {error && <p role="alert">{t("projects.map.error")}</p>}
    {deleteError && <p role="alert">{t("projects.map.deleteError")}</p>}
    {view === undefined ? !error && <p role="status">{t("projects.map.loading")}</p>
      : saved ? <Details saved={saved} checked={view.checked} graph={view.graph} scheme={scheme}/> : <>
        <p>{t("projects.map.empty")}</p>
        {view.graph && <CodeGraphView parts={[]} graph={view.graph}/>}
      </>}
    {runId !== undefined && <p role="status">{t("projects.map.started")}</p>}
    <div className="project-map-actions">
      {view?.bindingId != null && port.introduce && <button type="button" disabled={busy || runId !== undefined} onClick={reread}>
        {t(saved ? "projects.map.reread" : "projects.map.start")}
      </button>}
      {saved?.fingerprint != null && port.removeMap && (confirm === undefined
        ? <button type="button" disabled={busy} onClick={() => { failDelete(false); ask(saved.fingerprint ?? undefined); }}>{t("projects.map.delete")}</button>
        : <>
          <button type="button" disabled={busy} onClick={remove}>{t("projects.map.confirmDelete")}</button>
          <button type="button" disabled={busy} onClick={() => ask(undefined)}>{t("projects.map.cancel")}</button>
        </>)}
      {error && <button type="button" disabled={busy} onClick={() => reload(current => current + 1)}>{t("projects.map.retry")}</button>}
    </div>
    {port.codeGraph && <details>
      <summary>{t("projects.graph.settings")}</summary>
      <CodeGraphSettings projectId={projectId} port={port.codeGraph} changed={() => reload(current => current + 1)}/>
    </details>}
  </article>;
}

export function ProjectMapTabs({ projectId, port, activity, children }: { projectId: string; port: Port; activity?: Activity; children: ReactNode }) {
  const [opened, open] = useState(false);
  return <>
    <style>{styles}</style>
    <nav className="project-map-tabs" aria-label={t("projects.map.navigation")}>
      <button type="button" aria-pressed={!opened} onClick={() => open(false)}>{t("projects.map.board")}</button>
      <button type="button" aria-pressed={opened} onClick={() => open(true)}>{t("projects.map.title")}</button>
    </nav>
    {opened ? <ProjectMap projectId={projectId} port={port} {...(activity === undefined ? {} : { activity })}/> : children}
  </>;
}
