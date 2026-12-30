// P6A-10b: роли, профили, ревизии и источники их сборки на переданной транзакции. Правил здесь нет — только строки.
// Обновления условные: меняют ровно одну строку с ожидаемым прежним значением либо ни одной, о чём говорит `false`.
import { canonicalJson } from "./hash-chain.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlParams, SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export const BUILTIN_ROLE_AUTHOR = "imperium";

export const isBuiltinRole = (reader: SqlReader, roleId: string): boolean =>
  reader.get("SELECT 1 FROM agent_role WHERE id = ? AND created_by = ?", [roleId, BUILTIN_ROLE_AUTHOR]) !== undefined;

export interface Stamp {
  readonly at: number;
  readonly by: string;
}

export interface RoleRow {
  readonly id: string;
  readonly name: string;
  readonly department: string;
  readonly permissions: readonly string[];
  readonly rev: number;
}

export interface ProfileRow {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly department: string;
  readonly archived: boolean;
  readonly current_published_rev: string | null;
  /** Ревизия записи профиля (`expected_rev` команд), не номер ревизии тела. */
  readonly rev: number;
}

export interface RevisionRow {
  readonly id: string;
  readonly profile_id: string;
  readonly rev_no: number;
  readonly state: string;
  readonly content_hash: string;
  readonly supersedes_rev: string | null;
  readonly body: unknown;
}

export interface RevisionSource {
  readonly revisionId: string;
  readonly roleId: string;
  readonly tools: readonly string[];
  readonly hostId: string;
  /** Модель, которую выбрал владелец: с ней сверяется тело черновика (T1494-rev). */
  readonly model: { readonly provider_id: string; readonly model_id: string };
}

const one = (tx: Tx, sql: string, params: SqlParams): boolean => tx.run(sql, params).changes === 1;

type StoredRole = Omit<RoleRow, "permissions"> & { readonly permissions_json: string };
const ROLE = "SELECT id, name, department, permissions_json, rev FROM agent_role";
const roleOf = ({ permissions_json, ...row }: StoredRole): RoleRow => ({ ...row, permissions: JSON.parse(permissions_json) as string[] });

export function readRole(reader: SqlReader, id: string): RoleRow | undefined {
  const row = reader.get<StoredRole>(`${ROLE} WHERE id = ?`, [id]);
  return row === undefined ? undefined : roleOf(row);
}

export function readRolesById(reader: SqlReader, ids: readonly string[]): ReadonlyMap<string, RoleRow> {
  if (ids.length === 0) return new Map();
  const rows = reader.all<StoredRole>(`${ROLE} WHERE id IN (SELECT value FROM json_each(?))`, [JSON.stringify(ids)]);
  return new Map(rows.map((row) => [row.id, roleOf(row)]));
}

/** По имени, затем по идентификатору. */
export const listRoles = (reader: SqlReader): RoleRow[] => reader.all<StoredRole>(`${ROLE} ORDER BY name, id`).map(roleOf);

export const roleKeyTaken = (reader: SqlReader, nameKey: string): boolean =>
  reader.get("SELECT id FROM agent_role WHERE name_key = ?", [nameKey]) !== undefined;

/** `name` — уже очищенное имя: по нему же построен `nameKey`. */
export function insertRole(
  tx: Tx, role: { readonly id: string; readonly name: string; readonly nameKey: string; readonly department: string; readonly permissions: readonly string[] }, stamp: Stamp,
): void {
  tx.run(
    "INSERT INTO agent_role (id, name, name_key, department, permissions_json, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [role.id, role.name, role.nameKey, role.department, canonicalJson(role.permissions), stamp.at, stamp.at, stamp.by],
  );
}

export function readProfile(reader: SqlReader, id: string): ProfileRow | undefined {
  const row = reader.get<Omit<ProfileRow, "archived"> & { readonly archived: number }>(
    "SELECT id, name, slug, department, archived, current_published_rev, rev FROM agent_profile WHERE id = ?", [id],
  );
  return row === undefined ? undefined : { ...row, archived: row.archived !== 0 };
}

/** У профиля среза описание пустое. `name` — уже очищенное имя. */
export function insertProfile(tx: Tx, profile: { readonly id: string; readonly name: string; readonly slug: string; readonly department: string; readonly kind?: "assassin_specialist" }, stamp: Stamp): void {
  tx.run(
    "INSERT INTO agent_profile (id, name, slug, department, description, kind, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?)",
    [profile.id, profile.name, profile.slug, profile.department, profile.kind ?? "specialist", stamp.at, stamp.at, stamp.by],
  );
}

