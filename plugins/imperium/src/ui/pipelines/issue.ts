import { issues, editor } from "../i18n/ru/pipeline.ts";
export type Issue = { key: string; field: string; text: string };
export function issuesOf(value: unknown): Issue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((i) =>
    typeof i?.stage_key === "string" && typeof i?.field === "string"
      ? [{ key: i.stage_key, field: i.field, text: issues[i.code] ?? editor.bad }]
      : [],
  );
}
