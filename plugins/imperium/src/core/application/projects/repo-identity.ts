// P3B-09 (5), (6): идентичность репозитория и якорь проекта. Отпечаток считает ядро, а не адаптер: по корневым коммитам,
// адрес в него не входит (D369).
import { sha256Hex } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export type ObjectFormat = "sha1" | "sha256";
const ID_LENGTH: Readonly<Record<ObjectFormat, number>> = { sha1: 40, sha256: 64 };
const HEX = /^[0-9a-fA-F]+$/;

export function isCommitId(format: ObjectFormat, id: unknown): id is string {
  return Object.hasOwn(ID_LENGTH, format) && typeof id === "string" && id.length === ID_LENGTH[format] && HEX.test(id);
}

/** 64 шестнадцатеричных знака либо `undefined`: корней нет или идентификатор не той длины. */
export function repoIdentity(format: ObjectFormat, roots: readonly string[]): string | undefined {
  if (roots.length === 0 || !roots.every((root) => isCommitId(format, root))) return undefined;
  // Корень, названный дважды или в другом регистре, — тот же корень.
  const lines = ["imperium-repo-identity-v1", format, ...[...new Set(roots.map((root) => root.toLowerCase()))].sort()];
  return sha256Hex(lines.map((line) => `${line}\n`).join(""));
}

/** Якорь проекта — отпечаток и опорный коммит первой привязки; каждая строка проекта повторяет ту же пару. */
export interface Anchor {
  readonly identity: string;
  readonly base: string;
}

/** Единственная непустая пара всех строк привязок проекта в любом состоянии; иначе якоря нет. «Первая» строка не выбирается. */
export function readAnchor(reader: SqlReader, projectId: string): Anchor | undefined {
  const [pair, second] = reader.all<{ identity: string | null; base: string | null }>(
    "SELECT DISTINCT repo_identity_hash AS identity, base_commit AS base FROM project_binding WHERE project_id = ? LIMIT 2",
    [projectId],
  );
  if (second !== undefined || !pair?.identity || !pair.base) return undefined;
  return { identity: pair.identity, base: pair.base };
}
