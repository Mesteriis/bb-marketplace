import { z } from "zod";
import { clipped as prose, reportIssue } from "./report-text.ts";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const FindingSchema = z.object({
  id, title: prose(200), problem: prose(1500), effect: prose(1000), path: z.string().min(1), line: z.int(),
  severity: z.enum(["critical", "high", "medium", "low"]),
  kind: z.enum(["bug", "security", "data", "unfinished", "debt"]),
  evidence: prose(1500), fix: prose(1500), blocksWish: z.int().nullish().transform(value => value ?? null),
});
const VerdictSchema = z.object({
  id, result: z.enum(["confirmed", "refuted", "unknown"]), reason: prose(1500),
});

export type Finding = z.infer<typeof FindingSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
export type ReportParse<T> = { readonly ok: true; readonly report: T; readonly masked?: number } | { readonly ok: false; readonly field: string; readonly hint?: string };

function parse<T extends { id: string }, K extends string>(value: unknown, key: K, schema: z.ZodType<T>): ReportParse<Record<K, T[]>> {
  const shape = z.object({ [key]: z.array(schema) });
  const result = shape.safeParse(value);
  if (!result.success) return { ok: false, ...reportIssue(result.error) };
  const report = result.data as Record<K, T[]>;
  const seen = new Set<string>();
  for (const [index, item] of report[key].entries()) {
    if (seen.has(item.id)) return { ok: false, field: `${key}.${index}.id`, hint: "такой id уже есть, id уникальны" };
    seen.add(item.id);
  }
  return { ok: true, report };
}

export const parseReview = (value: unknown): ReportParse<{ findings: Finding[] }> => parse(value, "findings", FindingSchema);
export const parseRecheck = (value: unknown): ReportParse<{ verdicts: Verdict[] }> => parse(value, "verdicts", VerdictSchema);

export function parseReviewMerge(value: unknown, ids: readonly string[]): ReportParse<{ groups: string[][] }> {
  if (typeof value !== "object" || value === null || !("groups" in value) || !Array.isArray(value.groups)) {
    return { ok: false, field: "groups", hint: "нужен массив групп" };
  }
  const available = new Set(ids);
  const groups = value.groups.flatMap(group => {
    if (!Array.isArray(group)) return [];
    const kept = group.filter((id): id is string => typeof id === "string" && available.delete(id));
    return kept.length >= 2 ? [kept] : [];
  });
  return { ok: true, report: { groups } };
}
