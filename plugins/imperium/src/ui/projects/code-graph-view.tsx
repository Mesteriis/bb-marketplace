import { useId, useRef, useState } from "react";
import type { CodeGraphViewData, GraphBuilderStatus, GraphPartLink } from "../code-graph.ts";
import { gridCodeGraph, type CodeGraphLayout, type GraphNodeBox } from "./code-graph-layout.ts";
import { projectsT as t } from "./server-badge.tsx";

interface Part {
  readonly key: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
}

const empty: CodeGraphViewData = { builders: [], hasFileGraph: false, links: [] };

const styles = `
.code-graph { container-type:inline-size; min-width:0; display:grid; gap:14px; }
.code-graph h3, .code-graph h4, .code-graph p { margin:0; }
.code-graph-diagram { display:none; position:relative; width:100%; overflow:hidden; background:var(--muted); border-radius:12px; }
.code-graph-diagram svg { position:absolute; inset:0; width:100%; height:100%; color:var(--foreground); }
.code-graph-diagram button { position:absolute; z-index:1; white-space:normal; overflow-wrap:anywhere; padding:2px 6px; height:auto; }
.code-graph-diagram button span { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.code-graph button[aria-pressed=true] { border-color:var(--foreground); background:var(--foreground); color:var(--background); }
.code-graph button:focus-visible, .code-graph h4:focus-visible { outline:2px solid var(--ring,var(--foreground)); outline-offset:3px; }
.code-graph-list { display:flex; gap:6px; flex-wrap:wrap; }
.code-graph-list button { white-space:normal; overflow-wrap:anywhere; max-width:100%; height:auto; min-height:32px; }
.code-graph-detail { border:1px solid var(--border); border-radius:12px; padding:12px 14px; display:grid; gap:12px; }
.code-graph-links { display:grid; gap:14px; grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr)); }
.code-graph-links ul { padding:0; list-style:none; display:grid; gap:10px; }
.code-graph-links button { appearance:none; padding:0; border:0; color:inherit; background:none; text-decoration:underline; text-underline-offset:3px; text-align:left; height:auto; }
.code-graph-links small, .code-graph-links p { color:var(--muted-foreground); }
.code-graph-links code { display:block; white-space:normal; overflow-wrap:anywhere; }
@container (min-width:780px) {
  .code-graph-diagram { display:block; }
  .code-graph-list { display:none; }
}
`;

export function graphBuilderState({ state, commit }: GraphBuilderStatus): string {
  const title = t(`projects.graph.state.${state}`);
  return state === "stale" && commit ? t("projects.graph.staleCommit", { commit: commit.slice(0, 9) }) : title;
}

function arrow(from: GraphNodeBox, to: GraphNodeBox) {
  if (from.y === to.y) {
    const right = from.x < to.x;
    const x = right ? from.x + from.width : from.x;
    const end = right ? to.x : to.x + to.width;
    const y = from.y + from.height / 2;
    if (Math.abs(end - x) <= 64) return `M${x},${y} H${end}`;
    const rail = from.y - 7;
    return `M${x},${y} h${right ? 9 : -9} V${rail} H${end + (right ? -9 : 9)} V${y} H${end}`;
  }
  const down = from.y < to.y;
  const x = from.x + from.width / 2;
  const end = to.x + to.width / 2;
  const y = down ? from.y + from.height : from.y;
  const toY = down ? to.y : to.y + to.height;
  const rail = y + (down ? 9 : -9);
  const approach = toY + (down ? -9 : 9);
  const lane = to.x - 12;
  return `M${x},${y} V${rail} H${lane} V${approach} H${end} V${toY}`;
}

function Diagram({ parts, selected, links, select, layout }: {
  parts: readonly Part[]; selected: string; links: readonly Link[];
  select: (key: string) => void; layout: CodeGraphLayout;
}) {
  const marker = useId();
  const { width, height, nodes } = layout(parts.map(part => part.key));
  const boxes = new Map(nodes.map(node => [node.key, node]));
  const titles = new Map(parts.map(part => [part.key, part.title]));
  const arrows = new Map(links.filter(({ from, to }) => from === selected || to === selected)
    .map(link => [JSON.stringify([link.from, link.to]), link]));
  return <>
    <div className="code-graph-diagram" style={{ aspectRatio: `${width} / ${height}` }}>
      <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <defs><marker id={marker} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L8,4 L0,8 Z" fill="currentColor"/>
        </marker></defs>
        {[...arrows].map(([key, link]) => {
          const from = boxes.get(link.from);
          const to = boxes.get(link.to);
          return from && to && <path key={key} data-graph-arrow="" d={arrow(from, to)}
            fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={link.code ? undefined : "4 4"} markerEnd={`url(#${marker})`}/>;
        })}
      </svg>
      {nodes.map(node => <button key={node.key} type="button" aria-pressed={node.key === selected} title={titles.get(node.key)}
        style={{ left: node.x / width * 100 + "%", top: node.y / height * 100 + "%", width: node.width / width * 100 + "%",
          minHeight: node.height / height * 100 + "%" }} onClick={() => select(node.key)}><span>{titles.get(node.key)}</span></button>)}
    </div>
    <div className="code-graph-list" role="group" aria-label={t("projects.graph.parts")}>
      {parts.map(({ key, title }) => <button type="button" key={key} aria-pressed={selected === key} onClick={() => select(key)}>{title}</button>)}
    </div>
  </>;
}

