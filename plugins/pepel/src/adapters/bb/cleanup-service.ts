/**
 * Cleanup in two steps: show a plan, then remove what the user ticked.
 *
 * A plan is the rows as they were shown. Applying it reads the sources
 * again and removes a ticked row only if it is still the one shown
 * (src/core/cleanup-plan.ts). A plan lives two minutes and applies once.
 */
import { type CleanupRow, type KindReport, selectApplicable } from "../../core/cleanup-plan";
import type { CleanupSource } from "./cleanup/source";

const PLAN_TTL_MS = 2 * 60_000;
const MAX_PLANS = 8;
/** A look at a kind is trusted this long while a plan is being applied. */
const FRESH_MS = 10_000;

export interface CleanupPlan {
  /** Opaque and short-lived; the only thing `apply` accepts. */
  planId: string;
  expiresAt: number;
  reports: KindReport[];
}

export interface CleanupOutcome {
  /** The plan was unknown, already applied or older than two minutes: nothing was read or removed. */
  expired: boolean;
  results: { id: string; ok: boolean; detail: string | null }[];
  /** Ticked rows that changed or vanished since the plan was shown; left alone. */
  stale: string[];
}

export interface CleanupServiceDeps {
  sources: readonly CleanupSource[];
  now(): number;
  newId(): string;
  info(message: string): void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

export function createCleanupService(deps: CleanupServiceDeps) {
  const plans = new Map<string, { rows: CleanupRow[]; expiresAt: number }>();

  async function collect(source: CleanupSource): Promise<KindReport> {
    try {
      return await source.collect();
    } catch (error) {
      return { kind: source.kind, unavailable: `Could not be read: ${message(error)}`, rows: [] };
    }
  }

  return {
    async plan(): Promise<CleanupPlan> {
      const reports = await Promise.all(deps.sources.map(collect));
      const planId = deps.newId();
      const expiresAt = deps.now() + PLAN_TTL_MS;
      plans.set(planId, { rows: reports.flatMap((report) => report.rows), expiresAt });
      // Insertion order is age: drop the oldest beyond the cap.
      for (const id of [...plans.keys()].slice(0, Math.max(0, plans.size - MAX_PLANS))) plans.delete(id);
      return { planId, expiresAt, reports };
    },

    async apply(planId: string, rowIds: readonly string[]): Promise<CleanupOutcome> {
      const plan = plans.get(planId);
      plans.delete(planId);
      if (plan === undefined || plan.expiresAt <= deps.now()) return { expired: true, results: [], stale: [] };

      const shown = new Map(plan.rows.map((row) => [row.id, row] as const));
      const read = new Map<string, { rows: CleanupRow[]; at: number }>();
      /** The kind as it is now, read again when the last look is older than FRESH_MS. */
      async function fresh(source: CleanupSource): Promise<CleanupRow[]> {
        const last = read.get(source.kind);
        if (source.fresh !== true && last !== undefined && deps.now() - last.at <= FRESH_MS) return last.rows;
        const rows = (await collect(source)).rows;
        read.set(source.kind, { rows, at: deps.now() });
        return rows;
      }

      const results: CleanupOutcome["results"] = [];
      const stale: string[] = [];
      // One at a time: a release may wait on the user for minutes and a prune
      // can run long, so each row is checked against a recent look, not one
      // taken before the whole run.
      for (const id of new Set(rowIds)) {
        const was = shown.get(id);
        if (was === undefined) continue;
        const source = deps.sources.find((entry) => entry.kind === was.kind);
        if (source === undefined) continue;
        const [row] = selectApplicable([was], [id], await fresh(source)).apply;
        if (row === undefined) {
          stale.push(id);
          continue;
        }
        try {
          results.push({ id, ...(await source.apply(row)) });
        } catch (error) {
          results.push({ id, ok: false, detail: message(error) });
        }
      }
      const removed = results.filter((result) => result.ok).length;
      deps.info(`cleanup applied: ${removed} removed, ${results.length - removed} failed, ${stale.length} stale`);
      return { expired: false, results, stale };
    },
  };
}

export type CleanupService = ReturnType<typeof createCleanupService>;
