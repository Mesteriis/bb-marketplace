import { isIntroduction } from "../../domain/introduction.ts";
import { SCHEME_PIPELINE } from "./builtin-scheme.ts";
import { isResearch } from "./research.ts";
import type { PipelineVersion } from "./types.ts";

export { currentProjectSetting, projectSetting, shownProjectSetting } from "../../storage/project-passport.ts";

export const usesProjectCheck = (version: PipelineVersion): boolean =>
  !isResearch(version) && !isIntroduction(version) && version.pipeline_id !== SCHEME_PIPELINE;
