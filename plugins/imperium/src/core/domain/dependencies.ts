import { z } from "zod";

export interface DependencyEdge {
  readonly task: string;
  readonly dependsOn: string;
  readonly kind?: string;
}

type GraphPayload = { nodes: string[]; existing: (number | string)[]; batch?: (number | string)[] };

export interface RustCorePort {
  call(op: string, payload: GraphPayload): unknown;
}

type GraphResult<T> = { ok: true; value: T } | {
  ok: false;
  error: { code: string; path?: string[]; index?: number };
};

function indexed(existing: readonly DependencyEdge[], batch?: readonly DependencyEdge[]): GraphPayload {
  const ids = new Map<string, number>();
  const index = (id: string) => {
    if (!ids.has(id)) ids.set(id, ids.size);
    return ids.get(id)!;
  };
  const encode = (edges: readonly DependencyEdge[]) => edges.flatMap(({ task, dependsOn, kind = "blocks" }) =>
    [index(task), index(dependsOn), kind === "blocks" ? 0 : kind === "discovered_from" ? 1 : kind]);
  const payload: GraphPayload = { existing: encode(existing), nodes: [] };
  if (batch) payload.batch = encode(batch);
  payload.nodes = [...ids.keys()];
  return payload;
}

const refusal = z.object({
  code: z.enum(["invalid_id", "unsupported_value", "dependency_cycle", "limit_exceeded"]),
  params: z.object({ path: z.array(z.string()).optional(), index: z.int().nonnegative().optional() }),
});

const tokenLimit = z.object({ code: z.literal("invalid_request"), params: z.object({ what: z.literal("elements") }) });

function invoke<T>(core: RustCorePort, op: string, payload: GraphPayload, schema: z.ZodType<T>): GraphResult<T> {
  try {
    return { ok: true, value: schema.parse(core.call(op, payload)) };
  } catch (error) {
    if (tokenLimit.safeParse(error).success) return { ok: false, error: { code: "invalid_request" } };
    const parsed = refusal.safeParse(error);
    if (parsed.success) return { ok: false, error: { code: parsed.data.code, ...parsed.data.params } };
    return { ok: false, error: { code: "core_unavailable" } };
  }
}

export function validateDependencyEdge(core: RustCorePort, existing: readonly DependencyEdge[], edge: DependencyEdge) {
  return invoke(core, "validate_dependency_edge", indexed(existing, [edge]), z.object({ already_exists: z.boolean() }));
}

export function findCycle(core: RustCorePort, existing: readonly DependencyEdge[]) {
  return invoke(core, "find_cycle", indexed(existing), z.object({ path: z.array(z.string()) }));
}

const decision = z.tuple([z.int().nonnegative(), z.boolean(), z.int().nonnegative()]);

function additions(rows: unknown[], batch: readonly DependencyEdge[]) {
  const pending: DependencyEdge[] = [];
  const seen = new Set<number>();
  let count = 0;
  for (let offset = 0; offset < rows.length; offset += 3) {
    const [position, exists, repeats] = decision.parse(rows.slice(offset, offset + 3));
    if (seen.has(position) || position >= batch.length) throw new Error("Некорректная позиция ребра");
    seen.add(position);
    count += 1 + repeats;
    if (!exists) pending.push(batch[position]);
  }
  if (count !== batch.length) throw new Error("Неполный ответ ядра");
  return { pending, already_exists: seen.size - pending.length };
}

export function validateDependencyEdges(core: RustCorePort, existing: readonly DependencyEdge[], batch: readonly DependencyEdge[]) {
  return invoke(core, "validate_dependency_edges", indexed(existing, batch),
    z.object({ edges: z.array(z.unknown()) }).transform(({ edges }) => additions(edges, batch)));
}
