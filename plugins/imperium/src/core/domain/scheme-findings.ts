import type { FileEdge } from "./code-graph.ts";
import type { BlockLink, Scheme, SchemeBlock } from "./project-scheme.ts";

type LocatedEdge = FileEdge & { readonly line: number };

export interface SchemeFinding {
  readonly kind: "cycle" | "forbidden" | "isolated" | "hub";
  readonly blocks: readonly string[];
  readonly locations: readonly LocatedEdge[];
  readonly parts: readonly string[];
}

interface Direction {
  readonly from: string;
  readonly to: string;
  readonly samples: readonly FileEdge[];
}

const compare = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;

function directions(links: readonly BlockLink[]): Direction[] {
  return links.flatMap(({ a, b, count, back, sample }) => {
    // schemeLinks даёт сначала примеры основного направления, затем обратного.
    const forward = Math.min(count, 3);
    return [
      ...(count === 0 ? [] : [{ from: a, to: b, samples: sample.slice(0, forward) }]),
      ...(back === 0 ? [] : [{ from: b, to: a, samples: sample.slice(forward) }]),
    ];
  }).sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to));
}

function witness({ samples }: Direction): LocatedEdge[] {
  const edge = samples.find((item): item is LocatedEdge => item.line !== null);
  return edge === undefined ? [] : [edge];
}

function grouped(edges: readonly Direction[], side: "from" | "to"): ReadonlyMap<string, Direction[]> {
  const out = new Map<string, Direction[]>();
  for (const edge of edges) {
    const group = out.get(edge[side]) ?? [];
    group.push(edge);
    out.set(edge[side], group);
  }
  return out;
}

/** По одному короткому пути на начало цикла, без повторов циклическими перестановками. */
function cycleAt(start: string, byFrom: ReadonlyMap<string, Direction[]>): readonly Direction[] {
  const seen = new Set([start]);
  const queue: { at: string; path: Direction[] }[] = [{ at: start, path: [] }];
  for (const { at, path } of queue) {
    for (const edge of byFrom.get(at) ?? []) {
      if (edge.to === start) return [...path, edge];
      if (edge.to < start || seen.has(edge.to)) continue;
      seen.add(edge.to);
      queue.push({ at: edge.to, path: [...path, edge] });
    }
  }
  return [];
}

function cycles(blocks: readonly SchemeBlock[], byFrom: ReadonlyMap<string, Direction[]>): SchemeFinding[] {
  return blocks.flatMap(({ key }) => {
    const loop = cycleAt(key, byFrom);
    return loop.length === 0 ? [] : [{ kind: "cycle", blocks: loop.map(edge => edge.from), locations: loop.flatMap(witness), parts: [] }];
  });
}

function forbidden(scheme: Scheme, edges: readonly Direction[]): SchemeFinding[] {
  const banned = new Set(scheme.rules.filter(({ state }) => state === "forbidden").map(({ from, to }) => JSON.stringify([from, to])));
  return edges.filter(({ from, to }) => banned.has(JSON.stringify([from, to])))
    .map(edge => ({ kind: "forbidden", blocks: [edge.from, edge.to], locations: witness(edge), parts: [] }));
}

function isolation(blocks: readonly SchemeBlock[], byFrom: ReadonlyMap<string, Direction[]>, byTo: ReadonlyMap<string, Direction[]>): SchemeFinding[] {
  return blocks.filter(({ key }) => !byFrom.has(key) && !byTo.has(key))
    .map(({ key, parts }) => ({ kind: "isolated", blocks: [key], locations: [], parts }));
}

function hubs(blocks: readonly SchemeBlock[], byTo: ReadonlyMap<string, Direction[]>): SchemeFinding[] {
  return blocks.flatMap(({ key }) => {
    const incoming = byTo.get(key) ?? [];
    return new Set(incoming.map(edge => edge.from)).size <= (blocks.length - 1) / 2 ? []
      : [{ kind: "hub", blocks: [key], locations: incoming.flatMap(witness), parts: [] }];
  });
}

export function schemeFindings(scheme: Scheme, links: readonly BlockLink[] | undefined): readonly SchemeFinding[] {
  if (links === undefined) return [];
  const blocks = [...scheme.blocks].sort((a, b) => compare(a.key, b.key));
  const edges = directions(links);
  const proven = edges.filter(edge => witness(edge).length > 0);
  return [
    ...cycles(blocks, grouped(proven, "from")), ...forbidden(scheme, proven),
    ...isolation(blocks, grouped(edges, "from"), grouped(edges, "to")), ...hubs(blocks, grouped(proven, "to")),
  ];
}
