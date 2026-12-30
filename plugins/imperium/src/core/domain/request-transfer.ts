// R19: переносимые снимки. Вложенные документы состоят из типизированных полей для чтения.
import { z } from "zod";
import { CheckDigestSchema } from "./check-digest.ts";
import { projectMapShape } from "./introduction-map.ts";
import { portableCode, transferCode, transferDocument, transferHash, transferIdentifier, transferInteger, transferText } from "./transfer-fields.ts";

export const EXPORT_FORMAT = "imperium-export-v1";
export const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

const id = transferIdentifier;
const text = transferText;
const optionalText = text.nullable();
const num = transferInteger;
const code = transferCode;
const hash = transferHash;
const doc = transferDocument.nullable();
const ref = z.strictObject({ type: code, id });
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const exportTarget = z.strictObject({ scope: z.enum(["request", "project"]), id });
export type ExportTarget = z.infer<typeof exportTarget>;
export type ExportChoice = { readonly id: string; readonly title: string };
export type ExportChoices = { readonly projects: readonly ExportChoice[]; readonly requests: readonly ExportChoice[] };
export type TransferError = { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
export type TransferResult<T> = TransferError | { readonly ok: true; readonly value: T };

export const transferFail = (code: string, message: string): TransferError => ({ ok: false, error: { code, message } });
export const transferOk = <T>(value: T) => ({ ok: true as const, value });

const card = z.strictObject({
  id, title: text, parentId: id.nullable(), phase: code, number: num.nullable(), kind: code.nullable(), stage: code.nullable(),
  role: id.nullable(), description: optionalText, plan: doc, verdict: code.nullable(), verdictText: optionalText,
  returns: num.nullable(), returnCause: doc, wait: code.nullable(),
  head: optionalText, round: num.nullable(), createdAt: num, updatedAt: num,
});
const version = z.strictObject({ id, version: num, body: transferDocument });
const saved = z.strictObject({ key: id, body: transferDocument });

const exportedProjectMap = z.strictObject({ commit: hash, createdAt: num, incomplete: z.boolean(), stale: z.array(id), map: projectMapShape });
export const projectMapOmission = z.enum(["too_large", "unavailable"]);
export type ProjectMapOmission = z.infer<typeof projectMapOmission>;
export type ExportedProjectMap = z.infer<typeof exportedProjectMap>;
export type ProjectMapAttachment = { projectMap?: ExportedProjectMap; projectMapOmitted?: ProjectMapOmission };

export const requestSnapshot = z.strictObject({
  request: z.strictObject({ id, title: text, goal: optionalText, state: code, createdAt: num, updatedAt: num }),
  project: z.strictObject({
    id, title: text, repository: z.strictObject({ source: code.nullable(), base: hash.nullable(), fingerprint: hash.nullable() }).nullable(),
    map: z.unknown().optional(),
  }).nullable(),
  run: z.strictObject({
    state: code, stage: code.nullable(), branch: text, head: hash.nullable(), result: code.nullable(),
    startedAt: num.nullable(), endedAt: num.nullable(),
  }).nullable(),
  cards: z.array(card),
  dependencies: z.array(z.strictObject({ taskId: id, dependsOn: id, kind: text })),
  contracts: z.array(z.strictObject({ id, revision: num, purpose: optionalText, scope: doc, exclusions: doc, acceptance: doc, status: code })),
  requirements: z.array(z.strictObject({ id, code: text, text, status: code, contractId: id.nullable(), revision: num })),
  requirementLinks: z.array(z.strictObject({ id, requirementId: id, taskId: id.nullable(), evidenceId: id.nullable(), kind: code })),
  requirementHistory: z.array(saved),
  plans: z.array(z.strictObject({ id, revision: num, changes: doc })),
  decisions: z.array(z.strictObject({ id, kind: code, subject: doc, basis: optionalText, affected: doc, at: num })),
  checks: z.array(z.strictObject({ id, taskId: id, run: num, candidate: hash.nullable(), complete: num, simulated: num })),
  checkResults: z.array(z.strictObject({ runId: id, criterionId: id, evidenceId: id.nullable(), revision: num, text, result: code, reason: optionalText, size: num.nullable(), sha256: digest.nullable(), digest: CheckDigestSchema.optional() })),
  acceptance: z.array(z.strictObject({ id, taskId: id, result: code, at: num })),
  stageChecks: z.array(z.strictObject({ taskId: id, step: num, round: num, commit: hash, outcome: code.nullable() })),
  evidence: z.array(z.strictObject({ id, taskId: id, level: code, result: code, commit: hash.nullable(), requirementIds: z.array(id), hash: hash.nullable() })),
  pipelines: z.array(version),
  roles: z.array(version),
  profiles: z.array(version),
  executions: z.array(z.strictObject({ id, taskId: id, model: portableCode.nullable(), provider: portableCode.nullable(), reasoning: portableCode.nullable(), profileId: id.nullable(), roleVersion: doc, configId: id.nullable(), config: doc, requested: doc, observed: doc })),
  artifacts: z.array(z.strictObject({ id, taskId: id.nullable(), kind: code, revision: num, sha256: digest, size: num })),
  files: z.array(z.strictObject({ path: text, commit: hash, sha256: digest.nullable() })),
  journal: z.array(z.strictObject({ id, at: num, action: code, actor: z.enum(["user", "agent", "system", "service", "plugin", "remote", "unknown"]), refs: z.array(ref) })),
  missing: z.array(ref),
  questions: z.array(z.strictObject({ id, text, status: code, options: doc, recommendation: optionalText, blockTaskIds: z.array(id) })),
  ownerNotes: z.array(z.strictObject({ stage: id, text })),
  specialists: z.array(z.strictObject({ taskId: id, body: transferDocument })),
  changes: z.array(z.strictObject({ id, kind: code, state: code, impact: doc })),
});

export type RequestSnapshot = z.infer<typeof requestSnapshot>;
export const exportSkip = z.strictObject({ id, title: text, reason: text });
export type ExportSkip = z.infer<typeof exportSkip>;
const header = {
  format: z.literal(EXPORT_FORMAT),
  scope: exportTarget,
  requests: z.array(requestSnapshot),
  skipped: z.array(exportSkip),
  projectMap: exportedProjectMap.optional(),
  projectMapOmitted: projectMapOmission.optional(),
};
export const exportDocument = z.strictObject({ ...header, sha256: digest });
export type ExportDocument = z.infer<typeof exportDocument>;

export const IMPORT_CHUNK_BYTES = 192 * 1024;
export const importedId = id;
export type ImportStatus = "new" | "live" | "present" | "conflict";
export type ImportRow = ExportChoice & { readonly status: ImportStatus };
export type ImportPreview = {
  readonly sha256: string;
  readonly rows: readonly ImportRow[];
  readonly totals: { readonly new: number; readonly present: number; readonly conflict: number };
  readonly next?: number;
};
export type ImportPage = { readonly requests: readonly ExportChoice[]; readonly next: string | null };
export type ImportReceipt = { readonly imported: number; readonly skipped: number };
