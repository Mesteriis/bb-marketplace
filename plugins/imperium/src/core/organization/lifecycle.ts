// Жизненный цикл ревизии `draft → validated → published → archived` (schema.md §1, R27) и архивация профиля (R07).
// Опубликованная ревизия неизменяема; активная попытка держит пин (`RevisionPin`) на свою ревизию (A77).
import { stepMachine, type TransitionTable } from "../domain/machine.ts";
import { type AgentProfile, type OrgResult, orgFail, orgOk } from "./profile.ts";
import type { AgentProfileRevision } from "./revision.ts";

export const REVISION_STATES = ["draft", "validated", "published", "archived"] as const;
export type RevisionState = (typeof REVISION_STATES)[number];

export const REVISION_TRANSITIONS: TransitionTable<RevisionState> = {
  draft: ["validated", "archived"],
  validated: ["draft", "published", "archived"],
  published: ["archived"],
  archived: [],
};

/** Переход состояния ревизии. Любой переход вне таблицы — `transition_denied`. */
export function transitionRevision(from: RevisionState, to: RevisionState): OrgResult<{ from: RevisionState; to: RevisionState }> {
  const r = stepMachine("состояние ревизии", REVISION_STATES, REVISION_TRANSITIONS, from, to);
  return r.ok ? orgOk(r.value) : orgFail("transition_denied", r.error.message);
}

/** Пин попытки на опубликованную ревизию: id, номер и хэш содержимого. Не меняется при публикации следующих ревизий. */
export interface RevisionPin {
  readonly profile_id: string;
  readonly profile_revision_id: string;
  readonly rev_no: number;
  readonly content_hash: string | null;
}

export function pinRevision(revision: AgentProfileRevision): RevisionPin {
  return {
    profile_id: revision.profile_id,
    profile_revision_id: revision.id,
    rev_no: revision.rev_no,
    content_hash: revision.content_hash,
  };
}

/** Архивация: новые назначения запрещены, история и старые попытки сохраняются. Повторная архивация безвредна. */
export function archiveProfile(profile: AgentProfile): AgentProfile {
  return { ...profile, archived: true };
}

/** Ревизии, выпущенные публикацией или прочитанные из хранилища (`restoreRevision`); объекты заморожены. */
const released = new WeakSet<object>();

export function markReleased<T extends object>(frozen: T): T {
  released.add(frozen);
  return frozen;
}

export const isReleased = (revision: object): boolean => released.has(revision);

/** Ревизия этого профиля, действительно опубликованная: не собранная вручную и не архивная. */
function publishedOf(profile: AgentProfile, revision: AgentProfileRevision): OrgResult<true> {
  if (revision.profile_id !== profile.id) return orgFail("profile_mismatch", "Ревизия принадлежит другому профилю.");
  if (revision.state !== "published" || !isReleased(revision)) return orgFail("revision_not_published", "Назначается только опубликованная ревизия.");
  return orgOk(true);
}

const notCurrent = () => orgFail("revision_not_current", "Ревизия не является действующей для профиля.");

/**
 * Записывает публикацию в профиль: ревизия обязана заменять действующую. Без этой записи ревизия не назначается и не
 * служит базой следующей публикации; из двух кандидатов на одну замену записывается только первый.
 */
export function recordPublished(profile: AgentProfile, revision: AgentProfileRevision): OrgResult<AgentProfile> {
  const own = publishedOf(profile, revision);
  if (!own.ok) return own;
  if (revision.supersedes_rev !== profile.current_published_rev) return notCurrent();
  return orgOk({ ...profile, current_published_rev: revision.id });
}

/** Назначение действующей опубликованной ревизии профилю. Архивный профиль, прежняя и неопубликованная отклоняются. */
export function assignRevision(profile: AgentProfile, revision: AgentProfileRevision): OrgResult<RevisionPin> {
  if (profile.archived) return orgFail("profile_archived", "Профиль в архиве: новые назначения запрещены.");
  const own = publishedOf(profile, revision);
  if (!own.ok) return own;
  if (profile.current_published_rev !== revision.id) return notCurrent();
  return orgOk({ ...pinRevision(revision), profile_id: profile.id });
}

/** Чтение ревизии по пину из хранилища. Архивация профиля на чтение не влияет. */
export function readPinned(pin: RevisionPin, revisions: readonly AgentProfileRevision[]): OrgResult<AgentProfileRevision> {
  const found = revisions.find((r) => r.id === pin.profile_revision_id && r.profile_id === pin.profile_id);
  return found ? orgOk(found) : orgFail("not_found", "Ревизия по пину не найдена.");
}
