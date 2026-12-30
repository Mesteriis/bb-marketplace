// Начальные данные организации v1 (P6A-02): чистый загрузчик разобранных `departments.json`, `assassinorum.json` и словаря
// «ссылка → разобранный файл текста» (`{ text }`). Файлы не читает. Порядок проверок — таблица исходов карточки; первый дефект отклоняет весь набор,
// неразобранное — отказ. Прав здесь нет: их единственный источник — `DEPARTMENT_TEMPLATES` (application/permissions).
import { z } from "zod";
import { DEPARTMENT_IDS } from "../profile.ts";

export const TEMPLATE_ERROR_CODES = [
  "invalid_structure",
  "forbidden_field",
  "department_set_mismatch",
  "language_not_ru",
  "template_missing",
  "assassinorum_mismatch",
] as const;
export type TemplateErrorCode = (typeof TEMPLATE_ERROR_CODES)[number];

/**
 * Данные Ассасинорум: перечень полей на каждом уровне и обязательная процедура отладки. Процедура — запрос на навык
 * (`name` и `source.kind` из `SkillBinding`, schema.md §3), а не идентификатор привязки: привязку создают позже.
 */
const ASSASSINORUM = {
  fields: ["slug", "department", "kind", "skills", "mcp"],
  skillsFields: ["mandatory"],
  mcpFields: ["grants"],
  requestFields: ["name", "source"],
  sourceFields: ["kind"],
  debug: { name: "debugging", sourceKind: "imperium_bundled" },
};

const ROW_FIELDS = ["id", "name", "members", "language", "templates"];
const REF_KEYS = ["assignment", "result", "handoff", "report", "review"] as const;

const TEXT_FIELDS = ["text"];

/** Файл текста: объект, `text` — строка. Нет `text` — не дефект структуры, а `template_missing`. */
const TextFileSchema = z.object({ text: z.string().optional() });

const nonBlank = z.string().refine((s) => s.trim() !== "");
const link = z.string().optional();
const RowSchema = z.object({
  id: z.string(),
  name: nonBlank,
  members: z.array(nonBlank).min(1).refine((m) => new Set(m).size === m.length),
  language: z.string(),
  // Отсутствующая ссылка — не дефект структуры, а `template_missing`.
  templates: z.object({ assignment: link, result: link, handoff: link, report: link, review: link }),
});
type Row = z.infer<typeof RowSchema>;

// Отсутствующее поле — не дефект структуры, а `assassinorum_mismatch`.
const SkillRequestSchema = z.object({ name: z.string().optional(), source: z.object({ kind: z.string().optional() }).optional() });
const AssassinorumSchema = z.object({
  slug: z.string().optional(),
  department: z.string().optional(),
  kind: z.string().optional(),
  skills: z.object({ mandatory: z.array(SkillRequestSchema).optional() }).optional(),
  mcp: z.object({ grants: z.array(z.unknown()).optional() }).optional(),
});
type Assassinorum = z.infer<typeof AssassinorumSchema>;

export interface TemplatesInput<M> {
  readonly departments: unknown;
  readonly assassinorum: unknown;
  readonly texts: unknown;
  /** Политика модели вызывающего: передаётся в профили без изменений, ведомство на неё не влияет. */
  readonly model: M;
}

export interface InitialProfile<M> {
  readonly id: string;
  readonly department: string;
  readonly name: string;
  readonly language: string;
  readonly templates: Row["templates"];
  readonly model: M;
}

export type TemplatesResult<M> =
  | {
      readonly ok: true;
      readonly value: {
        readonly departments: readonly Row[];
        readonly assassinorum: Assassinorum;
        readonly texts: Readonly<Record<string, string>>;
        readonly profiles: readonly InitialProfile<M>[];
      };
    }
  | { readonly ok: false; readonly code: TemplateErrorCode };

/** Есть ли у объекта поле вне перечня. Вызывается после проверки структуры: `undefined` — поля нет вовсе. */
const hasExtra = (value: unknown, allowed: readonly string[]): boolean =>
  value !== undefined && Object.keys(value as object).some((key) => !allowed.includes(key));

function forbiddenInRows(rows: readonly Record<string, unknown>[]): boolean {
  return rows.some((row) => hasExtra(row, ROW_FIELDS) || hasExtra(row.templates, REF_KEYS));
}

