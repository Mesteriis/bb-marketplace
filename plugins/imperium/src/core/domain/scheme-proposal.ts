import { z } from "zod";
import { schemeDiff, schemeShape, type Scheme, type SchemeChange, type SchemeDiff } from "./project-scheme.ts";

const reason = z.string().trim().min(1).max(2000);
const key = z.string().min(1).max(120);
const block = schemeShape.shape.blocks.element.extend({
  key, title: z.string().trim().min(1).max(200), purpose: z.string().max(2000), parts: z.array(key).max(200),
});
const rule = schemeShape.shape.rules.element.extend({ from: key, to: key, why: reason });
export const SchemeChanges = z.array(z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("put_block"), block, why: reason }),
  z.strictObject({ op: z.literal("drop_block"), key, why: reason }),
  z.strictObject({ op: z.literal("put_rule"), rule }),
  z.strictObject({ op: z.literal("drop_rule"), from: key, to: key, why: reason }),
])).max(200);

export function parseSchemeChanges(text: string): { ok: true; changes: readonly SchemeChange[] } | { ok: false; problems: readonly string[] } {
  if (text.length > 64_000) return { ok: false, problems: ["Файл изменений схемы слишком велик."] };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { ok: false, problems: ["Файл изменений схемы не является JSON."] }; }
  const parsed = SchemeChanges.safeParse(value);
  return parsed.success ? { ok: true, changes: parsed.data } : { ok: false, problems: parsed.error.issues.map(issue =>
    `changes${issue.path.length ? "." + issue.path.join(".") : ""}: неверный формат изменения`) };
}

export interface SchemeConflict { readonly place: string; readonly title: string }

const keyOf = (change: SchemeChange): string => {
  switch (change.op) {
    case "put_block": return "block:" + change.block.key;
    case "drop_block": return "block:" + change.key;
    case "put_rule": return "rule:" + JSON.stringify([change.rule.from, change.rule.to]);
    case "drop_rule": return "rule:" + JSON.stringify([change.from, change.to]);
  }
};

export const changeReasons = (changes: readonly SchemeChange[]): Record<string, string> => Object.fromEntries(
  changes.map(change => [keyOf(change), change.op === "put_rule" ? change.rule.why : change.why]),
);

const titleOf = (change: SchemeChange): string => {
  switch (change.op) {
    case "put_block": return change.block.title;
    case "drop_block": return change.key;
    case "put_rule": return change.rule.from + " → " + change.rule.to;
    case "drop_rule": return change.from + " → " + change.to;
  }
};

export function changesOf(diff: SchemeDiff, reasons: Readonly<Record<string, string>> = {}): SchemeChange[] {
  const why = "Предложение архитектора";
  const edits: SchemeChange[] = [
    ...diff.blocks.removed.map(({ key }) => ({ op: "drop_block" as const, key, why })),
    ...[...diff.blocks.added, ...diff.blocks.changed.map(item => item.after)].map(block => ({ op: "put_block" as const, block, why })),
    ...diff.rules.removed.map(({ from, to }) => ({ op: "drop_rule" as const, from, to, why })),
    ...[...diff.rules.added, ...diff.rules.changed.map(item => item.after)].map(rule => ({ op: "put_rule" as const, rule })),
  ];
  return edits.map(change => change.op === "put_rule" ? change : { ...change, why: reasons[keyOf(change)] ?? change.why });
}

export const changeKeys = (diff: SchemeDiff): readonly string[] => changesOf(diff).map(keyOf);

export function schemeConflicts(base: Scheme, current: Scheme, changes: readonly SchemeChange[]): readonly SchemeConflict[] {
  const changed = new Set(changeKeys(schemeDiff(base, current)));
  return changes.flatMap(change => changed.has(keyOf(change)) ? [{ place: keyOf(change), title: titleOf(change) }] : []);
}
