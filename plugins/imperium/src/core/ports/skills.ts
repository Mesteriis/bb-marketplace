import type { AdapterResult, CallOptions } from "./errors.ts";

export interface SkillSummary {
  readonly id: string;
  readonly name: string;
}

/** C-PORTS-1 1.3 (P3C-05): файлы навыка; `truncated` — список урезан хостом. */
export interface SkillFiles {
  readonly files: readonly string[];
  readonly truncated: boolean;
}

export interface SkillsPort {
  listSkills(options?: CallOptions): Promise<AdapterResult<readonly SkillSummary[]>>;
  listSkillFiles(skillId: string, options?: CallOptions): Promise<AdapterResult<SkillFiles>>;
  getSkillContent(skillId: string, options?: CallOptions): Promise<AdapterResult<string>>;
}
