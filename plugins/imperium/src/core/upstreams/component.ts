// Реестр поглощённого компонента (P8-05, `upstream_component`, data-schema §8, donors.md §4). Чистый модуль ядра:
// отказы — только коды, русский текст даёт транспорт (ADR-0007 §3, п. 7).
import type { EntityRef } from "../storage/hash-chain.ts";
import { appendEvent, type EventInput } from "../storage/journal.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { cleanerOf } from "../storage/sanitizer.ts";

export const VARIANTS = ["builtin", "fork", "mechanism", "clean_room"] as const;
export type Variant = (typeof VARIANTS)[number];

/** Лицензии, под которыми код донора переносится с уведомлением (donors.md §1). Всё прочее — только clean_room. */
export const TRANSFERABLE_LICENSES: readonly string[] = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD"];

export type UpstreamCode =
  | "upstream_invalid" | "upstream_component_exists" | "upstream_component_not_found" | "upstream_candidate_not_found"
  | "upstream_decision_exists" | "upstream_decision_not_found" | "upstream_license_required" | "upstream_clean_room_port"
  | "upstream_port_requires_command" | "upstream_owner_only";

export type UpstreamResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code: UpstreamCode; readonly field?: string } };

export const upstreamOk = <T>(value: T): UpstreamResult<T> => ({ ok: true, value });
export const upstreamFail = (code: UpstreamCode, field?: string): UpstreamResult<never> => ({
  ok: false, error: field === undefined ? { code } : { code, field },
});

export interface EventMeta {
  readonly id: string;
  readonly originNodeId: string;
  readonly correlationId: string;
}

/**
 * Кто и когда пишет. `journal: "command"` — запись идёт внутри обработчика операции, и событие той же транзакции
 * пишет `execute`; иначе событие пишет сама функция (ADR-0003 §10, D345).
 */
export interface Write {
  readonly at: number;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly journal: "command" | EventMeta;
}

export interface ComponentInput {
  readonly id: string;
  readonly sourceUrl: string;
  readonly subdir: string;
  readonly baselineCommit: string;
  readonly license: { readonly spdx: string; readonly fileHash: string } | null;
  readonly importedPaths: readonly string[];
  readonly variant: Variant;
  readonly localPatchesRef: string | null;
}

export const journalEvent = (write: Write, journal: EventMeta, action: string, entityRefs: readonly EntityRef[], payload: unknown): EventInput => ({
  id: journal.id, originNodeId: journal.originNodeId, correlationId: journal.correlationId, sourceTs: write.at, receivedTs: write.at,
  confidence: "observed", actor: { ...write.actor }, action, entityRefs, result: "ok", payload,
});

