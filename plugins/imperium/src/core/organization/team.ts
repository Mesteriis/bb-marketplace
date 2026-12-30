// `TeamMembership` (schema.md §5) и границы по проектам (R07): один специалист — в нескольких командах и проектах;
// приватные знания проекта не переходят в другой проект; приёмщик не совпадает с автором (R27-18).
import { z } from "zod";
import { ref } from "../domain/vocab.ts";
import { type OrgResult, orgFail, orgOk } from "./profile.ts";
import type { AgentProfileRevision } from "./revision.ts";

export const TeamMembershipSchema = z
  .object({
    id: ref,
    profile_id: ref,
    team_id: ref,
    role_in_team: ref,
    project_limits: z.array(ref),
    since: ref,
    until: ref.optional(),
  })
  .strict();
export type TeamMembership = z.infer<typeof TeamMembershipSchema>;

/** Состав профиля: все его членства в командах. Историю и знания другого профиля здесь не смешивают. */
export function membershipsOf(profileId: string, memberships: readonly TeamMembership[]): TeamMembership[] {
  return memberships.filter((m) => m.profile_id === profileId);
}

/** Работа в проекте: допустима, если проект в области ревизии (или область `all`). Иначе `OutOfScope`. */
export function canWorkInProject(rev: AgentProfileRevision, projectId: string): OrgResult<true> {
  const scope = rev.role.project_scope;
  if (scope.mode === "all" || scope.project_ids.includes(projectId)) return orgOk(true);
  return orgFail("OutOfScope", `Профиль не работает в проекте «${projectId}».`);
}

/**
 * Доступ к знанию. Знание проекта читается только в этом проекте и только если оно перечислено в `knowledge.scopes`.
 * История другого проекта в список не входит и не читается. Всё иное — `OutOfScope`.
 */
export function knowledgeAccess(
  rev: AgentProfileRevision,
  projectId: string,
  requested: { readonly kind: string; readonly ref: string },
): OrgResult<true> {
  const work = canWorkInProject(rev, projectId);
  if (!work.ok) return work;
  if (requested.kind === "project" && requested.ref !== projectId) {
    return orgFail("OutOfScope", "Знание другого проекта недоступно в этом проекте.");
  }
  const listed = rev.knowledge.scopes.some((s) => s.kind === requested.kind && s.ref === requested.ref);
  return listed ? orgOk(true) : orgFail("OutOfScope", "Знание не входит в разрешённую область профиля.");
}

export interface Identity {
  readonly kind: string;
  readonly id: string;
}

/**
 * Независимость приёмки: приёмщик с тем же `kind` и `id`, что у автора, отклоняется. Совпадение названий ролей не
 * учитывается (A2, ADR-0006 §4: проверка по identity).
 */
export function checkIndependentAcceptor(author: Identity, acceptor: Identity): OrgResult<{ independent_of_author: true }> {
  if (author.kind === acceptor.kind && author.id === acceptor.id) {
    return orgFail("not_independent", "Приёмщик не может совпадать с автором результата.");
  }
  return orgOk({ independent_of_author: true });
}
