import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { SchemeChoice, SchemeNode, SchemeSelection, SchemeVariant, SchemeViewData } from "../../core/application/view/project-scheme.ts";
import { SchemeChanges } from "../pipeline/scheme-proposal.tsx";
import { SchemeDownload, SchemeVariants, type SchemeMode } from "./scheme-view-actions.tsx";
import { nodeSize, nodeTitle, SchemeDiagram } from "./scheme-view-diagram.tsx";
import { schemeStyles } from "./scheme-view-style.ts";
import { projectsT as t } from "./server-badge.tsx";

export interface SchemeViewPort {
  read(projectId: string, selection?: SchemeSelection, includeTests?: boolean, variant?: SchemeVariant): Promise<SchemeViewData>;
  compose?(projectId: string): Promise<void>;
}

function Legend({ counted }: { counted: boolean }) {
  return <div className="scheme-legend">
    <span><i/>{t("projects.scheme.depends")}</span>
    <span><i data-two=""/>{t("projects.scheme.mutual")}</span>
    {counted && <span>{t("projects.scheme.numbers")}</span>}
  </div>;
}

function Connections({ scene }: { scene: SchemeViewData }) {
  const names = new Map(scene.nodes.map(node => [node.id, nodeTitle(node)]));
  return <section className="scheme-links" aria-label={t("projects.scheme.links")}>
    <h4>{t("projects.scheme.links")}</h4>
    {scene.links.length === 0 && <p>{t("projects.graph.noLinks")}</p>}
    {scene.links.map(({ a, b, count, back, sample }) => <details key={JSON.stringify([a, b])}>
      <summary>{names.get(a)} {back ? "↔" : "→"} {names.get(b)} · {count}{back ? ` / ${back}` : ""}</summary>
      <ul>{sample.map(({ from, to, line }, index) => <li key={JSON.stringify([from, to, line, index])}>
        <code>{from}{line !== null ? `:${line}` : ""} → {to}</code>
      </li>)}</ul>
    </details>)}
  </section>;
}

function ProposedRules({ scene }: { scene: SchemeViewData }) {
  const names = new Map(scene.nodes.map(node => [node.id, nodeTitle(node)]));
  return <section className="scheme-links">
    <h4>{t("projects.scheme.rules")}</h4>
    {scene.rules?.length === 0 && <p>{t("projects.graph.noLinks")}</p>}
    <ul>{scene.rules?.map(rule => <li key={JSON.stringify([rule.from, rule.to])}>
      <strong>{t(`projects.scheme.rule.${rule.state}`)}</strong>{" · "}{names.get(rule.from)} → {names.get(rule.to)}
      <p>{rule.why}</p>
    </li>)}</ul>
  </section>;
}

function SchemeContent({ scene, active, focus, hover, open }: {
  scene: SchemeViewData; active: string | undefined;
  focus(id: string | undefined): void; hover(id: string | undefined): void; open(node: SchemeNode): void;
}) {
  const { placed, layoutIssue } = scene;
  return <>
    {layoutIssue && <p role="status">{t(`projects.scheme.${layoutIssue}`)}</p>}
    {placed === null ? <div className="scheme-nodes">
      {scene.nodes.map(node => node.target === undefined
        ? <span key={node.id}>{nodeTitle(node)} · {nodeSize(node)}</span>
        : <button data-scheme-node={node.id} type="button" key={node.id} onClick={() => open(node)}>{nodeTitle(node)} · {nodeSize(node)}</button>)}
    </div> : <SchemeDiagram scene={{ ...scene, placed }} {...{ active, focus, hover, open }}/>}
    {scene.rules === undefined ? <Connections scene={scene}/> : <ProposedRules scene={scene}/>}
  </>;
}

type Pane = { readonly level?: SchemeSelection; readonly includeTests: boolean; readonly variant?: SchemeVariant };
type Response = { readonly pane: Pane; readonly scene?: SchemeViewData };

export function SchemePanel(props: { projectId: string; port: SchemeViewPort; revision?: number; subscribe?: (fn: () => void) => () => void }) {
  return <ProjectScheme key={props.projectId} {...props}/>;
}

function readPane(read: SchemeViewPort["read"], projectId: string, pane: Pane) {
  return pane.variant === undefined ? read(projectId, pane.level, pane.includeTests)
    : read(projectId, pane.level, pane.includeTests, pane.variant);
}

function useScene(projectId: string, read: SchemeViewPort["read"], pane: Pane, revision: number) {
  const [response, show] = useState<Response>();
  useEffect(() => {
    let current = true;
    void readPane(read, projectId, pane).then(scene => {
      if (current) show({ pane, scene });
    }).catch(() => { if (current) show({ pane }); });
    return () => { current = false; };
  }, [projectId, read, pane, revision]);
  return response?.pane === pane ? response : undefined;
}

function ComposeButton({ compose, projectId, enabled, sent }: {
  compose: SchemeViewPort["compose"]; projectId: string; enabled: boolean; sent(): void;
}) {
  const [state, set] = useState<"idle" | "sending" | "sent" | "error">("idle");
  if (compose === undefined || !enabled) return null;
  function submit() {
    if (compose === undefined) return;
    set("sending");
    void compose(projectId).then(() => { set("sent"); sent(); }).catch(() => set("error"));
  }
  return <div>
    <button type="button" disabled={state === "sending"} onClick={submit}>{t("projects.scheme.compose")}</button>
    {state === "error" && <p role="alert">{t("projects.scheme.composeError")}</p>}
    {state === "sent" && <p role="status">{t("projects.scheme.composeSent")}</p>}
  </div>;
}

