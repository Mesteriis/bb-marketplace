import { validLiveShot } from "./live-evidence.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { IMPORT_CHUNK_BYTES, MAX_EXPORT_BYTES, transferFail, transferOk } from "../../core/domain/request-transfer.ts";
import { tooLarge } from "../../core/storage/export/format.ts";
import type { ImportEntry } from "../../core/storage/export/imported.ts";
import { prepareImport } from "../../core/storage/export/validate.ts";
import { strictParse } from "./strict-json.ts";
import type { Cleaner } from "../../core/storage/sanitizer.ts";

const TTL = 15 * 60 * 1000;
const Begin = z.strictObject({ bytes: z.number().int().positive() });
const Token = z.uuid();
const Chunk = z.strictObject({ token: Token, index: z.number().int().nonnegative(), content: z.string().min(1).max(IMPORT_CHUNK_BYTES * 4 / 3) });
const invalid = () => transferFail("invalid_export", "Файл не получен целиком или сеанс истёк. Выберите его заново.");

type Upload = { readonly kind: "upload"; readonly token: string; readonly bytes: number; readonly chunks: Buffer[]; received: number };
type Preview = { readonly kind: "preview"; readonly token: string; readonly sha256: string; readonly entries: readonly ImportEntry[] };

function append(upload: Upload, index: number, content: string) {
  const part = Buffer.from(content, "base64");
  const expected = Math.min(IMPORT_CHUNK_BYTES, upload.bytes - upload.received);
  if (index !== upload.chunks.length || part.length !== expected || expected === 0) return invalid();
  if (part.toString("base64") !== content) return invalid();
  upload.chunks.push(part);
  upload.received += part.length;
  return transferOk(null);
}

function decode(upload: Upload): unknown {
  if (upload.received !== upload.bytes) return undefined;
  try {
    return strictParse(Buffer.concat(upload.chunks, upload.bytes), MAX_EXPORT_BYTES);
  } catch {
    return undefined;
  }
}

/** Один незавершённый импорт в сеансе плагина. До применения файл живёт только в памяти. */
export function importUpload(hash: (text: string) => string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: Upload | Preview | undefined;
  const clear = () => {
    clearTimeout(timer);
    state = undefined;
    timer = undefined;
  };
  const keep = () => {
    clearTimeout(timer);
    timer = setTimeout(clear, TTL);
    timer.unref();
  };
  return {
    clear,
    begin(input: unknown) {
      const parsed = Begin.safeParse(input);
      if (!parsed.success) return invalid();
      if (parsed.data.bytes > MAX_EXPORT_BYTES) return tooLarge();
      state = { kind: "upload", token: randomUUID(), bytes: parsed.data.bytes, chunks: [], received: 0 };
      keep();
      return transferOk({ token: state.token });
    },
    chunk(input: unknown) {
      const part = Chunk.safeParse(input);
      if (!part.success || state?.kind !== "upload" || state.token !== part.data.token) return invalid();
      const result = append(state, part.data.index, part.data.content);
      if (result.ok) keep();
      return result;
    },
    prepare(token: unknown, clean: Cleaner) {
      if (!state || state.token !== token) return invalid();
      if (state.kind === "preview") return transferOk(state);
      const text = decode(state);
      if (text === undefined) { clear(); return transferFail("invalid_export", "Файл не является однозначным JSON."); }
      const parsed = prepareImport(text, clean, hash, validLiveShot);
      if (!parsed.ok) { clear(); return parsed; }
      state = { kind: "preview", token: state.token, ...parsed.value };
      keep();
      return transferOk(state);
    },
  };
}
