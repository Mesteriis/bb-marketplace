// Корень композиции Империума (P3D-01c): единственная регистрация для `server.ts`. Только связывание (ADR-0007 п. 9):
// всё, что ветвится, — в `src/adapters/bb/imperium-start.ts` и в ядре. Участки и читателей состояния добавляют карточки
// пакетов по строке.
import { createOwnerPresence } from "../adapters/bb/owner-presence.ts";
import { presenceProgram } from "../adapters/bb/owner-presence-program.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createServerCrypto } from "../adapters/bb/crypto.ts";
import { createEntityIds } from "../adapters/bb/ids.ts";
import { effectsReleaseReceiver } from "../adapters/bb/effects-release.ts";
import { startImperium, type ImperiumParts } from "../adapters/bb/imperium-start.ts";
import { registerUnavailableCli } from "../adapters/bb/cli.ts";
import { launchAttestedProviders } from "../core/application/team/team-limits.ts";
import { transportsSection } from "./adapter-bb.ts";
import { composeApplication, loadProfileSnapshot } from "./application.ts";
import { effectsSection } from "./effects.ts";
import { checksSection } from "./checks.ts";
import { environmentSection } from "./environment.ts";
import { campaignsSection } from "./planning.ts";
import { pipelineRunsSection } from "./pipeline-run.ts";
import { launchSection } from "./launch.ts";
import { executorActorId } from "../core/orchestration/assignment/executor-identity.ts";
import { nodeIdentity, nodeLocalSection } from "./node-local.ts";
import { orchestrationCore, orchestrationParticipant } from "./orchestration-core.ts";
import { pipelineSection } from "./pipeline.ts";
import { ownerSubject } from "./owner-wiring.ts";
import { projectsSection } from "./projects.ts";
import { stopParticipant } from "./stop.ts";
import { pipelineDefSection } from "./pipeline-def.ts";
import { pipelineSeedSection } from "./pipeline-seed.ts";
import { rosterSection } from "./roster.ts";
import { registerStorage } from "./storage.ts";
import { taskOpsSection } from "./task-ops.ts";
import { teamSection } from "./team.ts";

/** Что корень подаёт логике старта; отдельным значением — чтобы тест видел перечень участков. */
export const imperiumParts: ImperiumParts = {
  registerStorage,
  compose: composeApplication,
  loadSnapshot: loadProfileSnapshot,
  registerHandlers: orchestrationCore.registerHandlers,
  reconcile: orchestrationCore.reconcile,
  participants: [projectsSection, environmentSection, taskOpsSection, campaignsSection, stopParticipant, nodeLocalSection, orchestrationParticipant, teamSection, launchSection, effectsSection, checksSection, rosterSection, pipelineRunsSection, pipelineDefSection, pipelineSeedSection, pipelineSection, transportsSection],
  diagnostics: [nodeIdentity.observe],
  unavailableCli: registerUnavailableCli,
  effectsRelease: effectsReleaseReceiver,
  newId: createEntityIds(Date.now),
  // Перечень провайдеров читается из настроек на каждой команде (D843).
  subject: ownerSubject({ crypto: createServerCrypto(), actorIdOf: executorActorId, attestedProviders: launchAttestedProviders }),
  // Окно отпечатка показывает своя программа пакета на этом Mac (D1204).
  presence: createOwnerPresence({ program: presenceProgram(), platform: process.platform }),
};

export const registerImperium = (bb: BbPluginApi): Promise<void> => startImperium(bb, imperiumParts).then(() => undefined);