function useFocusReturn(response: Response | undefined) {
  const area = useRef<HTMLElement>(null);
  const next = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (response?.scene === undefined || next.current === undefined) return;
    const where = next.current === "back" ? area.current?.querySelector<HTMLElement>("[data-scheme-back]")
      : Array.from(area.current?.querySelectorAll<HTMLElement>("[data-scheme-node]") ?? []).find(item => item.dataset.schemeNode === next.current);
    where?.focus();
    next.current = undefined;
  }, [response]);
  return { area, next };
}

function SceneResult({ response, retry, compose, display }: {
  response: Response | undefined; retry(): void; compose(scene: SchemeViewData): ReactNode; display(scene: SchemeViewData): ReactNode;
}) {
  if (response === undefined) return <p role="status">{t("projects.map.loading")}</p>;
  const { scene } = response;
  if (scene === undefined) return <div role="alert">{t("projects.scheme.readError")} <button type="button"
    onClick={retry}>{t("projects.map.retry")}</button></div>;
  if (scene.difference) return <SchemeChanges proposal={scene.difference}/>;
  return <>
    {!scene.checked && <p role="status">{t("projects.scheme.unchecked")}</p>}
    {!scene.composed && compose(scene)}
    {scene.placed !== null && <Legend counted={scene.rules === undefined}/>}
    {display(scene)}
  </>;
}

function sceneTitle(scene: SchemeViewData | undefined, pane: Pane, mode: SchemeMode): string {
  if (pane.level?.kind === "unassigned") return t("projects.scheme.unassigned");
  return scene?.title || t(mode === "actual" ? "projects.scheme.title" : `projects.scheme.${mode}`);
}

function useSchemeVariants(scene: SchemeViewData | undefined, pane: Pane, setPane: (value: Pane) => void, clear: () => void) {
  const [choices, setChoices] = useState<readonly SchemeChoice[]>([]);
  const [request, setRequest] = useState<string>();
  useEffect(() => { if (scene?.proposals !== undefined) setChoices(scene.proposals); }, [scene?.proposals]);
  const selected = choices.find(({ id }) => id === request)?.id ?? choices[0]?.id;
  const mode: SchemeMode = pane.variant?.kind ?? "actual";
  function show(next: SchemeMode, id = selected) {
    if (next === "actual") setPane({ includeTests: pane.includeTests });
    else if (id !== undefined) setPane({ includeTests: pane.includeTests, variant: { kind: next, runId: id } });
    clear();
  }
  function choose(id: string) {
    setRequest(id);
    if (mode !== "actual") show(mode, id);
  }
  return { choices, selected, mode, show, choose };
}

function ProjectScheme({ projectId, port, revision = 0, subscribe }: Parameters<typeof SchemePanel>[0]) {
  const [pane, setPane] = useState<Pane>({ includeTests: false });
  const [focused, focus] = useState<string>();
  const [hovered, hover] = useState<string>();
  const [reload, refresh] = useState(0);
  const [watch, setWatch] = useState(false);
  const response = useScene(projectId, port.read, pane, revision + reload);
  const scene = response?.scene;
  const variants = useSchemeVariants(scene, pane, setPane, () => { hover(undefined); focus(undefined); });
  const { area, next } = useFocusReturn(response);
  const opener = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!watch || scene?.composed || subscribe === undefined) return;
    return subscribe(() => refresh(value => value + 1));
  }, [watch, scene?.composed, subscribe]);

  function open(node: SchemeNode) {
    focus(node.id);
    if (node.target === undefined) return;
    opener.current = node.id;
    next.current = "back";
    hover(undefined);
    focus(undefined);
    setPane({ ...pane, level: node.target });
  }

  function back() {
    next.current = opener.current;
    hover(undefined);
    focus(undefined);
    const { level: _level, ...overview } = pane;
    setPane(overview);
  }

  function keyboard(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Escape") { hover(undefined); focus(undefined); }
  }

  return <section className="scheme-view" ref={area} aria-label={t("projects.scheme.title")}
    onKeyDown={keyboard} onClick={event => event.stopPropagation()}>
    <style>{schemeStyles}</style>
    <header>
      {pane.level && <button type="button" data-scheme-back="" onClick={back}>{t("projects.scheme.back")}</button>}
      <h3>{sceneTitle(scene, pane, variants.mode)}</h3>
      <SchemeToolbar scene={scene} pane={pane} setPane={setPane}/>
    </header>
    <SchemeVariants {...variants}/>
    <SceneResult response={response} retry={() => refresh(value => value + 1)}
      compose={scene => <ComposeButton projectId={projectId} compose={port.compose} enabled={scene.editable !== false}
        sent={() => { setWatch(true); refresh(value => value + 1); }}/>}
      display={scene => <SchemeContent scene={scene} active={hovered ?? focused} {...{ focus, hover, open }}/>}/>
  </section>;
}

function SchemeToolbar({ scene, pane, setPane }: { scene: SchemeViewData | undefined; pane: Pane; setPane(value: Pane): void }) {
  if (pane.variant?.kind === "difference") return null;
  return <>
    {scene?.rules === undefined && <label className="scheme-tests"><input type="checkbox" checked={pane.includeTests} onChange={event => {
      setPane({ ...pane, includeTests: event.currentTarget.checked });
    }}/>{t("projects.scheme.tests")}</label>}
    {scene && scene.nodes.length > 0 && <SchemeDownload scene={scene}/>}
  </>;
}