export const touchProfile = (tx: Tx, { id, fromRev }: { readonly id: string; readonly fromRev: number }, stamp: Stamp): boolean =>
  one(tx, "UPDATE agent_profile SET rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ?", [stamp.at, id, fromRev]);

export const publishProfile = (
  tx: Tx, to: { readonly id: string; readonly fromRev: number; readonly fromPublished: string | null; readonly revisionId: string }, stamp: Stamp,
): boolean => one(
  tx, "UPDATE agent_profile SET current_published_rev = ?, rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ? AND current_published_rev IS ?",
  [to.revisionId, stamp.at, to.id, to.fromRev, to.fromPublished],
);

const REVISION = "SELECT id, profile_id, rev_no, state, content_hash, supersedes_rev, body_json FROM agent_profile_revision";
type StoredRevision = Omit<RevisionRow, "body"> & { readonly body_json: string };

/** Нечитаемое тело — `undefined` в `body`: такая ревизия не сходится ни с чем. */
function revisionOf(row: StoredRevision | undefined): RevisionRow | undefined {
  if (row === undefined) return undefined;
  const { body_json, ...columns } = row;
  try {
    return { ...columns, body: JSON.parse(body_json) as unknown };
  } catch {
    return { ...columns, body: undefined };
  }
}

export const readRevision = (reader: SqlReader, id: string): RevisionRow | undefined =>
  revisionOf(reader.get<StoredRevision>(`${REVISION} WHERE id = ?`, [id]));

export const latestRevision = (reader: SqlReader, profileId: string): RevisionRow | undefined =>
  revisionOf(reader.get<StoredRevision>(`${REVISION} WHERE profile_id = ? ORDER BY rev_no DESC LIMIT 1`, [profileId]));

/** Тело входит в хэш: очистка его не переписывает, а отклоняет запись с известным значением (P7-08b). */
function bodyJson(tx: Tx, body: unknown): string {
  cleanerOf(tx)?.guard(body);
  return canonicalJson(body);
}

export function insertRevision(tx: Tx, revision: Omit<RevisionRow, "state">, stamp: Stamp): void {
  tx.run(
    "INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, supersedes_rev, body_json, created_at, updated_at, created_by) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)",
    [revision.id, revision.profile_id, revision.rev_no, revision.content_hash, revision.supersedes_rev, bodyJson(tx, revision.body), stamp.at, stamp.at, stamp.by],
  );
}

export const replaceDraft = (
  tx: Tx, to: { readonly id: string; readonly profileId: string; readonly fromHash: string; readonly hash: string; readonly body: unknown }, stamp: Stamp,
): boolean => one(
  tx, "UPDATE agent_profile_revision SET content_hash = ?, body_json = ?, updated_at = ? WHERE id = ? AND profile_id = ? AND state = 'draft' AND content_hash = ?",
  [to.hash, bodyJson(tx, to.body), stamp.at, to.id, to.profileId, to.fromHash],
);

export const publishDraft = (
  tx: Tx, to: { readonly id: string; readonly profileId: string; readonly hash: string; readonly body: unknown }, stamp: Stamp,
): boolean => one(
  tx, "UPDATE agent_profile_revision SET state = 'published', body_json = ?, updated_at = ? WHERE id = ? AND profile_id = ? AND state = 'draft' AND content_hash = ?",
  [bodyJson(tx, to.body), stamp.at, to.id, to.profileId, to.hash],
);

export function readSource(reader: SqlReader, revisionId: string): RevisionSource | undefined {
  const row = reader.get<{ role_id: string; tools_json: string; host_id: string; provider_id: string; model_id: string }>(
    "SELECT role_id, tools_json, host_id, provider_id, model_id FROM agent_profile_revision_source WHERE revision_id = ?", [revisionId],
  );
  return row === undefined ? undefined : {
    revisionId, roleId: row.role_id, tools: JSON.parse(row.tools_json) as string[], hostId: row.host_id,
    model: { provider_id: row.provider_id, model_id: row.model_id },
  };
}

export function writeSource(tx: Tx, source: RevisionSource, stamp: Stamp): void {
  tx.run(
    `INSERT INTO agent_profile_revision_source (revision_id, role_id, tools_json, host_id, provider_id, model_id, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(revision_id) DO UPDATE SET role_id = excluded.role_id, tools_json = excluded.tools_json, host_id = excluded.host_id,
       provider_id = excluded.provider_id, model_id = excluded.model_id, updated_at = excluded.updated_at`,
    [source.revisionId, source.roleId, canonicalJson(source.tools), source.hostId, source.model.provider_id, source.model.model_id,
      stamp.at, stamp.at, stamp.by],
  );
}
