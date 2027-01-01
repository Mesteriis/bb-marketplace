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
  testFailures: z.array(z.string().min(1).max(299)).min(1).max(210).optional(),
  comparisonVersion: z.literal(2).optional(),
  comparisonRepeated: z.literal(true).optional(),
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


/** Только имена, для которых разборщик подтвердил полный вывод и тестовую природу ошибки. */
export function namedTestFailures(digest: CheckDigest | undefined, ended: Pick<CheckEnd, "exitCode" | "timedOut">): readonly string[] {
  return ended.exitCode === null || ended.exitCode === 0 || ended.timedOut || digest?.comparisonVersion !== 2 ? [] : digest.testFailures ?? [];
}

const TestNames = z.array(z.string().min(1).max(299)).max(210);
export const PreviousFailures = z.strictObject({
  confirmed: z.literal(true),
  criterionId: z.string().min(1),
  command: z.string().min(1),
  base: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
  tool: z.string().min(1),
  old: TestNames.min(1),
  fresh: TestNames,
});
export type PreviousFailures = z.output<typeof PreviousFailures>;

export const CommandCheckReport = z.strictObject({
  comparisonVersion: z.literal(2),
  previousFailures: z.array(PreviousFailures).min(1),
  preexisting: z.boolean(),
});

export function commandCheckReport(json: string | null): z.output<typeof CommandCheckReport> | undefined {
  if (json === null) return undefined;
  try {
    return CommandCheckReport.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}