type Link = Pick<GraphPartLink, "from" | "to"> & { readonly code?: GraphPartLink };
function partLinks(parts: readonly Part[], { links, hasFileGraph }: CodeGraphViewData): Link[] {
  const keys = new Set(parts.map(part => part.key));
  const code = links.filter(({ from, to }) => from !== to && keys.has(from) && keys.has(to)).map(link => ({ from: link.from, to: link.to, code: link }));
  if (hasFileGraph) return code;
  const known = new Set(code.map(({ from, to }) => JSON.stringify([from, to])));
  return [...code, ...parts.flatMap(({ key, dependsOn }) => dependsOn.filter(to => to !== key && keys.has(to) &&
    !known.has(JSON.stringify([key, to]))).map(to => ({ from: key, to })))];
}

function Links({ title, links, neighbor, names, select, titles }: {
  title: string; links: readonly Link[]; neighbor: "from" | "to"; names: ReadonlyMap<string, string>;
  select(key: string): void; titles: ReadonlyMap<string, string>;
}) {
  return <section><h4>{title}</h4>
    {links.length === 0 ? <p>{t("projects.graph.noLinks")}</p> : <ul>{links.map(link => {
      const key = link[neighbor];
      const code = link.code;
      const source = code === undefined ? t("projects.graph.model") : code.confirmed
        ? t("projects.graph.confirmed") : t("projects.graph.code", { names: code.builders.map(id => names.get(id) ?? id).join(", ") });
      return <li key={JSON.stringify([key, code?.scope])}>
        <button type="button" onClick={() => select(key)}>{titles.get(key)}</button>{" "}<small>{source}{code?.scope === "package" && ` · ${t("projects.graph.goPackage", { language: "Go" })}`}</small>
        {code && code.sample.map(({ from, to, line }) =>
          <code key={JSON.stringify([from, to, line])}>{from}{line !== null ? `:${line}` : ""} → {to}</code>)}
        {code?.hidden ? <small>{t("projects.map.moreUnread", { count: code.hidden })}</small> : null}
      </li>;
    })}</ul>}
  </section>;
}

const statusStyle = `.code-graph-status { display:flex; flex-wrap:wrap; gap:6px 16px; color:var(--muted-foreground); font-size:13px; overflow-wrap:anywhere; }`;

export function CodeGraphStatus({ graph, showLimits = true }: { graph: CodeGraphViewData; showLimits?: boolean }) {
  return <div className="code-graph-status">
    <style>{statusStyle}</style>
    {graph.builders.length ? graph.builders.map(builder => <span key={builder.id}>
      {builder.name} · {graphBuilderState(builder)}{builder.reason && ` · ${builder.reason}`}
    </span>) : graph.activity === undefined && <span>{t("projects.graph.state.empty")}</span>}
    {graph.activity && <span role="status">{t(`projects.graph.state.${graph.activity}`)}</span>}
    {graph.freshness === "unchecked" && <span role="status">{t("projects.map.unchecked")}</span>}
    {showLimits && !!graph.hidden && <span>{t("projects.graph.hidden", { count: graph.hidden })}</span>}
    {showLimits && !!graph.hiddenLinks && <span>{t("projects.graph.hiddenLinks", { count: graph.hiddenLinks })}</span>}
    {graph.hasFileGraph && <span>{t("projects.graph.coverage", { language: "SQL" })}</span>}
  </div>;
}

export function CodeGraphView({ parts, graph = empty, layout = gridCodeGraph }: {
  parts: readonly Part[]; graph?: CodeGraphViewData; layout?: CodeGraphLayout;
}) {
  const shown = parts.slice(0, 40);
  const title = useId();
  const moveFocus = useRef(false);
  const [picked, select] = useState<string>();
  const current = shown.find(part => part.key === picked) ?? shown[0];
  const links = partLinks(shown, graph);
  const names = new Map(graph.builders.map(({ id, name }) => [id, name]));
  const titles = new Map(shown.map(({ key, title: name }) => [key, name]));
  const related = (key: string) => { moveFocus.current = true; select(key); };
  return <section className="code-graph" aria-labelledby={title}>
    <style>{styles}</style>
    <h3 id={title}>{t("projects.graph.parts")}</h3>
    <CodeGraphStatus graph={graph}/>
    {current && <>
      <Diagram parts={shown} selected={current.key} links={links} select={select} layout={layout}/>
      <div className="code-graph-detail" data-graph-detail="">
        <h4 key={current.key} tabIndex={-1} ref={element => {
          if (element && moveFocus.current) { moveFocus.current = false; element.focus(); }
        }}>{current.title}</h4>
        <div className="code-graph-links">
          <Links title={t("projects.map.depends")} links={links.filter(link => link.from === current.key)} neighbor="to" names={names} titles={titles} select={related}/>
          <Links title={t("projects.graph.usedBy")} links={links.filter(link => link.to === current.key)} neighbor="from" names={names} titles={titles} select={related}/>
        </div>
      </div>
    </>}
  </section>;
}
