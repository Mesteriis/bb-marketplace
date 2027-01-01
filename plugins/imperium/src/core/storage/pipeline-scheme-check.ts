import { z } from "zod";
import { readJson } from "./pipeline-requirement-plan.ts";
import type { SqlReader } from "./sql-port.ts";

const Violation = z.object({ file: z.string(), line: z.int().nullable(), from: z.string(), to: z.string(), reason: z.enum(["unknown", "forbidden"]) });
const unchecked = z.object({ count: z.int().positive(), paths: z.array(z.string()).max(5) }).optional();
const Outcome = z.discriminatedUnion("kind", [z.object({ kind: z.literal("skipped") }), z.object({ kind: z.literal("passed"), unchecked }),
  z.object({ kind: z.literal("unavailable"), reason: z.string() }), z.object({ kind: z.literal("failed"), findings: z.array(Violation), unchecked })]);
export type SchemeOutcome = z.output<typeof Outcome>;
export const uncheckedSchemeFiles = (outcome: SchemeOutcome | undefined) => outcome && "unchecked" in outcome ? outcome.unchecked : undefined;
export const SchemeCheckRecord = z.object({ basis: z.string(), round: z.int(), head: z.string().nullable(), outcome: Outcome });

export const schemeCheckKey = (kind: "card" | "run", id: string) => kind === "card" ? `pipeline:scheme-check:${id}` : `pipeline:scheme-whole:${id}`;

function saved(reader: SqlReader, key: string) {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key]);
  return SchemeCheckRecord.safeParse(readJson(row?.value)).data;
}

export const cardScheme = (reader: SqlReader, card: { task_id: string; round: number; head_commit?: string | null }) => {
  const row = saved(reader, schemeCheckKey("card", card.task_id));
  return row?.round === card.round && (card.head_commit === undefined || row.head === card.head_commit) ? row : undefined;
};
export const wholeScheme = (reader: SqlReader, run: string) => saved(reader, schemeCheckKey("run", run));
