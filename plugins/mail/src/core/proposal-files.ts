// Only the server binds a reader to the calling thread. Agent input can select
// a relative file and pin its digest, never a host, another thread or raw bytes.
import { z } from "zod";
import { refusedHidden } from "./agent-propose.ts";
import { ATTACHMENT_CAP_BYTES, type ComposePlan } from "./compose.ts";
import { safeContentType } from "./file-names.ts";
import type { BbThreads, MailStore } from "./ports.ts";
import { PROJECT_FOLDER_MAX_CHARS, projectFolder, sensitiveName } from "./project-paths.ts";

export const threadAttachmentsSchema = z.array(z.strictObject({
  path: z.string().min(1).max(PROJECT_FOLDER_MAX_CHARS).describe("Relative file path in this thread's storage, e.g. exports/report.zip"),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional().describe("Expected SHA-256 hex of the file you checked"),
})).min(1).max(50);

export type ProposalContext = {
  threadId: string;
  readFile?: (path: string) => ReturnType<BbThreads["readStorageFile"]>;
  allowed?: () => boolean;
};

type Attachment = Parameters<MailStore["addAttachment"]>[1];
export type FileRefusal = "attachment_path" | "attachment_read" | "attachment_changed" | "too_large" | "off";

/** Validate every name first. Read sequentially, bounding the complete set before creating a draft. */
export async function proposalFiles(
  requests: z.infer<typeof threadAttachmentsSchema>,
  forwarded: ComposePlan["attachments"],
  ctx: ProposalContext,
): Promise<{ files: Attachment[] } | { error: FileRefusal }> {
  const names = new Set(forwarded.map((file) => file.fileName.normalize("NFC").toLowerCase()));
  const selected = [];
  for (const request of requests) {
    const checked = projectFolder(request.path.normalize("NFC"));
    if (!checked.ok || checked.segments.some(sensitiveName) || refusedHidden(request.path)) return { error: "attachment_path" };
    const fileName = checked.segments.at(-1)!;
    const key = fileName.toLowerCase();
    if (names.has(key)) return { error: "attachment_path" };
    names.add(key);
    selected.push({ ...request, fileName });
  }

  if (!ctx.readFile || !ctx.threadId) return { error: "attachment_read" };
  let room = ATTACHMENT_CAP_BYTES - forwarded.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  const files: Attachment[] = [];
  for (const { path, sha256, fileName } of selected) {
    if (room <= 0) return { error: "too_large" };
    if (ctx.allowed?.() === false) return { error: "off" };
    let file;
    try {
      file = await ctx.readFile(path);
    } catch {
      return { error: "attachment_read" };
    }
    if (ctx.allowed?.() === false) return { error: "off" };
    if (!file.bytes.byteLength || file.sizeBytes !== file.bytes.byteLength) return { error: "attachment_read" };
    if (file.sizeBytes > room) return { error: "too_large" };
    if (sha256 !== undefined && file.sha256 !== sha256.toLowerCase()) return { error: "attachment_changed" };
    room -= file.sizeBytes;
    files.push({
      fileName,
      mimeType: safeContentType(file.mimeType ?? "application/octet-stream"),
      size: file.sizeBytes,
      sha256: file.sha256,
      data: file.bytes,
      origin: `bb:thread:${ctx.threadId}`,
    });
  }
  return { files };
}
