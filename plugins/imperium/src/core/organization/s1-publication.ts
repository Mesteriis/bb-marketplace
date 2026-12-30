// Публикация ревизии среза (P6A-10b (9), (10)): сверка черновика с источником сборки и расширение прав от действующей
// ревизии. Записей здесь нет. Решение владельца проверяет и подаёт вызывающий: сюда приходит только его идентификатор.
import { canonicalJson } from "../storage/hash-chain.ts";
import type { NodeModelCatalog } from "./model-policy.ts";
import type { AgentProfile } from "./profile.ts";
import { publishRevision, restoreRevision, validateDraft, widenedRights, type AgentProfileRevision } from "./revision.ts";
import { buildS1Revision, type S1Input } from "./s1-revision.ts";

/** Строка черновика: колонки и тело из хранилища. */
export interface StoredDraft {
  readonly id: string;
  readonly profile_id: string;
  readonly rev_no: number;
  readonly supersedes_rev: string | null;
  readonly content_hash: string;
  readonly body: unknown;
}

type Source = Pick<S1Input, "role" | "tools" | "hostId" | "nodeId" | "model">;

/**
 * Тело равно собранному из источника — целиком, включая модель и поля вне прав, — и хэш колонки равен хэшу сборки. Модель
 * берётся из источника: подмена на модель действующей ревизии расширением не видна (T1494-rev).
 */
export function matchesSource(stored: StoredDraft, source: Source): boolean {
  const body = stored.body as Partial<AgentProfileRevision> | undefined;
  if (typeof body?.created_at !== "string" || typeof body.created_by !== "string") return false;
  const rebuilt = buildS1Revision({
    ...source,
    meta: {
      id: stored.id, profile_id: stored.profile_id, rev_no: stored.rev_no, supersedes_rev: stored.supersedes_rev,
      created_at: body.created_at, created_by: body.created_by,
    },
  });
  return canonicalJson(body) === canonicalJson(rebuilt) && stored.content_hash === rebuilt.content_hash;
}

export type Appraisal =
  | { readonly ok: false; readonly code: "revision_mismatch" }
  | { readonly ok: false; readonly code: "validation_failed"; readonly paths: readonly string[] }
  | {
    readonly ok: true;
    /** Всё, что расширяется относительно действующей ревизии (без неё — от пустого набора), по возрастанию. */
    readonly widened: readonly string[];
    readonly publish: (approvalId: string | undefined) => { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly code: string };
  };

export function appraiseDraft(
  stored: StoredDraft, previousRow: { readonly state: string; readonly content_hash: string; readonly body: unknown } | undefined,
  profile: { readonly profileId: string; readonly current: string | null }, catalog: NodeModelCatalog,
): Appraisal {
  let previous: AgentProfileRevision | undefined;
  if (previousRow !== undefined) {
    const restored = restoreRevision(previousRow.body, { state: previousRow.state as "published", content_hash: previousRow.content_hash });
    if (!restored.ok) return { ok: false, code: "revision_mismatch" };
    previous = restored.value;
  }
  const checked = validateDraft({ ...(stored.body as Record<string, unknown>), content_hash: stored.content_hash }, catalog);
  if (!checked.ok) return { ok: false, code: "validation_failed", paths: [...new Set((checked.error.issues ?? []).map((issue) => issue.path))].sort() };
  const revision = checked.value;
  const own = { id: profile.profileId, current_published_rev: profile.current } as AgentProfile;
  return {
    ok: true,
    widened: widenedRights(previous, revision),
    publish: (approvalId) => {
      const approval = approvalId === undefined ? undefined : { id: approvalId, verified: true, revision_id: revision.id, content_hash: revision.content_hash! };
      const done = publishRevision(revision, { profile: own, ...(previous === undefined ? {} : { previous }), ...(approval === undefined ? {} : { approval }) });
      return done.ok ? { ok: true, body: done.value } : { ok: false, code: done.error.code };
    },
  };
}
