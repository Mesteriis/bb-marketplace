import { z } from "zod";

export { CHECK_OUTPUT_APPENDIX } from "./check-outcome.ts";

const counter = z.number().int().nonnegative();
export const CheckDigestSchema = z.strictObject({
  tool: z.string().max(1000).nullable(),
  unit: z.enum(["tests", "packages", "checks", "problems"]).nullable(),
  passed: counter.nullable(),
  failed: counter.nullable(),
  skipped: counter.nullable(),
  warnings: counter.nullable(),
  failures: z.array(z.strictObject({ name: z.string().max(4000), text: z.string().max(4000) })).max(10),
  more: z.array(z.string().max(4000)).max(200),
  hidden: counter,
  lines: counter,
});

export type CheckDigest = z.output<typeof CheckDigestSchema>;
export type CheckEnd = { readonly exitCode: number | null; readonly timedOut: boolean; readonly durationMs: number };
export type CheckDigestRenderer = (command: string, ended: CheckEnd, digest: CheckDigest, tail: string, logPath?: string) => string;

export function parseCheckDigest(json: string | null): CheckDigest | undefined {
  if (json === null) return undefined;
  try {
    return CheckDigestSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}
