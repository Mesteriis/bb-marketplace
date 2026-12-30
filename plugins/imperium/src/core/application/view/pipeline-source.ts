// К8 (T1575): одна форма источника у идеи на доске и у заявки в списках. Пометки `idea:<runId>` читаются пачкой.
import type { ReviewOrigin } from "../../storage/review-ideas.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export interface SourceThread {
  readonly nodeId: string;
  readonly threadId: string;
}

export type RunSource =
  | { readonly source: "owner"; readonly thread: null }
  | { readonly source: "cli"; readonly thread: null }
  | { readonly source: "chat"; readonly thread: SourceThread }
  | { readonly source: "review"; readonly thread: null; readonly review: ReviewOrigin | null; readonly reference: string };

/** По названным заявкам: кто записал и, если агент, из какого треда. */
export function runSources(reader: SqlReader, runIds: readonly string[]): (runId: string) => RunSource {
  const rows = reader.all<{ key: string; value: string; created_by: string }>(
    "SELECT key, value, created_by FROM meta WHERE key IN (SELECT value FROM json_each(?))", [JSON.stringify(runIds.flatMap(id => [`idea:${id}`, `review-idea:${id}`, `review-origin:${id}`]))]);
  const sources = new Map(rows.map(row => [row.key, row]));
  return (runId) => {
    const review = sources.get(`review-idea:${runId}`);
    if (review !== undefined) {
      const origin = sources.get(`review-origin:${runId}`);
      return { source: "review", thread: null, review: origin === undefined ? null : JSON.parse(origin.value) as ReviewOrigin,
        reference: (JSON.parse(review.value) as { reference?: string }).reference ?? "" };
    }
    const row = sources.get(`idea:${runId}`);
    if (row === undefined) return { source: "owner", thread: null };
    if (row.created_by === "cli-unverified") return { source: "cli", thread: null };
    const { thread } = JSON.parse(row.value) as { thread?: SourceThread };
    return thread === undefined ? { source: "owner", thread: null } : { source: "chat", thread };
  };
}
