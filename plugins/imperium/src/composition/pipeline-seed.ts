// К1-seed (T1575): участок посева конвейера в корне — только связывание (ADR-0007 п. 9).
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { createPipelineSeed } from "../adapters/bb/pipeline-seed.ts";
import { DEPARTMENT_TEMPLATES } from "../core/application/permissions/templates.ts";
import { actionSubjects, isPermissionAction } from "../core/application/permissions/vocab.ts";
import { modelCatalog } from "./roster.ts";

/** `status()` читает `view.pipelines`: почему «Разработки» ещё нет. */
export const pipelineSeed = createPipelineSeed({
  catalog: modelCatalog.models,
  templates: DEPARTMENT_TEMPLATES,
  grantable: (action) => isPermissionAction(action) && actionSubjects(action).includes("agent"),
});

export const pipelineSeedSection: Participant = { section: "pipeline-seed", transports: pipelineSeed.transports };
