// P3B-15: пределы состава и настройка пуска — ключи `meta` и их чтения (решения D671, D820, D870). Негодное сохранённое
// значение умолчанием не подменяется: предел отказывает, режим отдаётся как есть (пуск отклоняет его сам), списки читаются
// пустыми. Для панели `readTeamLimits` называет каждое негодное значение.
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { putMetaValue } from "../assurance/setup.ts";
import { reject } from "../ops/codes.ts";
import { IDEAS_BINDING } from "../projects/ideas.ts";
import { ATTESTABLE_PROVIDERS, canAttestProvider, type AttestableProvider } from "../../domain/executor-providers.ts";
import { MAX_TEAM_LIMIT, TEAM_CAPACITY } from "../../domain/team-capacity.ts";

export const SETTING_KEYS = {
  executors: TEAM_CAPACITY.executors.key,
  reviewers: TEAM_CAPACITY.reviewers.key,
  permissionMode: "launch.permission_mode",
  allowedProjects: "launch.allowed_projects",
  attestedProviders: "launch.attested_providers",
} as const;
export type Setting = keyof typeof SETTING_KEYS;
export type TeamRole = "executors" | "reviewers";

export const MAX_LIMIT = MAX_TEAM_LIMIT;
/** Режимы разрешений исполнителя — литералы SDK; первый — значение по умолчанию и наименьший доступ. */
export const PERMISSION_MODES = ["accept-edits", "auto", "full"] as const;
/** Допуск по умолчанию, пока владелец не сохранил перечень. */
const DEFAULT_ATTESTED_PROVIDERS = ["claude-code", "codex"] as const satisfies readonly AttestableProvider[];
export const MAX_ALLOWED_PROJECTS = 16;
export const MAX_PROJECT_ID = 200;

/** Прочитанное значение: `valid = false` — в базе лежит то, что эта версия не писала. */
export interface Stored<T> {
  readonly value: T;
  readonly valid: boolean;
}

/** Текст настройки; `undefined` — ключа нет; `null` — значение не типа text: эта версия такого не писала. */
function rawOf(reader: SqlReader, setting: Setting): string | null | undefined {
  const row = reader.get<{ value: unknown }>("SELECT value FROM meta WHERE key = ?", [SETTING_KEYS[setting]]);
  if (row === undefined) return undefined;
  return typeof row.value === "string" ? row.value : null;
}

/** Сохранялась ли настройка: без ключа чтения отдают значение по умолчанию. */
export const isStored = (reader: SqlReader, setting: Setting): boolean => rawOf(reader, setting) !== undefined;

const LIMIT = new RegExp(`^[1-${MAX_LIMIT}]$`);

export function storedLimit(reader: SqlReader, role: TeamRole): Stored<number | null> {
  const raw = rawOf(reader, role);
  if (raw === undefined) return { value: TEAM_CAPACITY[role].defaultLimit, valid: true };
  return raw !== null && LIMIT.test(raw) ? { value: Number(raw), valid: true } : { value: null, valid: false };
}

export function storedPermissionMode(reader: SqlReader): Stored<string> {
  const raw = rawOf(reader, "permissionMode");
  // Нетекстовое значение показать нечем: пустая строка режимом не является, и пуск его отклонит.
  const value = raw === undefined ? PERMISSION_MODES[0] : (raw ?? "");
  return { value, valid: (PERMISSION_MODES as readonly string[]).includes(value) };
}

/** JSON-массив строк без повторов, каждая проходит `item`; всё иное — `undefined`. */
function stringList(raw: string, item: (value: string) => boolean): string[] | undefined {
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(list) || !list.every((value): value is string => typeof value === "string" && item(value))) return undefined;
  return new Set(list).size === list.length ? [...list].sort() : undefined;
}

/** `unsaved` — значение, пока настройку не сохраняли (D1181); сохранённое, в том числе пустой список, им не подменяется. */
function storedList(
  reader: SqlReader, setting: Setting, item: (value: string) => boolean, max: number, unsaved: () => readonly string[],
): Stored<readonly string[]> {
  const raw = rawOf(reader, setting);
  if (raw === undefined) return { value: unsaved(), valid: true };
  const list = raw === null ? undefined : stringList(raw, item);
  return list !== undefined && list.length <= max ? { value: list, valid: true } : { value: [], valid: false };
}

