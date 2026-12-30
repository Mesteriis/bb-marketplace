// Пункт пакета контекста: форма входа, проверка и правила ссылок (P7-01, R14-02, R14-05, R11-19).
// Чистый модуль ядра: без node:* и кода хоста. Версия принимается по формату, а не по списку слов (ruling T1131 п. 5).

// Виды: summary — резюме, ссылающееся на пункт того же пакета (проверка 4). Схема (CHECK kind) вида пока не содержит:
// это закрывает карточка P7-01b.
export const ITEM_KINDS = ["brief", "requirement", "contract", "decision", "artifact", "file", "doc", "summary"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

// Отдельные категории (R14-05): общие правила, знания проекта, профиль, материалы задачи.
export const CATEGORIES = ["rules", "knowledge", "profile", "task"] as const;
export type Category = (typeof CATEGORIES)[number];

export type KnowledgeStatus = "proposed" | "verified" | "stale" | "revoked";
const KNOWLEDGE_STATUSES: readonly string[] = ["proposed", "verified", "stale", "revoked"];

// Форматы точных ссылок. Версия — номер (необязательная v, точечные части, без суффикса: 1, v1, 1.2.3) или
// идентификатор ревизии ULID по data-schema.md (26 знаков Crockford Base32, прописные); hash — 64 строчных hex; commit — 40 или 64.
const VERSION_NUMBER_PATTERN = /^v?\d+(\.\d+)*$/;
const VERSION_ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const isVersionFormat = (v: string): boolean => VERSION_NUMBER_PATTERN.test(v) || VERSION_ULID_PATTERN.test(v);
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Единственный набор полей пункта. Поля переписки и транскрипта сюда не входят (R14-01).
const ITEM_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "kind",
  "category",
  "scope",
  "author",
  "access",
  "sizeBytes",
  "sourceUri",
  "version",
  "commit",
  "hash",
  "revision",
  "knowledgeStatus",
  "summarizes",
]);

export interface ItemInput {
  id: string;
  kind: ItemKind;
  category: Category;
  scope: string;
  author: string;
  access: string;
  sizeBytes: number;
  sourceUri?: string;
  version?: string;
  commit?: string;
  hash?: string;
  revision?: number;
  knowledgeStatus?: KnowledgeStatus;
  summarizes?: string;
}

export type ValidItem = Readonly<ItemInput>;

export type ContextErrorCode =
  | "invalid_input"
  | "forbidden_field"
  | "unknown_kind"
  | "unknown_category"
  | "missing_source"
  | "unversioned_reference"
  | "revoked_knowledge"
  | "summary_without_source"
  | "summary_of_summary"
  | "duplicate_id"
  | "secret_path";

export interface ContextError {
  code: ContextErrorCode;
  id?: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: ContextError };

const OPTIONAL_TEXT_FIELDS = ["sourceUri", "version", "commit", "hash", "summarizes"] as const;

export const makeError = (code: ContextErrorCode, id?: string): ContextError =>
  id === undefined ? { code } : { code, id };

export const fail = <T>(code: ContextErrorCode, id?: string): Result<T> => ({ ok: false, error: makeError(code, id) });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isKind = (v: unknown): v is ItemKind => typeof v === "string" && (ITEM_KINDS as readonly string[]).includes(v);
const isCategory = (v: unknown): v is Category => typeof v === "string" && (CATEGORIES as readonly string[]).includes(v);
const isValidRevision = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
const isNonNegativeInteger = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

type Check = () => ContextError | null;

function firstError(...checks: Check[]): ContextError | null {
  for (const check of checks) {
    const error = check();
    if (error) return error;
  }
  return null;
}

function unknownFieldError(r: Record<string, unknown>, id: string | undefined): ContextError | null {
  return Object.keys(r).some((key) => !ITEM_FIELDS.has(key)) ? makeError("forbidden_field", id) : null;
}

function taxonomyError(r: Record<string, unknown>, id: string): ContextError | null {
  if (!isKind(r.kind)) return makeError("unknown_kind", id);
  if (!isCategory(r.category)) return makeError("unknown_category", id);
  return null;
}

