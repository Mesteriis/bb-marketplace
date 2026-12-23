import type { PostingPermissions } from "../../core/contract.ts";

/**
 * Единственное правило «вид содержимого → право». `contentType` — `inputMessage…` нового или `message…` готового сообщения.
 * `existingInChat` задаётся, когда передаётся уже существующее сообщение: это чат назначения.
 */
export function allowsContent(permissions: PostingPermissions, contentType: unknown, existingInChat?: number): boolean {
  if (typeof contentType !== "string") return false;
  const kind = contentType.replace(/^(inputMessage|message)/, "");
  // В личном чате и «Избранном» (положительный id) нельзя создать опрос, но готовый Telegram туда передаёт.
  if (kind === "Poll" && existingInChat !== undefined && existingInChat > 0) return permissions.text;
  return !!permissions[kind === "Photo" ? "photo" : kind === "Document" ? "document" : kind === "Poll" ? "poll"
    : kind === "VoiceNote" ? "voice" : kind === "Audio" ? "audio" : kind === "VideoNote" ? "videoNote" : kind === "Video" ? "video"
      : kind === "Sticker" || kind === "Animation" ? "otherMedia" : "text"];
}
