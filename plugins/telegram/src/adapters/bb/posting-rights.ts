import type { PostingPermissions } from "../../core/contract.ts";

/** Единственное правило «вид содержимого → право». `contentType` — `inputMessage…` нового или `message…` готового сообщения. */
export function allowsContent(permissions: PostingPermissions, contentType: unknown): boolean {
  if (typeof contentType !== "string") return false;
  const kind = contentType.replace(/^(inputMessage|message)/, "");
  return !!permissions[kind === "Photo" ? "photo" : kind === "Document" ? "document" : kind === "Poll" ? "poll"
    : kind === "VoiceNote" ? "voice" : kind === "Audio" ? "audio" : kind === "VideoNote" ? "videoNote" : kind === "Video" ? "video"
      : kind === "Sticker" || kind === "Animation" ? "otherMedia" : "text"];
}
