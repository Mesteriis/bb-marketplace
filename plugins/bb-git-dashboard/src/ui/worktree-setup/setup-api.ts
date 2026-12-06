import type { SetupConfig } from "../../core/worktree-setup/model.ts";

/** The owner's calls for a repository's setup of new worktrees; the interface alone has them. */
export type SetupApi = {
  get(copyId: string): Promise<{setup: SetupConfig; hash: string; acknowledged: boolean}>;
  set(copyId: string, setup: SetupConfig): Promise<{hash: string}>;
};