function valueError(r: Record<string, unknown>, id: string): ContextError | null {
  if (!isNonEmptyString(r.scope) || !isNonEmptyString(r.author) || !isNonEmptyString(r.access)) {
    return makeError("invalid_input", id);
  }
  return isNonNegativeInteger(r.sizeBytes) ? null : makeError("invalid_input", id);
}

// Опциональные текстовые поля — строки; revision — не объект; для видов, кроме artifact, — целое.
// summarizes допустимо только у summary.
function shapeError(r: Record<string, unknown>, id: string): ContextError | null {
  const badText = OPTIONAL_TEXT_FIELDS.some((key) => r[key] !== undefined && typeof r[key] !== "string");
  if (badText) return makeError("invalid_input", id);
  if (typeof r.revision === "object" && r.revision !== null) return makeError("invalid_input", id);
  if (r.kind !== "artifact" && r.revision !== undefined && !isValidRevision(r.revision)) {
    return makeError("invalid_input", id);
  }
  if (r.kind !== "summary" && r.summarizes !== undefined) return makeError("invalid_input", id);
  return null;
}

// Источник обязателен для любого вида (проверка 2).
function sourceError(r: Record<string, unknown>, id: string): ContextError | null {
  return isNonEmptyString(r.sourceUri) ? null : makeError("missing_source", id);
}

// Статус знания: отозванное отклоняется в любой категории; знание без статуса и статус вне knowledge — invalid_input.
function knowledgeError(r: Record<string, unknown>, id: string): ContextError | null {
  if (r.knowledgeStatus === "revoked") return makeError("revoked_knowledge", id);
  if (r.category === "knowledge") {
    return typeof r.knowledgeStatus === "string" && KNOWLEDGE_STATUSES.includes(r.knowledgeStatus)
      ? null
      : makeError("invalid_input", id);
  }
  return r.knowledgeStatus === undefined ? null : makeError("invalid_input", id);
}

// Формат каждого заполненного поля: любое поле вне формата отклоняет пункт, даже если другое точное.
function formatError(r: Record<string, unknown>, id: string): ContextError | null {
  const bad =
    (r.version !== undefined && !(typeof r.version === "string" && isVersionFormat(r.version))) ||
    (r.hash !== undefined && !(typeof r.hash === "string" && HASH_PATTERN.test(r.hash))) ||
    (r.commit !== undefined && !(typeof r.commit === "string" && COMMIT_PATTERN.test(r.commit)));
  return bad ? makeError("unversioned_reference", id) : null;
}

// Точная ссылка по виду: file — commit, artifact — номер ревизии, остальные — version или hash.
function versionError(r: Record<string, unknown>, id: string): ContextError | null {
  switch (r.kind) {
    case "file":
      return r.commit === undefined ? makeError("unversioned_reference", id) : null;
    case "artifact":
      return isValidRevision(r.revision) ? null : makeError("unversioned_reference", id);
    default:
      return r.version !== undefined || r.hash !== undefined ? null : makeError("unversioned_reference", id);
  }
}

// Резюме: обязана указывать на пункт (проверка связи — в сборке пакета).
function summaryError(r: Record<string, unknown>, id: string): ContextError | null {
  if (r.kind !== "summary") return null;
  return isNonEmptyString(r.summarizes) ? null : makeError("summary_without_source", id);
}

function checkItem(r: Record<string, unknown>, id: string): ContextError | null {
  return firstError(
    () => taxonomyError(r, id),
    () => valueError(r, id),
    () => shapeError(r, id),
    () => sourceError(r, id),
    () => knowledgeError(r, id),
    () => formatError(r, id),
    () => versionError(r, id),
    () => summaryError(r, id),
  );
}

export function validateItem(raw: unknown): Result<ValidItem> {
  if (!isRecord(raw)) return fail("invalid_input");
  const id = isNonEmptyString(raw.id) ? raw.id : undefined;
  const error = unknownFieldError(raw, id) ?? (id === undefined ? makeError("invalid_input") : checkItem(raw, id));
  if (error) return { ok: false, error };
  return { ok: true, value: Object.freeze({ ...(raw as unknown as ItemInput) }) };
}
