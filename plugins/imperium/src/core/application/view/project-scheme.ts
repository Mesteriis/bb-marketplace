import { partLinks } from "../../domain/code-graph.ts";
import type { MapPart } from "../../domain/introduction-map.ts";
import { isSchemeTestEdge, schemeLinks, type BlockLink, type ResolvedScheme, type SchemeBlock, type SchemeRule } from "../../domain/project-scheme.ts";
import type { AbortSignalLike } from "../../ports/errors.ts";
import type { PlacedScheme, SchemeLayout } from "../../ports/scheme-layout.ts";
import { readProjectMap } from "../../storage/project-map.ts";
import { proposalDiff, readScheme, readSchemeProposal } from "../../storage/project-scheme.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { sharedMapGraphCache } from "../project-map-graph.ts";

export type SchemeSelection = { readonly kind: "block"; readonly id: string } | { readonly kind: "unassigned" };
export interface SchemeNode {
  readonly id: string;
  readonly title: string;
  readonly size: number;
  readonly purpose?: string;
  readonly target?: SchemeSelection;
}
interface SchemeScene {
  readonly title?: string;
  readonly composed: boolean;
  readonly checked: boolean;
  readonly nodes: readonly SchemeNode[];
  readonly links: readonly BlockLink[];
  readonly rules?: readonly SchemeRule[];
}
export type SchemeVariant = { readonly kind: "proposed" | "difference"; readonly runId: string };
export interface SchemeChoice { readonly id: string; readonly title: string }
export type SchemeDifference = Omit<NonNullable<ReturnType<typeof proposalDiff>>, "ids">;

export interface SchemeViewData extends SchemeScene {
  readonly proposals?: readonly SchemeChoice[];
  readonly difference?: SchemeDifference;
  readonly editable?: boolean;
  readonly placed: PlacedScheme | null;
  readonly layoutIssue?: "too_large" | "unavailable";
}

const unassigned = (scheme: ResolvedScheme): SchemeBlock =>
  ({ key: "unassigned", title: "", purpose: "", parts: scheme.unassigned });

function groups(scheme: ResolvedScheme) {
  const blocks = scheme.blocks.map(block => ({
    ...block, key: "b:" + block.key, target: { kind: "block", id: block.key } as const,
  }));
  return scheme.unassigned.length ? [...blocks, { ...unassigned(scheme), target: { kind: "unassigned" } as const }] : blocks;
}

function level(parts: readonly MapPart[], scheme: ResolvedScheme | undefined, selection: SchemeSelection | undefined) {
  if (scheme !== undefined && selection === undefined) {
    const blocks = groups(scheme);
    return { blocks, nodes: blocks.map(({ key, title, parts, purpose, target }) =>
      ({ id: key, title, size: parts.length, purpose, target })) };
  }
  const block = chosenBlock(scheme, selection);
  if (selection !== undefined && block === undefined) return undefined;
  const included = block === undefined ? parts : parts.filter(part => block.parts.includes(part.key));
  return {
    ...(block === undefined ? {} : { title: block.title }),
    blocks: included.map(({ key, title, purpose }) => ({ key: "p:" + key, title, purpose, parts: [key] })),
    nodes: included.map(({ key, title, paths, purpose }) => ({ id: "p:" + key, title, size: paths.length, purpose })),
  };
}

function chosenBlock(scheme: ResolvedScheme | undefined, selection: SchemeSelection | undefined): SchemeBlock | undefined {
  if (scheme === undefined || selection === undefined) return undefined;
  return selection.kind === "unassigned" ? unassigned(scheme) : scheme.blocks.find(block => block.key === selection.id);
}

function codeAtMap(reader: SqlReader, scope: object, projectId: string, saved: NonNullable<ReturnType<typeof readProjectMap>>) {
  const graph = sharedMapGraphCache(scope).read(reader, projectId)?.graph;
  if (graph === undefined || graph.bindingId !== saved.bindingId || graph.sourceKey === null || graph.sourceKey !== saved.sourceKey) {
    return { checked: false, files: [] };
  }
  return { checked: !graph.stale && graph.builders.some(builder => builder.files !== undefined), files: graph.files };
}

