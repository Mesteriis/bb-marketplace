import { mapResourceNames, serverKey, type RoleSelection } from "../domain/role-resources.ts";
import { attemptRoleVersion, roleVersion, type AttemptRoleVersion, type RoleTexts, type RoleVersion, type RoleVersionBody } from "../domain/role-versions.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { readRole, readRolesById, type RoleRow } from "./profiles.ts";
import { parseStoredRoleSelection, readRoleSelection, roleResourcesKey } from "./role-resources.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const roleHead = (id: string) => "role-head:" + id;
const versionKey = (id: string, version: number) => "role-version:" + id + ":" + version;
export const attemptRoleKey = (id: string) => "attempt-role:" + id;
const readValue = (reader: SqlReader, key: string) => reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;
type Stamp = { readonly at: number; readonly by: string };

export const canonicalRoleSelection = ({ skills, servers }: RoleSelection): RoleSelection => ({
  skills: [...skills].sort(),
  servers: [...servers].sort((a, b) => serverKey(a).localeCompare(serverKey(b))),
});

export const withRoleHash = (body: RoleVersionBody): RoleVersion => ({ ...body, hash: sha256Hex(canonicalJson(body)) });

/** Старые роли имеют читаемую v1 до первого сохранения. Уже записанные снимки не заменяются текущим каталогом. */
export function readRoleVersion(reader: SqlReader, roleId: string, version?: number): RoleVersion | undefined {
  const head = readValue(reader, roleHead(roleId));
  if (head !== undefined) {
    const saved = readValue(reader, versionKey(roleId, version ?? Number(head)));
    if (saved !== undefined) return roleVersion.parse(JSON.parse(saved));
    if (version === undefined) throw Error("Нет снимка текущей версии роли");
    return undefined;
  }
  if (version !== undefined && version !== 1) return undefined;
  const role = readRole(reader, roleId);
  return role === undefined ? undefined : legacyRoleVersion(role, readRoleSelection(reader, roleId));
}

function legacyRoleVersion(role: RoleRow, selected: RoleSelection): RoleVersion {
  return withRoleHash({
    roleId: role.id, version: 1, name: role.name, department: role.department, permissions: [...role.permissions],
    duties: "", instructions: "", selected: canonicalRoleSelection(selected),
  });
}

function pinnedHistoricalVersion(pin: AttemptRoleVersion, values: ReadonlyMap<string, string>, roles: ReadonlyMap<string, RoleRow>) {
  const { roleId, version } = pin;
  if (values.has(roleHead(roleId))) {
    const saved = values.get(versionKey(roleId, version));
    return saved === undefined ? undefined : roleVersion.parse(JSON.parse(saved));
  }
  const role = roles.get(roleId);
  return role === undefined || version !== 1 ? undefined : legacyRoleVersion(role, parseStoredRoleSelection(values.get(roleResourcesKey(roleId))));
}

/** У старого закрепления набор средств может храниться только в соответствующей версии роли. */
export function readHistoricalRoleSelections(reader: SqlReader, pins: readonly AttemptRoleVersion[]): ReadonlyMap<AttemptRoleVersion, RoleSelection> {
  if (pins.length === 0) return new Map();
  const keys = new Set(pins.flatMap(({ roleId, version }) => [roleHead(roleId), versionKey(roleId, version), roleResourcesKey(roleId)]));
  const rows = reader.all<{ key: string; value: string }>("SELECT key, value FROM meta WHERE key IN (SELECT value FROM json_each(?))", [JSON.stringify([...keys])]);
  const values = new Map(rows.map(({ key, value }) => [key, value]));
  const roles = readRolesById(reader, pins.filter(({ roleId, version }) => version === 1 && !values.has(roleHead(roleId))).map(({ roleId }) => roleId));
  const selections = new Map<AttemptRoleVersion, RoleSelection>();
  for (const pin of pins) {
    const stored = pinnedHistoricalVersion(pin, values, roles);
    if (stored?.hash === pin.roleHash) selections.set(pin, stored.selected);
  }
  return selections;
}

export function readRoleVersions(reader: SqlReader, roleId: string): RoleVersion[] {
  const current = readRoleVersion(reader, roleId);
  if (current === undefined) return [];
  const prefix = versionKey(roleId, 0).slice(0, -1);
  const rows = reader.all<{ value: string }>("SELECT value FROM meta WHERE substr(key, 1, ?) = ?", [prefix.length, prefix]);
  if (rows.length === 0) return [current];
  return rows.map(({ value }) => roleVersion.parse(JSON.parse(value)))
    .filter((snapshot) => snapshot.roleId === roleId && snapshot.version <= current.version)
    .sort((a, b) => b.version - a.version);
}

function insert(tx: Tx, key: string, value: string, { at, by }: Stamp): void {
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?)", [key, value, at, at, by]);
}

function project(tx: Tx, snapshot: RoleVersion, { at, by }: Stamp): void {
  for (const [key, value] of [
    [roleHead(snapshot.roleId), String(snapshot.version)], [roleResourcesKey(snapshot.roleId), JSON.stringify(snapshot.selected)],
  ] as const) {
    tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      [key, value, at, at, by]);
  }
}

export function createRoleVersion(tx: Tx, body: RoleVersionBody, by: Stamp): RoleVersion {
  const snapshot = withRoleHash(body);
  insert(tx, versionKey(body.roleId, body.version), JSON.stringify(snapshot), by);
  project(tx, snapshot, by);
  return snapshot;
}

export function saveRoleVersion(
  tx: Tx, previous: RoleVersion, edit: RoleTexts & Pick<RoleVersion, "selected" | "strict" | "builtins" | "bridge" | "toolsetOrigin">, by: Stamp,
): RoleVersion {
  const old = { duties: previous.duties, instructions: previous.instructions, selected: previous.selected };
  const toolset = { strict: previous.strict, builtins: previous.builtins, bridge: previous.bridge, toolsetOrigin: previous.toolsetOrigin };
  if (canonicalJson({ ...old, ...toolset }) === canonicalJson({ ...toolset, ...edit })) return previous;
  const { hash: _hash, ...body } = previous;
  if (readValue(tx, roleHead(previous.roleId)) === undefined) {
    const clean = cleanerOf(tx);
    const selected = mapResourceNames(previous.selected, (text) => clean?.text(text) ?? text);
    const first = withRoleHash({ ...body, selected });
    insert(tx, versionKey(previous.roleId, 1), JSON.stringify(first), by);
  }
  return createRoleVersion(tx, { ...body, ...edit, version: previous.version + 1 }, by);
}

export function writeAttemptRoleVersion(tx: Tx, attemptId: string, pinned: AttemptRoleVersion, by: Stamp): void {
  insert(tx, attemptRoleKey(attemptId), JSON.stringify(pinned), by);
}

export function readAttemptRoleVersion(reader: SqlReader, attemptId: string): AttemptRoleVersion | undefined {
  const saved = readValue(reader, attemptRoleKey(attemptId));
  return saved === undefined ? undefined : parseAttemptRoleVersion(saved);
}

export function parseAttemptRoleVersion(saved: string): AttemptRoleVersion {
  return attemptRoleVersion.parse(JSON.parse(saved));
}
