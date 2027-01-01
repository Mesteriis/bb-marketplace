import { z } from "zod";

export const transferIdentifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const transferCode = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
export const HIDDEN_TRANSFER_CODE = "скрыто";
export const portableCode = transferCode.or(z.literal(HIDDEN_TRANSFER_CODE));
export const transferHash = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const transferText = z.string().max(262_144);
export const transferInteger = z.number().int().safe();

// Закрытые имена в опубликованных снимках. Имя поля в файле всегда берётся из этого перечня.
export const DOCUMENT_FIELDS = {
  id: "identifier", key: "identifier", taskId: "identifier", roleId: "identifier", profileId: "identifier", stageKey: "identifier", nextKey: "identifier",
  pipeline_id: "identifier", question_id: "identifier", option_id: "identifier", decisionId: "identifier",
  base: "hash", head: "hash", runHead: "hash", checkedHead: "hash", resultHead: "hash", fileHash: "hash", hash: "hash",
  kind: "code", state: "code", classification: "code", cause: "code", action: "code", code: "code", provider: "code", model: "code",
  providerId: "code", modelId: "code", department: "code", builtin: "code", bridgeTool: "code", role: "identifier", applicability: "code", group: "code", effect: "code", reasonKind: "code", status: "code",
  version: "number", rev: "number", round: "number", step: "number", parallel: "number", returns: "number",
  cardMinutes: "number", runHours: "number", sourceTs: "number", count: "number", remainingMs: "number", keep: "number", rework: "number", add: "number", remove: "number",
  ok: "boolean", retryable: "boolean", waitOwner: "boolean", strict: "boolean",
  name: "ownerText", title: "ownerText", text: "ownerText", instructions: "ownerText", duties: "ownerText", description: "ownerText", produces: "ownerText",
  what: "agentText", label: "agentText", facts: "agentText", summary: "agentText", notes: "agentText", note: "agentText",
  purpose: "ownerText", reason: "agentText", impact: "agentText", recommendation: "agentText", command: "agentText",
  check: "agentText", expected: "agentText", consequence: "agentText", why: "agentText", detail: "agentText",
  scenario: "agentText", condition: "ownerText",
} as const;

export const DOCUMENT_GROUPS = z.enum([
  "stages", "roles", "model", "verify", "limits", "cards", "requirements", "rows", "view", "packet",
  "identity", "execution", "basis", "proposal", "operations", "changes", "alternatives", "options", "failure",
  "requirementsRevision", "scope", "exclusions", "acceptance", "after", "covers", "affected", "selections",
  "positions", "interfaces", "scenarios", "before", "forecast", "delta", "counts", "plan", "previous", "replacement",
  "card", "compensation", "preview", "fact", "p50", "p90", "conditional", "blockers", "gaps", "checks", "permissions", "authority", "builtins", "bridge",
]);
export const DOCUMENT_FIELD = z.enum(Object.keys(DOCUMENT_FIELDS) as [keyof typeof DOCUMENT_FIELDS, ...(keyof typeof DOCUMENT_FIELDS)[]]);
const scalarTypes = {
  identifier: transferIdentifier, code: portableCode, hash: transferHash, number: transferInteger, boolean: z.boolean(),
  ownerText: transferText, agentText: transferText,
};
export const TransferField = z.strictObject({
  path: z.array(z.union([DOCUMENT_GROUPS, z.number().int().nonnegative()])).max(12),
  name: DOCUMENT_FIELD,
  value: z.union([transferText, transferInteger, z.boolean()]),
}).refine(({ name, value }) => scalarTypes[DOCUMENT_FIELDS[name]].safeParse(value).success);
export const transferDocument = z.array(TransferField);
export type TransferDoc = z.infer<typeof transferDocument>;
