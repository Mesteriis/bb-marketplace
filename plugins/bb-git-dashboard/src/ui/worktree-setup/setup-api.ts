import type { SetupConfig, SetupReport } from "../../core/worktree-setup/model.ts";

/** The owner's calls for a repository's setup of new worktrees; the interface alone has them. */
export type SetupApi = {
  get(copyId: string): Promise<{setup: SetupConfig; hash: string; acknowledged: boolean}>;
  set(copyId: string, setup: SetupConfig): Promise<{hash: string}>;
  /** Prepares an existing worktree by hand: files from the open copy, commands in `target`, only for the setup whose hash was shown. */
  run(copyId: string, target: string, hash: string): Promise<{report: SetupReport}>;
};
