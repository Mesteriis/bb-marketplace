import { SCHEME_PIPELINE, SCHEME_TITLE } from "../../domain/project-scheme.ts";
import { DEVELOPMENT_ROLES, type ModelFamily } from "./builtin-development.ts";
import type { ModelRef, PipelineDefinition, WorkStage } from "./types.ts";

export { SCHEME_PIPELINE, SCHEME_TITLE };
export const SCHEME_STAGE = "scheme-compose";
export const INTRODUCTION_SCHEME_STAGE = "ex-scheme";
export const SCHEME_PATH = "docs/imperium/{run}/scheme.json";
export const SCHEME_CONTEXT_PATH = "docs/imperium/{run}/scheme-context.json";
const ARCHITECT = "imperium-architect";
export const SCHEME_ROLES = DEVELOPMENT_ROLES.filter(role => role.id === ARCHITECT);

export function schemeStage(model: ModelRef, key = SCHEME_STAGE): WorkStage {
  return {
    key, title: SCHEME_TITLE, kind: "agent", roles: [{ role: ARCHITECT, model }],
    produces: SCHEME_PATH, permissionMode: "accept-edits", parallel: 1, verify: [], waitOwner: false, returns: 2, cardMinutes: 30,
  };
}

export function projectSchemePipeline(model: (family: ModelFamily) => ModelRef) {
  const definition: PipelineDefinition = { stages: [schemeStage(model("sonnet"))], limits: { cards: 3, runHours: 4 } };
  return { id: SCHEME_PIPELINE, name: SCHEME_TITLE, definition };
}
