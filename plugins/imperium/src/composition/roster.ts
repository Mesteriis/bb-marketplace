// P6A-10b: участок ролей и агентов в корне: только связывание (ADR-0007 п. 9). Правила — в `organization`, операции — в
// приложении, каталог моделей — ячейка адаптера.
import { createProfileTrials } from "../adapters/bb/profile-trial.ts";
import { isLocalNodeAdmitted, readNodeRows } from "../core/application/ops/node-local.ts";
import { nodeIdentity } from "./node-local.ts";
import { trialOperations } from "../core/application/ops/profile-trial.ts";
import { occupiedPlaces } from "../core/orchestration/dispatch/launch.ts";
import { syntheticTrial } from "../core/orchestration/dispatch/profile-trial.ts";
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { createRoleCatalog } from "../adapters/bb/role-catalog.ts";
import { createModelCatalog } from "../adapters/bb/model-catalog.ts";
import { authorizeWithGuard, createRosterOperations, registerCatalogOperations } from "../core/application/ops/register.ts";
import type { RosterDeps } from "../core/application/ops/roster.ts";
import { DEPARTMENT_TEMPLATES } from "../core/application/permissions/templates.ts";
import { outsideTemplate, roleNameKey } from "../core/organization/role.ts";
import { appraiseDraft, matchesSource } from "../core/organization/s1-publication.ts";
import { openRunUsingPair } from "../core/orchestration/pipeline/roles.ts";
import { buildS1Revision, s1Rights } from "../core/organization/s1-revision.ts";

/** Один на плагин: транспорт (P3C-06) исполняет через `modelCatalog.execute` и читает `modelCatalog.models()`. */
export const modelCatalog = createModelCatalog();
export const roleCatalog = createRoleCatalog();
export const profileTrials = createProfileTrials();

/** Функции ролей и профилей этого запуска: их же берёт публикация профилей заявки. */
export const rosterDeps = (bootId: string): RosterDeps => ({
  organization: { outside: outsideTemplate, nameKey: roleNameKey, rights: s1Rights, assemble: buildS1Revision, matches: matchesSource, appraise: appraiseDraft },
  templates: DEPARTMENT_TEMPLATES, bootId, catalog: modelCatalog.cell,
});

export const rosterSection: Participant = {
  section: "roster",
  operations: ({ registerOperation, permissions, startup }) => registerCatalogOperations({ registerOperation }, [
    ...createRosterOperations({
      authorize: authorizeWithGuard(permissions.forExecute), runUsingPair: openRunUsingPair, allowedRoleServers: roleCatalog.cell,
      ...rosterDeps(startup.id),
    }),
    ...trialOperations({ roster: rosterDeps(startup.id), observe: profileTrials.observation, occupied: occupiedPlaces,
      admitted: (reader) => isLocalNodeAdmitted(readNodeRows(reader), nodeIdentity.state(), nodeIdentity.fingerprintOf),
      authorize: authorizeWithGuard(permissions.forExecute), plan: syntheticTrial }),
  ]),
  transports: modelCatalog.transports,
};
