import type { AttachmentBucket, AttachmentWeight } from "./types.ts";

const DATA_PREFIX = "data:";
const BASE64_MARKER = ";base64,";

type Kind = "audio" | "image" | "other";

interface Counters {
  audio: AttachmentBucket;
  image: AttachmentBucket;
  other: AttachmentBucket;
}

const emptyCounters = (): Counters => ({
  audio: { count: 0, bytes: 0 },
  image: { count: 0, bytes: 0 },
  other: { count: 0, bytes: 0 },
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Kind of a `data:<mime>;base64,…` string, or null when the string is not an attachment. */
const attachmentKind = (value: string): Kind | null => {
  if (!value.startsWith(DATA_PREFIX) || !value.includes(BASE64_MARKER)) return null;
  const rest = value.slice(DATA_PREFIX.length);
  const end = rest.search(/[;,]/);
  const mime = (end === -1 ? rest : rest.slice(0, end)).toLowerCase();
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/")) return "image";
  return "other";
};

/** Adds every attachment string found at any depth of `root`. Iterative: nesting depth cannot overflow the stack. */
const scanValue = (root: unknown, counters: Counters): void => {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value === "string") {
      const kind = attachmentKind(value);
      if (kind) {
        counters[kind].count += 1;
        counters[kind].bytes += value.length;
      }
    } else if (Array.isArray(value)) {
      for (const child of value) stack.push(child);
    } else if (isObject(value)) {
      for (const key of Object.keys(value)) stack.push(value[key]);
    }
  }
};

const parseObject = (line: string): Record<string, unknown> | null => {
  if (line.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/**
 * Weighs binary attachments that a Codex session would send with its next request.
 * Fed one JSONL line at a time; keeps only counters between lines.
 */
export function createSessionScanner(): { pushLine(line: string): void; result(): AttachmentWeight } {
  let counters = emptyCounters();
  return {
    pushLine(line) {
      const record = parseObject(line);
      if (!record) return;
      const payload = record.payload;
      if (record.type === "compacted") {
        counters = emptyCounters();
        if (isObject(payload) && Array.isArray(payload.replacement_history)) {
          scanValue(payload.replacement_history, counters);
        }
      } else if (record.type === "response_item") {
        scanValue(payload, counters);
      }
    },
    result() {
      const { audio, image, other } = counters;
      return {
        totalBytes: audio.bytes + image.bytes + other.bytes,
        audio: { ...audio },
        image: { ...image },
        other: { ...other },
      };
    },
  };
}
