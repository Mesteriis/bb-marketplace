import { performancePlanSchema, type PerformancePlan } from "../domain/quality-performance.ts";
import type { SqlReader } from "./sql-port.ts";

export const performancePlanKey = (runId: string): string => `pipeline:performance-plan:${runId}`;

export function readPerformancePlan(reader: SqlReader, runId: string, asOf: number): PerformancePlan | undefined {
  const stored = reader.get<{ value: string }>(
    "SELECT value FROM meta WHERE key = ? AND updated_at <= ? AND json_valid(value)", [performancePlanKey(runId), asOf],
  );
  return stored === undefined ? undefined : performancePlanSchema.safeParse(JSON.parse(stored.value)).data;
}
