import { z } from "zod";
import { maxOriginalBytes } from "../expenses/contracts.ts";
import { date, id } from "../registry/model.ts";

export const maxDocumentBytes = maxOriginalBytes;
export const unsupportedDocument = "Поддерживаются файлы PDF, JPEG, PNG, WebP и DOCX.";
export const documentType = z.enum(["contract", "registration", "certificate", "letter", "reminder", "other"]);
const contentType = z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]);
const label = z.string().trim().min(1).max(500);
export const documentFields = z.strictObject({
  title: label, type: documentType, date,
  counterparty: label.optional(), note: z.string().trim().max(2000).optional(),
  name: z.string().min(1).max(255).refine(name =>
    name.trim().length > 0 && name !== "." && name !== ".." &&
    !Array.from(name).some(char => char === "/" || char === "\\" || char.charCodeAt(0) < 32)),
});
const contentBase64 = z.string().min(4).max(4 * Math.ceil(maxDocumentBytes / 3));

export const documentInput = documentFields.extend({ id, contentBase64 });
export const document = documentFields.extend({
  id, contentType, sha256: z.hash("sha256"), bytes: z.int().positive().max(maxDocumentBytes),
  addedAt: z.iso.datetime(), closedAt: z.iso.datetime().nullable(),
});
const byId = z.strictObject({ id });
export const documentRpcSchemas = {
  "documents.add": { input: documentInput, output: document },
  "documents.list": {
    input: z.strictObject({ query: z.string().max(2000).optional(), includeClosed: z.boolean().optional(), after: id.optional() }),
    output: z.strictObject({ items: z.array(document), next: id.nullable() }),
  },
  "documents.file": { input: byId, output: z.strictObject({ contentBase64 }) },
  "documents.close": { input: byId, output: document },
};

export type DocumentInput = z.infer<typeof documentInput>;
export type ArchivedDocument = z.infer<typeof document>;
export type DocumentFilter = z.infer<typeof documentRpcSchemas["documents.list"]["input"]>;
export type DocumentPage = z.infer<typeof documentRpcSchemas["documents.list"]["output"]>;