/** Все проекты BB с действующей привязкой, по возрастанию. */
const boundProjects = (reader: SqlReader): string[] =>
  reader.all<{ id: string }>("SELECT DISTINCT bb_project_id AS id FROM project_binding WHERE state = 'active' ORDER BY bb_project_id").map((row) => row.id);

export const storedAllowedProjects = (reader: SqlReader): Stored<readonly string[]> =>
  storedList(reader, "allowedProjects", (id) => id !== "" && id.length <= MAX_PROJECT_ID, MAX_ALLOWED_PROJECTS, () => boundProjects(reader));

export const storedAttestedProviders = (reader: SqlReader): Stored<readonly string[]> =>
  storedList(reader, "attestedProviders", canAttestProvider, ATTESTABLE_PROVIDERS.length, () => DEFAULT_ATTESTED_PROVIDERS);

function limitOf(reader: SqlReader, role: TeamRole): number {
  return storedLimit(reader, role).value ?? reject("team_limits_invalid", { limit: role });
}

/** Сколько исполнителей работает одновременно. Порча — отказ `team_limits_invalid`, а не умолчание (D870). */
export const executorLimit = (reader: SqlReader): number => limitOf(reader, "executors");
/** Сколько независимых проверок идёт одновременно. */
export const reviewerLimit = (reader: SqlReader): number => limitOf(reader, "reviewers");

export const launchPermissionMode = (reader: SqlReader): string => storedPermissionMode(reader).value;
/** Действующие привязки служебных «Идей»: их заводит сам владелец кнопкой «Новый проект», в списке настроек их нет. */
const ideasProjects = (reader: SqlReader): string[] =>
  reader.all<{ id: string }>(`SELECT DISTINCT b.bb_project_id AS id FROM project_binding b WHERE b.state = 'active' AND ${IDEAS_BINDING}`).map((row) => row.id);

/** Где разрешён пуск: выбор владельца и «Идеи». Порченый список не разрешает ничего. */
export function launchAllowedProjects(reader: SqlReader): readonly string[] {
  const { value, valid } = storedAllowedProjects(reader);
  return valid ? [...new Set([...value, ...ideasProjects(reader)])].sort() : [];
}

/**
 * Проект, который владелец создал решением «Нового проекта» или добавил окном «Добавить проект», попадает в сохранённый список: разработку в нём он подтвердил
 * тем же нажатием. Без сохранённого списка разрешены все привязки; порченый и полный не трогаются — пуск спросит владельца.
 */
export function allowCreatedProject(tx: Tx, bbProjectId: string, by: { readonly now: number; readonly actorId: string }): void {
  if (!isStored(tx, "allowedProjects")) return;
  const { value, valid } = storedAllowedProjects(tx);
  if (!valid || value.includes(bbProjectId) || value.length >= MAX_ALLOWED_PROJECTS) return;
  putMetaValue(tx, SETTING_KEYS.allowedProjects, JSON.stringify([...value, bbProjectId].sort()), by.now, by.actorId);
}

export const launchAttestedProviders = (reader: SqlReader): readonly string[] => storedAttestedProviders(reader).value;

export interface TeamLimits {
  /** `limit: null` — сохранённое значение негодно; `live` появится с P3D-10 и P7-14. */
  readonly executors: { readonly limit: number | null; readonly live: number | null };
  readonly reviewers: { readonly limit: number | null; readonly live: number | null };
  readonly launch: {
    readonly permissionMode: string;
    readonly allowedProjects: readonly string[];
    readonly attestedProviders: readonly string[];
  };
  /** Настройки, чьё сохранённое значение негодно. */
  readonly invalid: readonly Setting[];
}

/** Чтение для шапки. Право (`node.view`) проверяет вызывающий: идентификаторы проектов BB видит только панель (P3C-06). */
export function readTeamLimits(reader: SqlReader): TeamLimits {
  const all = {
    executors: storedLimit(reader, "executors"),
    reviewers: storedLimit(reader, "reviewers"),
    permissionMode: storedPermissionMode(reader),
    allowedProjects: storedAllowedProjects(reader),
    attestedProviders: storedAttestedProviders(reader),
  };
  return {
    executors: { limit: all.executors.value, live: null },
    reviewers: { limit: all.reviewers.value, live: null },
    launch: {
      permissionMode: all.permissionMode.value,
      allowedProjects: all.allowedProjects.value,
      attestedProviders: all.attestedProviders.value,
    },
    invalid: (Object.keys(all) as Setting[]).filter((setting) => !all[setting].valid),
  };
}
