import { DOCUMENT_FIELDS } from "./transfer-fields.ts";

type StringKind = "identifier" | "enumeration" | "hash" | "code" | "text" | "binary";
type StringVisitor = (value: string, kind: StringKind) => string;

const IDS = new Set(["id", "ids", "taskId", "parentId", "role", "contractId", "requirementId", "evidenceId",
  "dependsOn", "criterionId", "runId", "configId", "profileId", "key", "requirementIds", "blockTaskIds", "stage", "attemptId", "shot"]);
const ENUMS = new Set(["format", "scope", "state", "phase", "kind", "status", "wait", "verdict", "result", "level",
  "outcome", "source", "action", "actor", "type"]);
const HASHES = new Set(["base", "fingerprint", "head", "commit", "sha256", "hash", "candidate", "basisHash"]);
const CODES = new Set(["model", "modelId", "provider", "providerId", "reasoning"]);

function kindOf(key: string): StringKind {
  if (IDS.has(key)) return "identifier";
  if (ENUMS.has(key)) return "enumeration";
  if (HASHES.has(key)) return "hash";
  if (CODES.has(key)) return "code";
  return "text";
}

function fieldKind(field: unknown): StringKind {
  const name = field as keyof typeof DOCUMENT_FIELDS;
  const kind = DOCUMENT_FIELDS[name];
  return kind === "identifier" || kind === "hash" || kind === "code" ? kind : "text";
}

function visit(value: unknown, kind: StringKind, transform: StringVisitor): unknown {
  if (typeof value === "string") return transform(value, kind);
  if (Array.isArray(value)) return value.map((item) => visit(item, kind, transform));
  if (value === null || typeof value !== "object") return value;
  const row = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(row).map(([key, item]) => [
    key, visit(item, entryKind(row, key), transform),
  ]));
}

function entryKind(row: Record<string, unknown>, key: string): StringKind {
  if (key === "png" && typeof row.sha256 === "string" && typeof row.id === "string") return "binary";
  // У полей вложенного документа вид значения задаёт его схема.
  if (!Array.isArray(row.path) || !Object.hasOwn(row, "value")) return kindOf(key);
  if (key === "path" || key === "name") return "enumeration";
  return key === "value" ? fieldKind(row.name) : kindOf(key);
}

/** По умолчанию новая строка тоже проходит обработку и видна в предпросмотре. */
export function mapTransferStrings<T>(document: T, transform: StringVisitor): T {
  return visit(document, "text", transform) as T;
}

export function previewTransferStrings(document: unknown): string[] {
  const texts: string[] = [];
  mapTransferStrings(document, (value, kind) => {
    if (kind === "text" || kind === "code") texts.push(value);
    return value;
  });
  return texts;
}