/** Проверяются исходные данные: схема лишние ключи отбрасывает, а они должны отклонять набор. */
function forbiddenInAssassinorum(data: Record<string, unknown>): boolean {
  const skills = data.skills as { mandatory?: Record<string, unknown>[] } | undefined;
  const requests = skills?.mandatory ?? [];
  return (
    hasExtra(data, ASSASSINORUM.fields) ||
    hasExtra(skills, ASSASSINORUM.skillsFields) ||
    hasExtra(data.mcp, ASSASSINORUM.mcpFields) ||
    requests.some((r) => hasExtra(r, ASSASSINORUM.requestFields) || hasExtra(r.source, ASSASSINORUM.sourceFields))
  );
}

/** Ровно один обязательный запрос — процедура отладки из поставки Империума. */
function requiresOnlyDebugging(requests: readonly z.infer<typeof SkillRequestSchema>[] | undefined): boolean {
  const [request, ...rest] = requests ?? [];
  return rest.length === 0 && request?.name === ASSASSINORUM.debug.name && request.source?.kind === ASSASSINORUM.debug.sourceKind;
}

type TextFiles = ReadonlyMap<string, z.infer<typeof TextFileSchema>>;

/** Все собственные записи словаря, а не только по ссылкам: неразобранный файл отклоняет набор. */
function readTextFiles(texts: unknown): { readonly raw: unknown[]; readonly byRef: TextFiles } | undefined {
  const entries = typeof texts === "object" && texts !== null ? Object.entries(texts) : [];
  const parsed = entries.map(([ref, file]) => [ref, TextFileSchema.safeParse(file)] as const);
  if (!parsed.every(([, file]) => file.success)) return undefined;
  return { raw: entries.map(([, file]) => file), byRef: new Map(parsed.map(([ref, file]) => [ref, file.data as { text?: string }])) };
}

/** Тексты по всем ссылкам набора; `undefined` — какой-то ссылки или непустого текста нет. */
function textsByRef(rows: readonly Row[], files: TextFiles): Record<string, string> | undefined {
  const refs = rows.flatMap((row) => REF_KEYS.map((key) => row.templates[key] ?? ""));
  const found = refs.map((ref) => [ref, ref === "" ? "" : (files.get(ref)?.text ?? "")] as const);
  return found.every(([, text]) => text.trim() !== "") ? Object.fromEntries(found) : undefined;
}

function assassinorumAgrees(data: Assassinorum, member: string | undefined): boolean {
  return (
    data.slug === member &&
    data.department === "assassinorum" &&
    data.kind === "assassin_specialist" &&
    requiresOnlyDebugging(data.skills?.mandatory) &&
    data.mcp?.grants?.length === 0
  );
}

const fail = (code: TemplateErrorCode) => ({ ok: false, code }) as const;

/** Проверки содержимого после структуры и перечня полей: состав, язык, тексты, согласованность Ассасинорум. */
function checkContent(rows: readonly Row[], data: Assassinorum, files: TextFiles): TemplateErrorCode | Record<string, string> {
  if (rows.length !== DEPARTMENT_IDS.length || !DEPARTMENT_IDS.every((id, i) => rows[i]?.id === id)) return "department_set_mismatch";
  if (rows.some((row) => row.language !== "ru-RU")) return "language_not_ru";
  const byRef = textsByRef(rows, files);
  if (byRef === undefined) return "template_missing";
  const member = rows.find((row) => row.id === "assassinorum")?.members[0];
  return assassinorumAgrees(data, member) ? byRef : "assassinorum_mismatch";
}

export function loadOrganizationTemplates<M>({ departments, assassinorum, texts, model }: TemplatesInput<M>): TemplatesResult<M> {
  const rows = z.array(RowSchema).min(1).safeParse(departments);
  const data = AssassinorumSchema.safeParse(assassinorum);
  const files = readTextFiles(texts);
  if (!rows.success || !data.success || files === undefined) return fail("invalid_structure");
  const extra =
    forbiddenInRows(departments as Record<string, unknown>[]) ||
    files.raw.some((file) => hasExtra(file, TEXT_FIELDS)) ||
    forbiddenInAssassinorum(assassinorum as Record<string, unknown>);
  if (extra) return fail("forbidden_field");
  const byRef = checkContent(rows.data, data.data, files.byRef);
  if (typeof byRef === "string") return fail(byRef);
  const profiles = rows.data.map((row) => ({
    id: row.members[0] as string,
    department: row.id,
    name: row.name,
    language: row.language,
    templates: row.templates,
    model,
  }));
  return { ok: true, value: { departments: rows.data, assassinorum: data.data, texts: byRef, profiles } };
}
