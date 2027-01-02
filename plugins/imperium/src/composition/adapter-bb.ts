import { projectMapAfterLaunch } from "../adapters/bb/rpc-project-map.ts";
import { projectHandoff } from "../adapters/bb/project-handoff.ts";
import { startRoleObservation } from "../adapters/bb/role-observation.ts";
// P3C-06: единственный участок транспортов корня — только связывание (ADR-0007 п.9). Подключается последним: пары
// объявляются над уже зарегистрированными операциями.
import { ideasCreation } from "../adapters/bb/ideas-creation.ts";
import { graphToolOnMachine } from "../adapters/bb/code-graph/tool-machine.ts";
import { createLiveEvidence } from "../adapters/bb/live-evidence.ts";
import { readLiveAttempt } from "../core/storage/live-store.ts";
import type { Prepared } from "../adapters/bb/rpc.ts";
import { registerTransports } from "../adapters/bb/transports.ts";
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { boardEvidenceComplete, boardReviewComplete } from "./board-quality.ts";
import { checkPrepare } from "./checks.ts";
import { environmentDiagnostics } from "./environment.ts";
import { pipelineForecastReader } from "./forecast.ts";
import { launchGate, launchPrepare } from "./launch.ts";
import { nodeIdentity } from "./node-local.ts";
import { pipelineAccept } from "./pipeline-accept.ts";
import { pipelineAuthor } from "./pipeline-author.ts";
import { pipelineSeed } from "./pipeline-seed.ts";
import { projects } from "./projects.ts";
import { modelCatalog, profileTrials, roleCatalog } from "./roster.ts";

export const transportsSection: Participant = {
  section: "transports",
  publicTransports: (context) => {
    const linked = projects.connect(context);
    const trial = profileTrials.prepare(context);
    startRoleObservation(context);
    // Четвёртый довод у этих команд — их собственный `bb`: сигнал отмены транспорта туда попасть не должен.
    const launch: Prepared = (raw, evidence, cancelled) => launchPrepare.execute(raw, evidence, cancelled);
    const check: Prepared = (raw, evidence, cancelled) => checkPrepare.execute(raw, evidence, cancelled);
    const routes = modelCatalog.introductionRoutes(linked);
    const freshen = (execute: Prepared) => projectMapAfterLaunch(context, execute);
    return registerTransports(context, { ...routes, introduce: freshen(routes.introduce) }, {
      node: nodeIdentity.diagnostics, models: modelCatalog.models, evidenceComplete: boardEvidenceComplete, reviewComplete: boardReviewComplete, launchGate: launchGate.read,
      environmentPending: () => environmentDiagnostics().pending, builtin: pipelineSeed.refusal, forecasts: pipelineForecastReader(context),
    }, {
      "profile.validate": trial, "profile.trial": trial,
      "attempt.start": launch, "check.run": check, "task.accept": check, "profile.publish": modelCatalog.execute, "project.scheme.compose": modelCatalog.execute,
      // Отдача в работу и продолжение публикуют профили (нужен каталог моделей); отдача ещё читает автора из git.
      "pipeline.run.create": freshen(linked.prepareIdeas(pipelineAuthor.prepare(context, modelCatalog.execute, (id) => ideasCreation.observed(id)?.bbProjectId))),
      "pipeline.run.start": freshen(pipelineAuthor.prepare(context, modelCatalog.execute)),
      // Принятие итога сливает до своей команды; прочие команды заявки сперва выясняют исход начатого слияния.
      "pipeline.run.accept": pipelineAccept.prepare(context), "pipeline.run.choose": projectHandoff.prepare(context, modelCatalog.execute), "pipeline.run.resume": pipelineAccept.settling(context, modelCatalog.execute),
      "pipeline.run.stop": projectHandoff.stopping(context, pipelineAccept.settling(context, context.application.execute)),
      "pipeline.run.repeat": pipelineAccept.settling(context, modelCatalog.execute),
      "pipeline.run.pause": pipelineAccept.settling(context, context.application.execute),
      "pipeline.run.return": pipelineAccept.settling(context, context.application.execute),
      "role.resources.set": roleCatalog.prepare(context), "role.save": roleCatalog.prepare(context), "role.copy": roleCatalog.prepare(context), "pipeline.create": modelCatalog.execute, "pipeline.save": modelCatalog.execute,
    }, graphToolOnMachine(context), { readAttempt: readLiveAttempt, evidence: createLiveEvidence(context.storage.uow) });
  },
};
