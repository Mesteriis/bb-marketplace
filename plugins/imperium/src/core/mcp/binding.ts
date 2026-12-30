// P6A-05, пункт (1): идентификатор инструмента для агента — `<binding_key>__<имя>` (ADR-0009). Разбор по позиции:
// первые 26 знаков — ключ привязки (ULID), знаки 27–28 — `__`, остаток — полное имя без изменений. Предел длины и набор
// знаков имени передаёт вызывающий (проверенная матрица транспорта выдачи); усечения нет.
import { isUlid } from "../domain/ids.ts";

export type ToolIdCode = "tool_id_invalid" | "tool_id_too_long" | "tool_id_limit_unknown";
export interface ToolIdError { readonly code: ToolIdCode; readonly message: string }
export type ToolIdResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ToolIdError };

/** `limit` — предел длины идентификатора (`null` — неизвестен); `nameAllowed` — набор знаков имени (`null` — без ограничения). */
export interface ToolIdLimits {
  readonly limit: number | null;
  readonly nameAllowed: ((name: string) => boolean) | null;
}

const KEY_LENGTH = 26;
const SEPARATOR = "__";

const okOf = <T>(value: T): ToolIdResult<T> => ({ ok: true, value });
const failOf = (code: ToolIdCode, message: string): ToolIdResult<never> => ({ ok: false, error: { code, message } });

/** Сборка идентификатора. Порядок: вход, знаки имени, предел (неизвестный — отдельный отказ), длина. */
export function buildToolId(bindingKey: string, toolName: string, limits: ToolIdLimits): ToolIdResult<string> {
  if (!isUlid(bindingKey) || toolName === "") return failOf("tool_id_invalid", "Ключ привязки или имя инструмента не подходят.");
  if (limits.nameAllowed !== null && !limits.nameAllowed(toolName)) {
    return failOf("tool_id_invalid", "Имя инструмента содержит знаки, которых транспорт не принимает.");
  }
  // Всё, что не конечное число, — неизвестный предел: NaN и undefined не значат «без предела».
  if (limits.limit === null || !Number.isFinite(limits.limit)) return failOf("tool_id_limit_unknown", "Предел длины идентификатора неизвестен транспорту.");
  const id = bindingKey + SEPARATOR + toolName;
  if (id.length > limits.limit) return failOf("tool_id_too_long", "Идентификатор длиннее предела транспорта; усечение не применяется.");
  return okOf(id);
}

/** Разбор по позиции. Любое несоответствие — `tool_id_invalid`. */
export function parseToolId(id: string): ToolIdResult<{ bindingKey: string; toolName: string }> {
  const key = id.slice(0, KEY_LENGTH);
  const toolName = id.slice(KEY_LENGTH + SEPARATOR.length);
  if (!isUlid(key) || id.slice(KEY_LENGTH, KEY_LENGTH + SEPARATOR.length) !== SEPARATOR || toolName === "") {
    return failOf("tool_id_invalid", "Идентификатор инструмента не разбирается.");
  }
  return okOf({ bindingKey: key, toolName });
}

// T1336-r1 (6а): запись привязки реестра — только командой. Без признака строк 0; событие пишет execute.
import type { WriteContext } from "./connection.ts";

export const AVAILABILITY = ["ok", "degraded", "down", "auth_required", "unreviewed"] as const;
export type Availability = (typeof AVAILABILITY)[number];

export interface BindingRow {
  readonly id: string;
  readonly connection_id: string;
  readonly node_id: string;
  readonly availability: Availability;
}

export interface BindingStore {
  insert(row: BindingRow): void;
}

export type BindingWriteResult =
  | { readonly ok: true; readonly value: BindingRow }
  | { readonly ok: false; readonly error: { readonly code: "mcp_write_requires_command" | "binding_invalid"; readonly params: Readonly<Record<string, string>>; readonly message: string } };

const present = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";

const writable = (row: BindingRow | null | undefined): boolean =>
  typeof row === "object" && row !== null
  && [row.id, row.connection_id, row.node_id].every(present) && AVAILABILITY.includes(row.availability);

/** Запись привязки: признак команды, затем обязательные поля и доступность из перечня. */
export function writeBinding(row: BindingRow, store: BindingStore, write: WriteContext): BindingWriteResult {
  if (write.journal !== "command") {
    return { ok: false, error: { code: "mcp_write_requires_command", params: {}, message: "Запись привязки MCP возможна только командой каталога." } };
  }
  if (!writable(row)) {
    return { ok: false, error: { code: "binding_invalid", params: {}, message: "Привязка не прошла проверку полей." } };
  }
  store.insert(row);
  return { ok: true, value: row };
}
