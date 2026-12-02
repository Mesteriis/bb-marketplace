import { maxDocumentBytes } from "../../../core/documents/model.ts";
import { decodeOriginal } from "../expenses/original-format.ts";

const wordDocument = Buffer.from("word/document.xml");
const wordType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function containsWordDocument(bytes: Buffer): boolean {
  // Inspect the ZIP directory and the matching local header without extracting entries.
  for (let end = bytes.length - 22; end >= Math.max(0, bytes.length - 22 - 65535); end--) {
    if (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) continue;
    const directory = bytes.readUInt32LE(end + 16);
    const count = bytes.readUInt16LE(end + 10);
    if (bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== count ||
        directory + bytes.readUInt32LE(end + 12) !== end) return false;

    let offset = directory;
    let found = false;
    for (let index = 0; index < count; index++) {
      if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) return false;
      const nameLength = bytes.readUInt16LE(offset + 28);
      const next = offset + 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
      if (next > end) return false;
      if (bytes.subarray(offset + 46, offset + 46 + nameLength).equals(wordDocument)) {
        const local = bytes.readUInt32LE(offset + 42);
        const size = bytes.readUInt32LE(offset + 20);
        if (found || local + 30 > directory || bytes.readUInt32LE(local) !== 0x04034b50) return false;
        const localName = bytes.readUInt16LE(local + 26);
        const data = local + 30 + localName + bytes.readUInt16LE(local + 28);
        if (data + size > directory || !bytes.subarray(local + 30, local + 30 + localName).equals(wordDocument)) return false;
        found = true;
      }
      offset = next;
    }
    return offset === end && found;
  }
  return false;
}

export function decodeDocument(content: string) {
  const original = decodeOriginal(content);
  if (original) return original;
  if (!content.startsWith("UEsDB")) return null;
  const bytes = Buffer.from(content, "base64");
  if (bytes.length > maxDocumentBytes || bytes.toString("base64") !== content || !containsWordDocument(bytes)) return null;
  return { bytes, format: wordType } as const;
}
