// «Диагностика»: the times of Ledger's calls since the plugin started, by name.
import { z } from "zod";

const callTiming = z.strictObject({
  name: z.string(), count: z.int().nonnegative(), totalMs: z.int().nonnegative(), maxMs: z.int().nonnegative(), lastMs: z.int().nonnegative(),
  lastAt: z.iso.datetime(), failed: z.int().nonnegative(),
});

export const diagnosticsRpcSchemas = {
  "diagnostics.timings": { input: z.strictObject({}), output: z.strictObject({ rows: callTiming.array() }) },
};
export type DiagnosticsTimings = z.output<typeof diagnosticsRpcSchemas["diagnostics.timings"]["output"]>;
