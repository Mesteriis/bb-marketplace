import { EXPORT_FORMAT, exportDocument, MAX_REQUEST_BYTES, requestSnapshot, transferFail, transferOk, type RequestSnapshot, type ExportDocument } from "../../domain/request-transfer.ts";
import { requestTextBytes, validLiveTransfer } from "./live.ts";
import type { StoredLiveShot } from "../live-store.ts";
import { canonicalJson } from "../hash-chain.ts";
import type { Cleaner } from "../sanitizer.ts";
import { missingReferences } from "./references.ts";
import { DOCUMENT_FIELDS } from "../../domain/transfer-fields.ts";
import { cleanExportStrings, portableText } from "./clean.ts";
import { tooLarge } from "./format.ts";

const invalid = () => transferFail("invalid_export", "Файл не соответствует формату экспорта заявок.");

function hasDuplicates<T>(rows: readonly T[], key: (row: T) => string): boolean {
  return new Set(rows.map(key)).size !== rows.length;
}

function consistentRules(one: RequestSnapshot, cards: ReadonlySet<string>): boolean {
  const rules = one.rules ?? [];
  const checks = one.ruleChecks ?? [];
  const byId = new Map(rules.map(({ id, command }) => [id, command]));
  const ids = checks.flatMap(check => check.ids);
  return byId.size === rules.length && new Set(ids).size === ids.length
    && !hasDuplicates(checks, ({ command }) => command)
    && checks.every(check => check.ids.every(id => byId.get(id) === check.command)
      && (check.sourceRefs ?? []).every(({ taskId }) => cards.has(taskId)));
}

function consistent(one: RequestSnapshot): boolean {
  const cards = new Set(one.cards.map(({ id }) => id));
  const checks = new Set(one.checks.map(({ id }) => id));
  const tasks = (entries: readonly { readonly taskId: string }[]) => entries.every(({ taskId }) => cards.has(taskId));
  return cards.size === one.cards.length
    && checks.size === one.checks.length
    && consistentRules(one, cards)
    && !hasDuplicates(one.requirements, ({ id }) => id)
    && !hasDuplicates(one.journal, ({ id }) => id)
    && tasks([...one.dependencies, ...one.checks, ...one.stageChecks, ...one.evidence, ...one.acceptance, ...one.executions])
    && one.checkResults.every(({ runId }) => checks.has(runId))
    && canonicalJson(one.missing) === canonicalJson(missingReferences(one));
}

export function prepareImport(raw: unknown, clean: Cleaner, hash: (text: string) => string,
  verifyShot: (shot: StoredLiveShot) => boolean = () => false,
) {
  try {
    if (typeof raw !== "object" || raw === null || !("format" in raw)) return invalid();
    if (raw.format !== EXPORT_FORMAT) return transferFail("unsupported_export_version", "Версия файла экспорта не поддерживается.");
    const checked = exportDocument.safeParse(raw);
    if (!checked.success) return invalid();
    const { sha256, ...file } = checked.data;
    if (hash(canonicalJson(file)) !== sha256) return transferFail("integrity_failed", "Хеш файла не совпадает. Импорт отменён.");
    if (!matchesScope(file) || !file.requests.every(one => consistent(one) && validLiveTransfer(one, verifyShot))) return invalid();
    return snapshots(file.requests, sha256, clean);
  } catch {
    return invalid();
  }
}

function matchesScope({ scope, requests, skipped, projectMap, projectMapOmitted }: Omit<ExportDocument, "sha256" | "format">) {
  if (projectMap !== undefined && projectMapOmitted !== undefined) return false;
  if (scope.scope !== "project" && (projectMap !== undefined || projectMapOmitted !== undefined)) return false;
  if (hasDuplicates([...requests.map(({ request }) => request), ...skipped], ({ id }) => id)) return false;
  return scope.scope === "project"
    ? requests.every(({ project }) => project?.id === scope.id)
    : requests.length + skipped.length === 1 && (requests[0]?.request.id ?? skipped[0]?.id) === scope.id;
}

function snapshots(requests: readonly RequestSnapshot[], sha256: string, clean: Cleaner) {
  const entries = [];
  for (const snapshot of requests) {
    const stripped = withoutProjectMap(snapshot);
    const project = stripped.project;
    // Импорт хранит паспорт только внутри архивного снимка.
    const requestOnly = project?.passport ? { ...stripped, project: { ...project, passport: cleanExportStrings(clean, project.passport) } } : stripped;
    if (requestTextBytes(requestOnly) > MAX_REQUEST_BYTES) return tooLarge();
    const archived = { ...requestOnly,
      ...(requestOnly.rules ? { rules: cleanExportStrings(clean, requestOnly.rules) } : {}),
      ...(requestOnly.ruleChecks ? { ruleChecks: cleanExportStrings(clean, requestOnly.ruleChecks) } : {}),
    };
    const safe = requestSnapshot.parse(sanitizeImport(clean, archived));
    if (requestTextBytes(safe) > MAX_REQUEST_BYTES) return tooLarge();
    const body = canonicalJson(safe);
    const { request } = safe;
    if (request.id !== snapshot.request.id) return invalid();
    entries.push({ id: request.id, title: request.title, body, projectId: snapshot.project?.id ?? null });
  }
  return transferOk({ entries, sha256 });
}


export function withoutProjectMap(snapshot: RequestSnapshot): RequestSnapshot {
  if (!snapshot.project || !Object.hasOwn(snapshot.project, "map")) return snapshot;
  const { map: _map, ...project } = snapshot.project;
  return { ...snapshot, project };
}

const TEXT_PROPERTIES = new Set(["title", "goal", "text", "description", "basis", "purpose", "verdictText", "path", "branch", "recommendation", "reason", "did", "saw"]);
function sanitizeImport(clean: Cleaner, input: unknown): unknown {
  if (Array.isArray(input)) return input.map((item) => sanitizeImport(clean, item));
  if (input === null || typeof input !== "object") return input;
  const row = input as Record<string, unknown>;
  return Object.fromEntries(Object.entries(row).map(([key, value]) => {
    const kind = DOCUMENT_FIELDS[row.name as keyof typeof DOCUMENT_FIELDS];
    const free = TEXT_PROPERTIES.has(key) || key === "value" && (kind === "ownerText" || kind === "agentText");
    return [key, typeof value === "string" && free ? portableText(clean, value) : sanitizeImport(clean, value)];
  }));
}
