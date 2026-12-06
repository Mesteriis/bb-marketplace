// Reading what an agent sends to a strict tool of Ledger (the radar's, the contract review's). The tools are registered
// with a plain object-rooted JSON Schema, so the arguments arrive here unchecked: the usual distortions are brought to type
// (`final` as "true"/"false", an array sent as a JSON string), the rest is checked by the strict schema, and every error
// names the field path and what was expected, in words an agent can act on.
import { z } from "zod";

export type Read<T> = { ok: true; value: T } | { ok: false; error: string };

type Path = readonly PropertyKey[];
const maxErrors = 12;
/** The whole error an agent reads: never an echo of a giant input. */
export const maxErrorLength = 900;
const maxKeyNames = 5;
const maxKeyLength = 40;

const pathText = (path: Path) => path.length
  ? path.map((key, index) => typeof key === "number" ? `[${key}]` : `${index ? "." : ""}${String(key)}`).join("")
  : "(аргументы)";

/** The schema at a path of the arguments, to say what is expected there. */
function schemaAt(schema: z.ZodType, path: Path): z.ZodType | null {
  let current: z.ZodType | null = schema;
  for (const key of path) {
    current = current && unwrap(current);
    if (current instanceof z.ZodObject && typeof key === "string") current = (current.shape as Record<string, z.ZodType>)[key] ?? null;
    else if (current instanceof z.ZodArray && typeof key === "number") current = current.element as z.ZodType;
    else return null;
  }
  return current;
}
function unwrap(schema: z.ZodType): z.ZodType {
  return schema instanceof z.ZodOptional || schema instanceof z.ZodNullable ? unwrap(schema.unwrap() as z.ZodType) : schema;
}
function expected(schema: z.ZodType | null): string {
  if (!schema) return "значение по схеме";
  if (schema instanceof z.ZodOptional) return expected(schema.unwrap() as z.ZodType);
  if (schema instanceof z.ZodNullable) return `${expected(schema.unwrap() as z.ZodType)} или null`;
  if (schema instanceof z.ZodEnum) return schema.options.join(" | ");
  if (schema instanceof z.ZodLiteral) return [...schema.values].map(String).join(" | ");
  if (schema instanceof z.ZodBoolean) return "true или false";
  if (schema instanceof z.ZodArray) return "массив";
  if (schema instanceof z.ZodObject) return "объект";
  if (schema instanceof z.ZodNumber) return "число";
  if (schema instanceof z.ZodUUID) return "строка uuid из задания";
  if (schema instanceof z.ZodStringFormat) return "строка";
  if (schema instanceof z.ZodString) return "строка";
  return "значение по схеме";
}
/** Whether the agent sent the field at all (a missing field reads as «обязательное поле»). */
function present(input: unknown, path: Path) {
  let current = input;
  for (const [index, key] of path.entries()) {
    if (current === null || typeof current !== "object") return false;
    if (index === path.length - 1) return Object.hasOwn(current, key);
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return true;
}

const formats: Record<string, string> = {
  url: "нужна https-ссылка разрешённого домена",
  uuid: "нужен requestId из задания (uuid)",
  date: "дата в формате ГГГГ-ММ-ДД",
  datetime: "дата и время ISO 8601",
};

function issueText(schema: z.ZodType, input: unknown, issue: z.core.$ZodIssue): string {
  const at = schemaAt(schema, issue.path);
  const unit = (origin: string, count: number | bigint) => origin === "array" ? `${count} элементов` : origin === "string" ? `${count} знаков` : String(count);
  switch (issue.code) {
    case "invalid_type":
    case "invalid_value":
      if (!present(input, issue.path)) return `обязательное поле — ${expected(at)}`;
      if (issue.code === "invalid_value") return `допустимо: ${issue.values.map(String).join(" | ")}`;
      return at && unwrap(at) instanceof z.ZodUUID ? "ожидалась строка uuid из задания" : `ожидалось: ${expected(at)}`;
    case "invalid_format":
      return formats[issue.format] ?? (issue.path.at(-1) === "minor" ? "целое число евроцентов строкой, например \"6000\"" : `неверный формат (${issue.format})`);
    case "too_small":
      return issue.origin === "string" && Number(issue.minimum) === 1 ? "нужна непустая строка" : `не меньше ${unit(issue.origin, issue.minimum)}`;
    case "too_big":
      return `не больше ${unit(issue.origin, issue.maximum)}`;
    case "unrecognized_keys":
      return `лишние поля: ${keyNames(issue.keys)}`;
    default:
      return issue.message;
  }
}

const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}…` : text;
function keyNames(keys: readonly string[]) {
  const shown = keys.slice(0, maxKeyNames).map(key => clip(key, maxKeyLength)).join(", ");
  return `${shown}${keys.length > maxKeyNames ? ` и ещё ${keys.length - maxKeyNames}` : ""}`;
}

export function errorsText(errors: readonly string[]) {
  const shown = errors.slice(0, maxErrors).join("; ");
  const text = `${shown}${errors.length > maxErrors ? `; и ещё ${errors.length - maxErrors}` : ""}`;
  return `${clip(text, maxErrorLength - 2)}.`;
}

const asBoolean = (value: unknown) => value === "true" ? true : value === "false" ? false : value;

/** Brings the usual distortions to type; a JSON string that does not read as an array (or, for `objects`, as an object)
 * is an error of its own. */
function normalize(input: unknown, lists: readonly string[], objects: readonly string[]) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return { value: input, errors: [] as string[], broken: [] as string[] };
  const value: Record<string, unknown> = { ...input };
  const errors: string[] = [];
  const broken: string[] = [];
  if ("final" in value) value.final = asBoolean(value.final);
  for (const [field, array] of [...lists.map(name => [name, true] as const), ...objects.map(name => [name, false] as const)]) {
    if (typeof value[field] !== "string") continue;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(value[field] as string);
    } catch {
      parsed = null;
    }
    if (array ? Array.isArray(parsed) : parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) value[field] = parsed;
    else {
      errors.push(array ? `${field}: строка не разбирается как JSON-массив — передайте массив объектов, а не строку`
        : `${field}: строка не разбирается как JSON-объект — передайте объект, а не строку`);
      broken.push(field);
      delete value[field];
    }
  }
  return { value, errors, broken };
}

/** `list` — the array fields an agent may send as a JSON string; `objects` — the object fields likewise. */
export function readBase<T extends z.ZodType>(schema: T, input: unknown, list: string | readonly string[],
  objects: readonly string[] = []): Read<z.output<T>> {
  const { value, errors, broken } = normalize(input, typeof list === "string" ? [list] : list, objects);
  const parsed = schema.safeParse(value);
  const issues = parsed.success ? [] : parsed.error.issues.filter(issue => !broken.includes(String(issue.path[0])))
    .map(issue => `${pathText(issue.path)}: ${issueText(schema, value, issue)}`);
  const all = [...errors, ...issues];
  if (all.length || !parsed.success) return { ok: false, error: errorsText(all) };
  return { ok: true, value: parsed.data };
}
