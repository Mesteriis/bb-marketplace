import type { z } from "zod";
import { DOCUMENT_FIELD, DOCUMENT_FIELDS, DOCUMENT_GROUPS, HIDDEN_TRANSFER_CODE, TransferField, portableCode, transferIdentifier, type TransferDoc } from "../../domain/transfer-fields.ts";
import { mapTransferStrings } from "../../domain/transfer-strings.ts";
import { sha256Hex } from "../hash-chain.ts";
import type { Cleaner } from "../sanitizer.ts";

const HOME_PATH = /(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/]|~[\\/])[^\r\n"'`<>;,]*/gu;
const USER_INFO = /(?:\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu;
const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}.-]{1,253}\.[\p{L}]{2,63}/gu;
const BEARER = /\bBearer\s+[^\s,;"'<>]+/giu;
const PEM_PUBLIC = /-----BEGIN (?:[A-Z]+ )?PUBLIC KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )?PUBLIC KEY-----|$)/gu;
const KEY = /(?:\b(?:ssh-(?:rsa|ed25519)|ecdsa-sha2-nistp(?:256|384|521))\s+[A-Za-z0-9+/=]+|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|AKIA)[A-Za-z0-9_-]{8,})/gu;
const NAMED_CREDENTIAL = /(?:login|user[ _-]?name|password|passwd|secret|логин|пароль|учётная запись)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;,]+)/giu;

export function portableIdentifier(value: string): string {
  return transferIdentifier.safeParse(value).data ?? "id-" + sha256Hex(value);
}

export function portableText(clean: Cleaner, input: string): string {
  // Строка с целым документом JSON не является свободным текстом. Известные тела читаются отдельно.
  const text = input.trim();
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const inner: unknown = JSON.parse(text);
      if (typeof inner === "object" && inner !== null) return "[вложенный документ исключён]";
    } catch { /* Обычный текст с фигурными скобками. */ }
  }
  const addresses = input.includes("@") ? input.replace(USER_INFO, "[адрес удалён]").replace(EMAIL, "[почта удалена]") : input;
  return clean.text(addresses.replace(HOME_PATH, "[путь удалён]").replace(BEARER, "[токен удалён]").replace(PEM_PUBLIC, "[ключ удалён]").replace(KEY, "[ключ удалён]")
    .replace(NAMED_CREDENTIAL, "[учётные данные удалены]"));
}

export function codeForExport(value: string): string {
  return portableCode.safeParse(value).data ?? HIDDEN_TRANSFER_CODE;
}

export function cleanExportStrings<T>(clean: Cleaner, data: T): T {
  const checked = new Map<string, string>();
  return mapTransferStrings(data, (value, kind) => {
    if (kind === "binary") return value;
    let safe = checked.get(value);
    if (safe === undefined) {
      safe = portableText(clean, value);
      checked.set(value, safe);
    }
    if (kind === "text") return safe;
    if (kind === "code") return safe === value ? codeForExport(value) : HIDDEN_TRANSFER_CODE;
    if (kind === "identifier") return safe === value ? value : "id-" + sha256Hex(value);
    if (safe !== value) throw new Error("Служебное значение экспорта не прошло очистку.");
    return value;
  });
}

type Path = TransferDoc[number]["path"];
type FieldName = TransferDoc[number]["name"];

function addField(out: TransferDoc, path: Path, name: FieldName, value: unknown): void {
  const kind = DOCUMENT_FIELDS[name];
  let safe = value;
  if (typeof value === "string" && kind === "identifier") safe = portableIdentifier(value);
  if (typeof value === "string" && kind === "code") safe = codeForExport(value);
  const checked = TransferField.safeParse({ path, name, value: safe });
  if (checked.success) out.push(checked.data);
}

const ITEM_FIELD: Readonly<Partial<Record<z.infer<typeof DOCUMENT_GROUPS>, FieldName>>> = {
  checks: "command", scenarios: "scenario", scope: "condition", exclusions: "condition", acceptance: "condition",
  covers: "id", selections: "id", affected: "id", after: "key", permissions: "action", builtins: "builtin", bridge: "bridgeTool",
};

function collect(out: TransferDoc, path: Path, raw: unknown): void {
  if (raw === null || typeof raw !== "object" || path.length >= 12) return;
  if (Array.isArray(raw)) {
    const group = path.at(-1);
    const field = typeof group === "string" ? ITEM_FIELD[group] : undefined;
    raw.forEach((value, i) => {
      if (field && typeof value === "string") addField(out, [...path, i], field, value);
      else collect(out, [...path, i], value);
    });
    return;
  }
  for (const [key, value] of Object.entries(raw)) {
    const field = DOCUMENT_FIELD.safeParse(key);
    const group = DOCUMENT_GROUPS.safeParse(key);
    if (field.success) addField(out, path, field.data, value);
    if (group.success) collect(out, [...path, group.data], value);
  }
}

export function portableDocument(stored: string, root: Path = []): TransferDoc {
  const fields: TransferDoc = [];
  collect(fields, root, JSON.parse(stored));
  return fields;
}
