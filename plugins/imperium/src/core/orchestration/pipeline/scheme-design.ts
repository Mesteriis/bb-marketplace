import { inRun } from "../../ports/stage-brief.ts";
import type { Stage } from "./types.ts";

export const ARCHITECT_ROLE = "imperium-architect";
export { SCHEME_ADVICE_STEP } from "../../domain/scheme-check.ts";

export function schemeArchitect(stages: readonly Stage[]) {
  return stages.flatMap(stage => stage.kind === "agent" ? stage.roles : []).find(role => role.role === ARCHITECT_ROLE);
}

export const schemeChangesPath = (runId: string): string => inRun("docs/imperium/{run}/scheme-changes.json", runId);

export function schemeAuthor(stage: Stage | undefined, kind: string | null, role: string | null): boolean {
  return stage?.kind === "agent" && kind === "work" && stage.roles[0]?.role === ARCHITECT_ROLE
    && (role === null || role === ARCHITECT_ROLE);
}
