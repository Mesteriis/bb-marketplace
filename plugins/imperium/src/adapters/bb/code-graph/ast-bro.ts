import { z } from "zod";
import type { BuildAnswer, FileEdge } from "../../../core/ports/code-graph.ts";
import { graphPath } from "./snapshot.ts";
import type { SandboxResult } from "./sandbox.ts";

export type BuildStats = Pick<Extract<BuildAnswer, { ok: true }>, "files" | "counts" | "bytes">;
export class BuilderError extends Error {
  constructor(readonly code: Extract<BuildAnswer, { ok: false }>["code"], detail: string) { super(detail); }
}
export const badOutput = () => new BuilderError("bad_output", "Построитель вернул неизвестный формат графа");
export function requireSuccess(output: SandboxResult): void {
  if (output.timedOut) throw new BuilderError("timed_out", "Истёк срок построения графа");
  if (output.oversized) throw badOutput();
  if (output.code !== 0 || output.cancelled) throw new BuilderError("failed", "Построитель завершился с ошибкой");
}

const Count = z.number().int().nonnegative().safe();
const Edge = z.object({ from: z.string(), to: z.string(), line: z.number().int().positive().nullable() });
const Ast = z.object({
  schema: z.literal("ast-bro.graph.v1"), file_count: Count, edge_count: Count, edges: z.array(Edge),
});

export function astOutput(text: string): BuildStats & { files: readonly FileEdge[] } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw badOutput(); }
  const parsed = Ast.safeParse(raw);
  if (!parsed.success || parsed.data.edge_count !== parsed.data.edges.length) throw badOutput();
  const files = parsed.data.edges.map(({ from, to, line }) => ({
    from: from.replace(/^\.\//, ""), to: to.replace(/^\.\//, ""), line,
  }));
  if (files.some(({ from, to }) => !graphPath(from) || !graphPath(to))) throw badOutput();
  return { files, counts: { files: parsed.data.file_count, symbols: 0, edges: files.length }, bytes: Buffer.byteLength(text) };
}
