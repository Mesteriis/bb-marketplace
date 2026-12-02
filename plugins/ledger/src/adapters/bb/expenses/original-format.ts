import { maxOriginalBytes, type Original } from "../../../core/expenses/contracts.ts";

const signatures = [
  { format: "application/pdf", start: Buffer.from("%PDF-") },
  { format: "image/png", start: Buffer.from("89504e470d0a1a0a", "hex") },
  { format: "image/jpeg", start: Buffer.from("ffd8ff", "hex") },
] as const;

export function decodeOriginal(content: string): { bytes: Buffer; format: Original["format"] } | null {
  const bytes = Buffer.from(content, "base64");
  if (bytes.length > maxOriginalBytes || bytes.toString("base64") !== content) return null;
  const signature = signatures.find(({ start }) => bytes.subarray(0, start.length).equals(start));
  if (signature && bytes.length > signature.start.length) return { bytes, format: signature.format };
  if (bytes.length >= 16 && bytes.toString("ascii", 0, 4) === "RIFF"
    && bytes.toString("ascii", 8, 12) === "WEBP" && bytes.readUInt32LE(4) === bytes.length - 8) {
    return { bytes, format: "image/webp" };
  }
  return null;
}
