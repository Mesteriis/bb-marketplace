// Ветка конвейера через настоящий host-вход SDK и git. Репозиторий и окружение git принадлежат тесту.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { vi } from "vitest";
import hostEntry from "../../host.ts";
import { createRequestBranch, type RequestBranchBb } from "../../src/adapters/bb/request-branch.ts";
import { createSandbox } from "./p3c-repo-facts.ts";

function gitBranch(s: ReturnType<typeof createSandbox>) {
  const host = experimental_createHostEntryHarness(hostEntry, { experimental_paths: { dataDir: s.root, tempDir: s.root } });
  const copies = new Map<string, { path: string; branchName: string }>();
  const bb = {
    hosts: { experimental_client: () => ({ call: host.experimental_call.bind(host) }) },
    sdk: {
      threads: { get: async ({ threadId }: { threadId: string }) => ({ environmentId: threadId }) },
      environments: { get: async ({ environmentId }: { environmentId: string }) => ({ hostId: "h1", ...copies.get(environmentId) }) },
    },
  } as unknown as RequestBranchBb;
  return { branch: createRequestBranch(bb), copies, dispose: () => host.experimental_dispose() };
}

async function gitFixture(s: ReturnType<typeof createSandbox>, git: ReturnType<typeof gitBranch>) {
  const repo = await s.repo("project");
  const base = await s.commit(repo, "начало");
  const copyAt = async (task: string, branchName: string, from: string) => {
    const path = s.path(branchName);
    await s.git(repo, "worktree", "add", "-qb", branchName, path, from);
    git.copies.set(`thread-${task}`, { path, branchName });
    return path;
  };
  const putFile = (dir: string, file: string, value: string) => {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    s.write(path, value);
  };
  return { s, repo, base, copyAt, putFile, branch: git.branch };
}

export type PipelineGitFixture = Awaited<ReturnType<typeof gitFixture>>;

export async function withPipelineGit(test: (fixture: PipelineGitFixture) => Promise<void>): Promise<void> {
  const s = createSandbox();
  const git = gitBranch(s);
  try {
    vi.stubEnv("HOME", s.root);
    vi.stubEnv("XDG_CONFIG_HOME", s.root);
    await test(await gitFixture(s, git));
  } finally {
    await git.dispose();
    vi.unstubAllEnvs();
    s.close();
  }
}