const blank = (value: unknown): boolean => typeof value !== "string" || value.trim() === "";
const HEX_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const HEX_HASH = /^[0-9a-f]{64}$/;
// Только https без имени пользователя и локальная копия: `ext::`, `ssh` и ключи git сюда не проходят.
const SOURCE_URL = /^(?:https:\/\/[^\s/?#@]+(?:\/\S*)?|file:\/\/\/\S+|\/\S+)$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const BAD_SEGMENT = /[\\:\u0000-\u001f\u007f]/;

export const isCommit = (value: unknown): boolean => typeof value === "string" && HEX_COMMIT.test(value);
export const isSourceUrl = (value: unknown): boolean => typeof value === "string" && SOURCE_URL.test(value) && !CONTROL.test(value);

/** Относительный путь внутри репозитория: без `..`, без ведущих `/` и `-`, без магии pathspec. */
export function isRelativePath(value: unknown): boolean {
  if (typeof value !== "string" || value.startsWith("-")) return false;
  return value.split("/").every((s) => s !== "" && s !== "." && s !== ".." && !BAD_SEGMENT.test(s));
}

export const isSubdir = (value: unknown): boolean => value === "." || isRelativePath(value);

function validLicense(license: unknown): boolean {
  if (license === null) return true;
  const value = license as { spdx?: unknown; fileHash?: unknown } | undefined;
  return !blank(value?.spdx) && typeof value?.fileHash === "string" && HEX_HASH.test(value.fileHash);
}

const FIELDS: ReadonlyArray<readonly [keyof ComponentInput, (value: unknown) => boolean]> = [
  ["id", (v) => !blank(v)],
  ["sourceUrl", isSourceUrl],
  ["subdir", isSubdir],
  ["baselineCommit", isCommit],
  ["license", validLicense],
  ["importedPaths", (v) => Array.isArray(v) && v.every(isRelativePath)],
  ["variant", (v) => (VARIANTS as readonly unknown[]).includes(v)],
  ["localPatchesRef", (v) => v === null || isRelativePath(v)],
];

/**
 * Проверка записи реестра. Без файла переносимой лицензии компонент становится `clean_room`, а перенесённых путей у него
 * быть не может (проверка (4) карточки, R22-04).
 */
export function checkComponent(input: ComponentInput): UpstreamResult<ComponentInput> {
  const bad = FIELDS.find(([field, valid]) => !valid(input[field]));
  if (bad !== undefined) return upstreamFail("upstream_invalid", bad[0]);
  const cleared = input.license !== null && TRANSFERABLE_LICENSES.includes(input.license.spdx);
  if (input.importedPaths.length > 0) {
    if (!cleared) return upstreamFail("upstream_license_required", "importedPaths");
    if (input.variant === "clean_room") return upstreamFail("upstream_invalid", "importedPaths");
  }
  return upstreamOk(cleared ? input : { ...input, variant: "clean_room" });
}

interface Row {
  id: string;
  source_url: string;
  subdir: string;
  baseline_commit: string;
  license_spdx: string | null;
  license_file_hash: string | null;
  imported_paths_json: string;
  variant: Variant;
  local_patches_ref: string | null;
}

export function readComponent(reader: SqlReader, id: string): ComponentInput | null {
  const row = reader.get<Row>(
    "SELECT id, source_url, subdir, baseline_commit, license_spdx, license_file_hash, imported_paths_json, variant, local_patches_ref FROM upstream_component WHERE id = ?",
    [id],
  );
  if (row === undefined) return null;
  const license = row.license_spdx === null || row.license_file_hash === null ? null : { spdx: row.license_spdx, fileHash: row.license_file_hash };
  return {
    id: row.id, sourceUrl: row.source_url, subdir: row.subdir, baselineCommit: row.baseline_commit, license,
    importedPaths: JSON.parse(row.imported_paths_json) as string[], variant: row.variant, localPatchesRef: row.local_patches_ref,
  };
}

export function registerComponent(tx: Tx, input: ComponentInput, write: Write): UpstreamResult<{ variant: Variant; ref: EntityRef }> {
  const checked = checkComponent(input);
  if (!checked.ok) return checked;
  const c = checked.value;
  if (readComponent(tx, c.id) !== null) return upstreamFail("upstream_component_exists");
  // Адрес и пути — идентификаторы: значение в них не переписывается, а отклоняется (P7-08b).
  cleanerOf(tx)?.guard(c);
  tx.run(
    "INSERT INTO upstream_component (id, source_url, subdir, baseline_commit, license_spdx, license_file_hash, imported_paths_json, variant, local_patches_ref, rev, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
    [c.id, c.sourceUrl, c.subdir, c.baselineCommit, c.license?.spdx ?? null, c.license?.fileHash ?? null, JSON.stringify(c.importedPaths),
      c.variant, c.localPatchesRef, write.at, write.at, write.actor.id],
  );
  const ref = { type: "upstream_component", id: c.id, rev: 1 };
  if (write.journal !== "command") {
    appendEvent(tx, journalEvent(write, write.journal, "upstream.component.register", [ref], { component_id: c.id, variant: c.variant }));
  }
  return upstreamOk({ variant: c.variant, ref });
}
