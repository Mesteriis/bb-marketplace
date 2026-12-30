import type { AdapterResult, CallOptions } from "./errors.ts";

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
}

export interface ProjectsPort {
  listProjects(options?: CallOptions): Promise<AdapterResult<readonly ProjectSummary[]>>;
  /** C-PORTS-1 1.3 (P3C-05): чтение одного проекта; `null` — проекта нет. */
  getProject(projectId: string, options?: CallOptions): Promise<AdapterResult<ProjectSummary | null>>;
}
