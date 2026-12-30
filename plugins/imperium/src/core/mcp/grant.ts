// P6A-05, пункт (3): решение по праву. Чистая функция, ничего не пишет (отметку ставит lifecycle.ts). Права
// отбираются по ревизии, привязке и имени; право с недопустимым видом, режимом или без закрепления — `grant_invalid`
// ещё до таблицы. Далее таблица из восьми строк по точной четвёрке «ревизия, привязка, вид, имя»; порядок — как в строках.
import type { BindingSnapshot } from "./schema-snapshot.ts";

export type GrantCode =
  | "grant_missing" | "grant_ambiguous" | "grant_denied" | "grant_stale" | "grant_expired" | "mcp_unavailable" | "grant_invalid";

export interface GrantRow {
  readonly id: string;
  readonly profile_revision_id: string;
  readonly binding_id: string;
  readonly kind: string;
  readonly name: string;
  readonly schema_hash: string | null;
  readonly mode: string;
  readonly expires_at: number | null;
}

export interface GrantRequest {
  readonly profile_revision_id: string;
  readonly binding_id: string;
  readonly kind: string;
  readonly name: string;
}

export type GrantResult = { readonly allowed: true; readonly mode: "auto" | "ask" } | { readonly allowed: false; readonly code: GrantCode };

export interface DecideInput {
  readonly request: GrantRequest;
  /** Права, которые вернул запрос к хранилищу (здесь — по ревизии, привязке и имени; вид проверяет таблица). */
  readonly rows: readonly GrantRow[];
  /** Права, у которых есть отметка в `tool_grant_stale`. */
  readonly stale_ids: ReadonlySet<string>;
  readonly now: number;
  readonly snapshot: BindingSnapshot | null;
}

const KINDS: readonly string[] = ["tool", "resource", "resource_template", "prompt"];
const MODES: readonly string[] = ["auto", "ask", "deny"];

const deny = (code: GrantCode): GrantResult => ({ allowed: false, code });

/** Право с видом или режимом вне перечня, либо без закрепления, не разбирается. */
const invalidRow = (r: GrantRow): boolean =>
  !KINDS.includes(r.kind) || !MODES.includes(r.mode) || typeof r.schema_hash !== "string" || r.schema_hash === ""
  || (r.expires_at !== null && !Number.isFinite(r.expires_at));

const sameQuad = (r: GrantRow, q: GrantRequest): boolean =>
  r.profile_revision_id === q.profile_revision_id && r.binding_id === q.binding_id && r.kind === q.kind && r.name === q.name;

export function decideGrant(input: DecideInput): GrantResult {
  if (!Number.isFinite(input.now)) return deny("grant_invalid");
  const { request: q } = input;
  const candidates = input.rows.filter((r) => r.profile_revision_id === q.profile_revision_id && r.binding_id === q.binding_id && r.name === q.name);
  if (candidates.some(invalidRow)) return deny("grant_invalid");
  return table(candidates.filter((r) => sameQuad(r, q)), input);
}

/** Строки 1–8 таблицы; `rows` — права по точной четвёрке. */
function table(rows: readonly GrantRow[], input: DecideInput): GrantResult {
  if (rows.length === 0) return deny("grant_missing");
  if (rows.length > 1) return deny("grant_ambiguous");
  const [g] = rows as [GrantRow];
  if (g.mode === "deny") return deny("grant_denied");
  if (input.stale_ids.has(g.id)) return deny("grant_stale");
  if (g.expires_at !== null && input.now >= g.expires_at) return deny("grant_expired");
  return snapshotCheck(g, input.snapshot);
}

/** Строки 6–8: снимок должен быть достоверным и полным; объект — тот же вид и имя, хэш — тот же. */
function snapshotCheck(g: GrantRow, snap: BindingSnapshot | null): GrantResult {
  if (snap === null || snap.status !== "full" || snap.binding_id !== g.binding_id) return deny("mcp_unavailable");
  const object = snap.objects.find((o) => o.kind === g.kind && o.name === g.name);
  if (object === undefined || object.schema_hash !== g.schema_hash) return deny("grant_stale");
  return { allowed: true, mode: g.mode as "auto" | "ask" };
}

// T1336-r1 (6а): запись права — только командой; негодная строка не пишется (grant_invalid), строк 0.
import type { WriteContext } from "./connection.ts";

export interface GrantStore {
  insert(row: GrantRow): void;
}

export type GrantWriteResult =
  | { readonly ok: true; readonly value: GrantRow }
  | { readonly ok: false; readonly error: { readonly code: "mcp_write_requires_command" | "grant_invalid"; readonly params: Readonly<Record<string, string>>; readonly message: string } };

const present = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";

/** Писать можно строку с непустыми идентификаторами и годными полями; `null` и отсутствие строки — отказ, не исключение. */
const writable = (row: GrantRow | null | undefined): boolean =>
  typeof row === "object" && row !== null
  && [row.id, row.profile_revision_id, row.binding_id, row.name].every(present) && !invalidRow(row);

export function writeGrant(row: GrantRow, store: GrantStore, write: WriteContext): GrantWriteResult {
  if (write.journal !== "command") {
    return { ok: false, error: { code: "mcp_write_requires_command", params: {}, message: "Запись права возможна только командой каталога." } };
  }
  if (!writable(row)) {
    return { ok: false, error: { code: "grant_invalid", params: {}, message: "Право не прошло проверку полей и закрепления." } };
  }
  store.insert(row);
  return { ok: true, value: row };
}
