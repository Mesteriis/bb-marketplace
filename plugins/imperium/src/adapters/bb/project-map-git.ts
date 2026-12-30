import { z } from "zod";
import { inspectRepo, RepoGitRefused, type RepoGit } from "./projects-repo-facts-host.ts";
import { BRANCH_NAME } from "./project-code-ref.ts";

const commitId = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
const target = z.strictObject({ path: z.string(), commit: commitId, branch: z.string().regex(BRANCH_NAME).optional() });
export const projectMapGitContract = {
  readProjectMapChanges: {
    input: target,
    output: z.discriminatedUnion("ok", [
      z.strictObject({ ok: z.literal(false), reason: z.literal("base_unrelated").optional(), head: commitId.optional() }),
      z.strictObject({ ok: z.literal(true), head: commitId, changedPaths: z.array(z.string()).max(20_000).nullable() }),
    ]),
  },
};
type Target = z.input<typeof projectMapGitContract.readProjectMapChanges.input>;
type Changes = z.output<typeof projectMapGitContract.readProjectMapChanges.output>;
const unavailable = { ok: false } as const;
const unrelated = { ok: false, reason: "base_unrelated" } as const;

async function changed(git: RepoGit, commit: string, head: string | null): Promise<Changes> {
  if (head === null) return unavailable;
  if (head === commit) return { ok: true, head, changedPaths: [] };
  const old = await git(["cat-file", "-e", `${commit}^{commit}`]);
  if (old.code !== 0) return unrelated;
  try {
    const diff = await git(["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", commit, head, "--"]);
    if (diff.code !== 0 || diff.utf8 === false) return unavailable;
    if (diff.stdout === "") return { ok: true, head, changedPaths: [] };
    if (!diff.stdout.endsWith("\0")) return unavailable;
    const paths = diff.stdout.slice(0, -1).split("\0");
    return { ok: true, head, changedPaths: paths.length <= 20_000 ? paths : null };
  } catch (error) {
    if (error instanceof RepoGitRefused && error.reason === "git_output_too_large") return { ok: true, head, changedPaths: null };
    throw error;
  }
}

export async function readProjectMapChanges(target: Target, signal: AbortSignal): Promise<Changes> {
  if (signal.aborted || !projectMapGitContract.readProjectMapChanges.input.safeParse(target).success) return unavailable;
  try {
    const snapshot = await inspectRepo({ path: target.path, ...(target.branch === undefined ? {} : { branch: target.branch }) }, {
      signal, limits: { commandMs: 3_000, totalMs: 8_000 },
    }, async (git, head) => {
      const result = await changed(git, target.commit, head);
      return !result.ok && result.reason === "base_unrelated" && target.branch !== undefined && head !== null ? { ...result, head } : result;
    });
    return snapshot.inventory ?? unavailable;
  } catch {
    return unavailable;
  }
}

export const projectMapGitHandlers = {
  readProjectMapChanges: (input: Target, context: { readonly signal: AbortSignal }) => readProjectMapChanges(input, context.signal),
};
