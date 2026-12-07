// Ported from A2UI Live Cards (MIT, abenjamin765): file-preview.ts
// What the Review card shows of one file: its first 40 lines as text, a
// picture for a png, jpeg, gif or webp, or a note. The file is read by the
// caller through BB's confined file read; this only decides how to show it.
// A path alone never picks the kind of a picture: the bytes must say so.
import type { FileContent } from "../data-source";
import { firstLines } from "./review-rules.js";

export type FilePreview =
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "image"; dataUrl: string }
  | { kind: "none"; note: string };

/** Largest text file the card reads. */
export const MAX_TEXT_BYTES = 1_000_000;
/** Largest picture the card shows. */
export const MAX_IMAGE_BYTES = 750_000;
// Known limit: BB's file read has no size check or partial read, so a file is read whole before
// these caps apply; turn-files.ts therefore reads at most three files per card.

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

/** The picture type the bytes show, or null; SVG and everything else is not a picture here. */
export function imageMime(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const head = bytes.subarray(0, 6).toString("ascii");
  if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

const none = (note: string): FilePreview => ({ kind: "none", note });
export const OUTSIDE = none("Outside this thread's workspace; not shown.");
const TOO_LARGE = none("File is too large to preview here. Use Open to inspect it.");

function failure(error: string): FilePreview {
  return /limit|too large/i.test(error) ? TOO_LARGE : none("Not readable from here. Use Open to inspect it.");
}

/** Previews one file; `read` reads it and says what went wrong as a value. */
export async function previewFile(path: string, read: (maxBytes: number) => Promise<FileContent>): Promise<FilePreview> {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  if (IMAGE_EXTENSIONS.has(extension)) {
    const file = await read(MAX_IMAGE_BYTES);
    if (!file.ok) return failure(file.error);
    const bytes = Buffer.from(file.content, file.encoding === "base64" ? "base64" : "utf8");
    if (bytes.length > MAX_IMAGE_BYTES) return TOO_LARGE;
    const mime = imageMime(bytes);
    if (mime === null) return none("Not a picture this view can show. Use Open to inspect it.");
    return { kind: "image", dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
  }
  const file = await read(MAX_TEXT_BYTES);
  if (!file.ok) return failure(file.error);
  // BB hands over a file that is not valid text as base64.
  const binary = file.encoding !== "utf8" || file.content.includes("\u0000") || (file.content.match(/\uFFFD/g)?.length ?? 0) > 3;
  if (binary) return none("Binary file. Use Open to inspect it.");
  return { kind: "text", ...firstLines(file.content) };
}
