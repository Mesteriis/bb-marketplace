// P3D-10: участок ручной выдачи попытки в корне: только связывание (ADR-0007 п. 9). Условия и записи — в оркестрации,
// операция — в приложении, настройки пуска — чтения P3B-15, наблюдения хоста — ячейка подготовки.
import type { OperationsContext, Participant } from "../adapters/bb/imperium-start.ts";
import { installAgentChecker } from "../adapters/bb/check-commands.ts";
import { createLaunchGate } from "../adapters/bb/launch-gate.ts";
import { createLaunchPrepare } from "../adapters/bb/launch-prepare.ts";
import { createPreviousGuard } from "../adapters/bb/launch-previous.ts";
import { createLaunchRights } from "../core/application/launch-rights.ts";
import { recordExecutor } from "../core/application/ops/authors.ts";
import { isLocalNodeAdmitted, readNodeRows } from "../core/application/ops/node-local.ts";
import { authorizeWithGuard, createLaunchOperations, registerCatalogOperations } from "../core/application/ops/register.ts";
import { verdictSubjects } from "../core/application/verdict-subjects.ts";
import { executorLimit, launchAllowedProjects, launchAttestedProviders, launchPermissionMode, reviewerLimit } from "../core/application/team/team-limits.ts";
import { readCurrentEnvironment } from "../core/application/view/environment-read.ts";
import { readAuthority } from "../core/organization/published-authority.ts";
import { executorPin } from "../core/orchestration/assignment/executor-identity.ts";
import { cardBrief, withChecker } from "../core/ports/stage-brief.ts";
import { planDataCleaner } from "../core/orchestration/pipeline/plan-review-brief.ts";
import type { SqlReader } from "../core/storage/sql-port.ts";
import { readTesterRequirements } from "../core/orchestration/pipeline/requirements-flow.ts";
import type { ReadTestRequirements } from "../core/ports/test-requirements.ts";
import { sharedMapGraphCache } from "../core/application/project-map-graph.ts";
import { pinAvailableMapBrief } from "../core/application/project-map-brief.ts";
import { mapBriefTarget, pinReviewBrief, readStageBrief } from "../core/orchestration/pipeline/brief.ts";
import { underMainThread } from "../core/orchestration/pipeline/main-thread.ts";
import { readCard } from "../core/orchestration/pipeline/store.ts";
import { launchAttempt, type GateDeps, type LaunchSettings } from "../core/orchestration/dispatch/launch.ts";
import { nodeIdentity } from "./node-local.ts";
import { orchestrationCore } from "./orchestration-core.ts";

const settings: LaunchSettings = {
  concurrentAttempts: executorLimit, concurrentReviews: reviewerLimit, permissionMode: launchPermissionMode,
  allowedProjects: launchAllowedProjects, attestedProviders: launchAttestedProviders,
};

/** Закрепление исполнителя (P3D-11) — одно на пуск и на возврат на доработку. */
export const pinExecutor = executorPin(recordExecutor);

/** Права исполнителя в снимке (P6A-12): проверенная ревизия и тот же перечень провайдеров, что у границы субъекта. */
export const snapshotRights = createLaunchRights({ readAuthority, attestedProviders: launchAttestedProviders });

/** Один на плагин: транспорт пуска (P3C-06) исполняет команду через `launchPrepare.execute`. */
const previousGuard = createPreviousGuard(orchestrationCore.deliver);
export const launchPrepare = createLaunchPrepare({
  previous: previousGuard,
  installChecker: installAgentChecker,
  prepareMapGraph: (reader, taskId, bindingId, scope) => sharedMapGraphCache(scope).prepare(reader, mapBriefTarget(reader, taskId, bindingId)),
  pruneMapGraphs: (reader, scope) => sharedMapGraphCache(scope).prune(reader),
});
/** Один на плагин: чтение допуска (`view.launch_gate`) на тех же зависимостях, что и команда. */
export const launchGate = createLaunchGate();

const gateDeps = ({ startup, reconciled }: Pick<OperationsContext, "startup" | "reconciled">): GateDeps => ({
  settings, nodeAdmitted: (reader) => isLocalNodeAdmitted(readNodeRows(reader), nodeIdentity.state(), nodeIdentity.fingerprintOf),
  journal: startup.journal, readOnly: startup.readOnly, reconciled, pinExecutor,
});

export const createLaunchSection = (testRequirements?: ReadTestRequirements<SqlReader>): Participant => ({
  section: "launch",
  operations: (operations) => {
    const { registerOperation, permissions, startup } = operations;
    const gate = gateDeps(operations);
    const mapGraphCache = sharedMapGraphCache(operations.storage.uow);
    launchGate.bind(gate);
    return registerCatalogOperations({ registerOperation }, createLaunchOperations({
      authorize: authorizeWithGuard(permissions.forExecute),
      launch: (context, command) => launchAttempt(context, command, {
        ...gate,
        environmentRecorded: (reader, hostId) => readCurrentEnvironment(reader, context.nodeId, startup.id, hostId) !== null,
        observations: launchPrepare.observations, rights: snapshotRights,
        // Команды — из карточки заявки (их дал план техлида), а не из критериев задачи.
        stage: (reader, { taskId, assignmentId, projectId, bindingId, hostId }) => {
          const card = readCard(reader, taskId);
          const brief = readStageBrief(reader, taskId, testRequirements, planDataCleaner(reader));
          pinReviewBrief(reader, card, assignmentId, brief, context.now);
          const checker = launchPrepare.checker(taskId, hostId);
          return {
            ...withChecker(brief, checker),
            ...pinAvailableMapBrief(reader, projectId, card, context.now, () => mapBriefTarget(reader, taskId, bindingId),
              focus => mapGraphCache.current(reader, focus, launchPrepare.mapGraph())),
            subjects: verdictSubjects(reader, assignmentId), commands: card?.commands ?? [],
            ...cardBrief(card?.campaign_id), ...underMainThread(reader, card?.campaign_id),
          };
        },
      }),
    }));
  },
  transports: (context) => {
    previousGuard.transports(context);
    launchPrepare.transports(context);
  },
});

export const launchSection = createLaunchSection(readTesterRequirements);