export function readSchemeScene(reader: SqlReader, scope: object, projectId: string,
  selection?: SchemeSelection, includeTests = false, proposal?: ResolvedScheme): SchemeScene | undefined {
  const saved = readProjectMap(reader, projectId);
  if (saved === undefined) return undefined;
  const scheme = proposal ?? readScheme(reader, projectId);
  const scene = level(saved.map.parts, scheme, selection);
  if (scene === undefined) return undefined;
  if (proposal !== undefined && selection === undefined) {
    const rules = proposal.rules.map(rule => ({ ...rule, from: "b:" + rule.from, to: "b:" + rule.to }));
    const links = rules.filter(rule => rule.state === "allowed").map(({ from, to }) =>
      ({ a: from, b: to, count: 0, back: 0, sample: [] }));
    return { composed: true, checked: true, nodes: scene.nodes, links, rules };
  }
  const { checked, files } = codeAtMap(reader, scope, projectId, saved);
  const edges = includeTests ? files : files.filter(edge => !isSchemeTestEdge(edge));
  return {
    ...("title" in scene && scene.title !== undefined ? { title: scene.title } : {}),
    composed: scheme !== undefined,
    checked,
    nodes: scene.nodes,
    links: schemeLinks({ blocks: scene.blocks, rules: [] }, partLinks(saved.map.parts, edges, includeTests), includeTests),
  };
}

export async function placeSchemeScene(scene: SchemeScene, layout: SchemeLayout, signal?: AbortSignalLike): Promise<SchemeViewData> {
  const { nodes, links } = scene;
  if (nodes.length === 0) return { ...scene, placed: null };
  try {
    const placed = await layout.place({
      nodes: nodes.map(({ id }) => ({ id })),
      links: links.map(({ a, b, count, back }) => ({ a, b, count, back })),
    }, signal);
    return { ...scene, placed };
  } catch (error) {
    const layoutIssue = error instanceof Error && ["scheme_layout_timeout", "scheme_layout_too_large"].includes(error.message)
      ? "too_large" : "unavailable";
    return { ...scene, placed: null, layoutIssue };
  }
}

export function readSchemeChoices(reader: SqlReader, projectId: string): readonly SchemeChoice[] {
  return reader.all<SchemeChoice>(`SELECT c.id,c.title FROM project_scheme_proposal p
    JOIN campaign c ON c.id=p.campaign_id AND c.project_id=p.project_id
    JOIN pipeline_run r ON r.campaign_id=c.id
    WHERE p.project_id=? AND r.state IN ('backlog','running','paused','waiting_owner')
    ORDER BY c.created_at DESC,c.id`, [projectId]).filter(({ id }) => proposalDiff(reader, id) !== undefined);
}

export function readSchemeVariant(reader: SqlReader, scope: object, projectId: string, selection: SchemeSelection | undefined,
  includeTests: boolean, variant: SchemeVariant | undefined) {
  const proposals = readSchemeChoices(reader, projectId);
  if (variant === undefined) {
    const scene = readSchemeScene(reader, scope, projectId, selection, includeTests);
    return scene === undefined ? undefined : { scene, proposals };
  }
  if (!proposals.some(({ id }) => id === variant.runId)) return undefined;
  if (variant.kind === "proposed") {
    const proposal = readSchemeProposal(reader, variant.runId);
    if (proposal === undefined) return undefined;
    const scene = readSchemeScene(reader, scope, projectId, selection, includeTests, proposal.scheme);
    return scene === undefined ? undefined : { scene, proposals };
  }
  const difference = proposalDiff(reader, variant.runId);
  return difference === undefined ? undefined : { scene: { nodes: [], links: [], checked: true, composed: true }, proposals, difference };
}
