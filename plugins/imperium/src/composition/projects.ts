import type { ChannelEvidence } from "../core/application/envelope.ts";
// Композиция проектов (P3B-09, P3C-09): регистрация операций, серверной обёртки `project.bind` и источника фактов репозитория.
// Только регистрации (ADR-0007 п.3): порядок обёртки — в `src/core/application/projects`, чтение репозитория — в адаптере.
// Источник создаётся только фабрикой адаптера от `bb`. Участок корня держит один слот снимков на операции и обёртку (D840):
// обёртка кладёт снимок, операция его читает.
import { nodeIdOf, type OperationsContext, type TransportsContext } from "../adapters/bb/imperium-start.ts";
import { ideasCreation } from "../adapters/bb/ideas-creation.ts";
import { createProjectsRepoFactsSource, type RepoFactsBb } from "../adapters/bb/projects-repo-facts.ts";
import { registerCatalogOperations, type OperationRegistrar } from "../core/application/ops/register.ts";
import { introductionStart } from "./pipeline-introduction.ts";
import { createProjectIntroduction, type IntroductionStart } from "../core/application/ops/project-introduce.ts";
import { pipelineRunsPort } from "../core/orchestration/pipeline/run-port.ts";
import { loseIntroductionsOnUnbind } from "../core/orchestration/pipeline/introduction.ts";
import { contractTransitions } from "./planning.ts";
import { createProjectOperations } from "../core/application/projects/project-ops.ts";
import { createProjectBinder, createRepoFactsSlot, type ProjectBinderDeps, type RepoFactsSlot } from "../core/application/projects/repo-facts.ts";

export interface ProjectsCompositionDeps extends Omit<ProjectBinderDeps, "slot" | "source"> {
  readonly registerOperation: OperationRegistrar["registerOperation"];
  /** Свой узел. */
  readonly nodeId: string;
  readonly bb: RepoFactsBb;
  readonly introductionStart?: IntroductionStart;
}

type ConnectionDeps = Omit<ProjectsCompositionDeps, "registerOperation">;

function register(deps: Pick<ProjectsCompositionDeps, "registerOperation" | "nodeId">, slot: RepoFactsSlot, introduction: ReturnType<typeof createProjectIntroduction>) {
  registerCatalogOperations(deps, [
    ...createProjectOperations({ nodeId: deps.nodeId, snapshots: slot, onUnbind: loseIntroductionsOnUnbind }),
    introduction.operation({ nodeId: deps.nodeId, runs: pipelineRunsPort, contract: contractTransitions }),
  ]);
}

function connect(deps: ConnectionDeps, slot: RepoFactsSlot, introduction: ReturnType<typeof createProjectIntroduction>) {
  const source = createProjectsRepoFactsSource(deps.bb, { nodeId: deps.nodeId });
  return {
    source, bind: createProjectBinder({ ...deps, slot, source }), bbProjects: source.projects,
    introduce: (raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean = () => false, signal?: AbortSignal) =>
      introduction.connect({ ...deps, observe: (request, full) => source.observeIntroduction(request, full, cancelled, signal) })(raw, evidence, cancelled),
    inventory: source.previewIntroduction,
  };
}

export function composeProjects(deps: ProjectsCompositionDeps) {
  const slot = createRepoFactsSlot();
  const introduction = createProjectIntroduction(deps.introductionStart);
  register(deps, slot, introduction);
  return connect(deps, slot, introduction);
}

/** Один участок проектов: операции — в своей фазе, обёртку и источник забирает участок транспортов. */
export function createProjects(start?: IntroductionStart) {
  const slot = createRepoFactsSlot();
  const introduction = createProjectIntroduction(start);
  return {
    section: {
      section: "projects",
      operations: ({ registerOperation, storage }: OperationsContext) =>
        register({ registerOperation, nodeId: nodeIdOf(storage) }, slot, introduction),
    },
    connect: (context: TransportsContext) => {
      const { bb, application, boundary, storage, nodeId } = context;
      const connected = connect({ bb, application, boundary: boundary!, uow: storage.uow, nodeId }, slot, introduction);
      const ideas = ideasCreation.connect(context, connected.source);
      return { ...connected, bbProjects: () => connected.bbProjects(true), ideasPath: ideas.path, prepareIdeas: ideas.before };
    },
  };
}

export const projects = createProjects(introductionStart);
/** Участок корня (T1437, D840). */
export const projectsSection = projects.section;
