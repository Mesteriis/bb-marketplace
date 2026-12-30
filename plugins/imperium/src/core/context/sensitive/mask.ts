import { maskSpans } from "./mask-spans.ts";
import { REDACTED, splice } from "./value-ref.ts";

const PATHS = new Set(["path", "paths", "mainFiles", "tests"]);
const KEYS = new Set(["key", "id", "dependsOn"]);

export function safeReportPath(path: string): string {
  const parts = path.split("/");
  const exposed = parts.findIndex(part => maskSpans(part).length > 0);
  if (exposed !== -1) return parts.slice(0, exposed).join("/") || ".";
  const secret = maskSpans(path)[0];
  if (secret === undefined) return path;
  const boundary = path.lastIndexOf("/", secret.start - 1);
  return boundary <= 0 ? "." : path.slice(0, boundary);
}

/** Скрывает значения в тексте или в строковых полях JSON, сохраняя структуру данных. */
export function maskSecrets(text: string, maskPaths = true): { text: string; masked: number } {
  let masked = 0;
  const mask = (value: string): string => {
    const spans = maskSpans(value);
    masked += spans.length;
    return splice(value, spans, ({ start, end }) =>
      value.slice(start, end).split(/((?:\r\n|[\r\n\u2028\u2029])[ \t]*)/u)
        .map((piece, index) => index % 2 !== 0 || piece === "" ? piece : REDACTED).join(""));
  };
  const walk = (value: unknown, key: string, depth: number): unknown => {
    if (typeof value === "string") {
      if (KEYS.has(key)) return value;
      if (!PATHS.has(key)) return mask(value);
      const safe = maskPaths ? safeReportPath(value) : value;
      masked += Number(safe !== value);
      return safe;
    }
    if (value === null || typeof value !== "object") return value;
    if (depth >= 64) {
      masked++;
      return REDACTED;
    }
    if (Array.isArray(value)) return value.map(item => walk(item, key, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, walk(item, field, depth + 1)]));
  };
  let value: unknown;
  try { value = JSON.parse(text); } catch { const clean = mask(text); return { text: clean, masked }; }
  const clean = walk(value, "", 0);
  return { text: masked === 0 ? text : JSON.stringify(clean), masked };
}
