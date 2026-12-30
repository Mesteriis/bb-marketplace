import { useId, type CSSProperties } from "react";
import type { SchemeNode, SchemeViewData } from "../../core/application/view/project-scheme.ts";
import { SCHEME_BOX, type SchemePoint } from "../../core/domain/scheme-geometry.ts";
import { placeSchemeLabels, schemeViewport } from "./scheme-labels.ts";
import { projectsT as t } from "./server-badge.tsx";

export const nodeTitle = (node: SchemeNode) => node.target?.kind === "unassigned" ? t("projects.scheme.unassigned") : node.title;
export const nodeSize = (node: SchemeNode) =>
  t(node.target === undefined ? "projects.scheme.files" : "projects.scheme.parts", { count: node.size });

function near(corner: SchemePoint, next: SchemePoint): string {
  const x = next.x - corner.x;
  const y = next.y - corner.y;
  const distance = Math.hypot(x, y);
  const fraction = Math.min(7, distance / 2) / (distance || 1);
  return `${corner.x + x * fraction} ${corner.y + y * fraction}`;
}

function path(points: readonly SchemePoint[]): string {
  return points.map(({ x, y }, i) => {
    const current = points[i]!;
    if (i === 0) return `M${x} ${y}`;
    const next = points[i + 1];
    if (next === undefined) return `L${x} ${y}`;
    return `L${near(current, points[i - 1]!)} Q${x} ${y} ${near(current, next)}`;
  }).join(" ");
}

const touches = (line: { a: string; b: string }, node: string | undefined) => line.a === node || line.b === node;

interface DiagramProps {
  readonly scene: SchemeViewData & { readonly placed: NonNullable<SchemeViewData["placed"]> };
  readonly active: string | undefined;
  focus(id: string | undefined): void;
  hover(id: string | undefined): void;
  open(node: SchemeNode): void;
}

function Marker({ id, color }: { id: string; color: string }) {
  return <marker id={id} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="9" markerHeight="9"
    markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0L8 4L0 8Z" fill={color}/></marker>;
}

function NodeButton({ node, active, muted, focus, hover, open }: Omit<DiagramProps, "scene" | "active"> &
  { node: SchemeNode; active: boolean; muted: boolean }) {
  return <button type="button" className="scheme-node" data-scheme-node={node.id} data-selected={active} data-muted={muted}
    title={node.purpose || nodeTitle(node)}
    onFocus={() => focus(node.id)} onBlur={() => focus(undefined)}
    onPointerEnter={() => hover(node.id)} onPointerLeave={() => hover(undefined)}
    onClick={() => open(node)}
    onKeyDown={event => {
      if (event.key === "Enter") { event.preventDefault(); open(node); }
    }}>
    <strong>{nodeTitle(node)}</strong><small>{nodeSize(node)}</small>
  </button>;
}

export function SchemeDiagram({ scene, active, focus, hover, open }: DiagramProps) {
  const marker = useId();
  const { lines, nodes } = scene.placed;
  const { x, y, width, height } = schemeViewport(scene.placed);
  const data = new Map(scene.nodes.map(node => [node.id, node]));
  const related = lines.filter(line => touches(line, active));
  const neighbors = new Set(related.flatMap(line => [line.a, line.b]));
  const labeled = (active === undefined && lines.length < 15 ? lines : related).filter(line => line.count > 0);
  const labels = placeSchemeLabels(lines, labeled, nodes);
  return <div className="scheme-canvas">
    <svg role="group" aria-label={t("projects.scheme.title")} viewBox={`${x} ${y} ${width} ${height}`}
      width={width} height={height} style={{ "--scheme-width": `${width}px` } as CSSProperties}>
      <defs>
        <Marker id={marker + "one"} color="var(--scheme-edge)"/>
        <Marker id={marker + "two"} color="var(--scheme-two)"/>
        <Marker id={marker + "on"} color="var(--scheme-focus)"/>
      </defs>
      <g aria-hidden="true">
        {lines.map(line => {
          const selected = touches(line, active);
          const kind = selected ? "on" : line.back ? "two" : "one";
          const head = `url(#${marker + kind})`;
          return <path key={JSON.stringify([line.a, line.b])} className="scheme-edge" data-kind={kind}
            data-muted={active !== undefined && !selected} d={path(line.points)}
            markerEnd={head} markerStart={line.back ? head : undefined}
            strokeWidth={1.3 + Math.min(2.2, Math.log10(Math.max(1, line.count + line.back)))}/>;
        })}
        {labels.map(({ line, text, x, y, width: labelWidth }) => <g className="scheme-count" key={JSON.stringify([line.a, line.b])}>
          <rect x={x - labelWidth / 2} y={y - 8} width={labelWidth} height={16}/>
          <text x={x} y={y + 4}>{text}</text>
        </g>)}
      </g>
      {nodes.map(({ id, x, y }) => {
        const node = data.get(id);
        return node && <foreignObject key={id} {...{ x, y }} width={SCHEME_BOX.width} height={SCHEME_BOX.height}>
          <NodeButton node={node} active={active === id} muted={active !== undefined && active !== id && !neighbors.has(id)}
            {...{ focus, hover, open }}/>
        </foreignObject>;
      })}
    </svg>
  </div>;
}
