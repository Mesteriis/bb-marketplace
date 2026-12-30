// Признаки исследования и спора в закреплённом определении конвейера.
export const STAFF_ROLE = "imperium-staff";
export const SCOUT_ROLE = "imperium-scout";
export const CODE_ROLE = "imperium-code";
export type ResearchStep = "compare" | "trial" | "proposal" | "opinion";
export const OPPONENT_ROLE = "imperium-opponent";

export interface ResearchStage {
  readonly kind: string;
  readonly decision?: "new-project" | "existing-project";
  readonly roles?: readonly { readonly role: string }[];
}

interface Definition {
  readonly stages: readonly ResearchStage[];
}

export const isResearch = ({ stages }: Definition): boolean =>
  stages.some((stage) => stage.kind === "owner" && stage.decision === "new-project");

export const opponentStage = (version: Definition, stage: ResearchStage | undefined): boolean =>
  stage?.kind === "agent" && stage.roles?.[0]?.role === OPPONENT_ROLE && isResearch(version);
