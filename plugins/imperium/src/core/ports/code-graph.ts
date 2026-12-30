import type { FileEdge } from "../domain/code-graph.ts";
import type { AbortSignalLike as AbortSignal } from "./errors.ts";

export interface ProjectSource {
  readonly type: "local_path";
  readonly hostId: string;
  readonly path: string;
  readonly isDefault?: boolean;
}

export interface CodeGraphBuilder {
  readonly id: string;
  readonly version: string;
  readonly gives: ReadonlySet<"files" | "symbols">;
  build(input: { projectId: string; source: ProjectSource; commit: string }, signal: AbortSignal): Promise<BuildAnswer>;
  forget(projectId: string): Promise<void>;
}

export type { FileEdge } from "../domain/code-graph.ts";

export type BuildAnswer =
  | { ok: true; commit: string; files?: readonly FileEdge[]; counts: { files: number; symbols: number; edges: number }; bytes: number; ms: number }
  | { ok: false; code: "not_installed" | "unsupported" | "timed_out" | "failed" | "bad_output" | "source_changed"; detail: string };
