import { z } from "zod";
import { requirementProof } from "../domain/requirement-observation.ts";
import { requirementVerdictKey } from "./pipeline-requirements.ts";
import type { SqlReader } from "./sql-port.ts";

const record = z.strictObject({
  verifyTaskId: z.string(), attemptId: z.string(), subjectTaskId: z.string(), runId: z.string(), round: z.int().positive(),
  head: z.string(), plan: z.strictObject({ taskId: z.string(), round: z.int().positive(), head: z.string() }),
  proofs: z.array(requirementProof), commands: z.array(z.strictObject({ number: z.int().positive(), hash: z.string() })),
});
export type Recorded = z.output<typeof record>;

/** Записанное содержимое для сверки повторного вердикта. */
export function readRequirementVerdict(reader: SqlReader, verifyTaskId: string): Recorded | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [requirementVerdictKey(verifyTaskId)]);
  if (row === undefined) return undefined;
  try {
    return record.safeParse(JSON.parse(row.value)).data;
  } catch {
    return undefined;
  }
}
