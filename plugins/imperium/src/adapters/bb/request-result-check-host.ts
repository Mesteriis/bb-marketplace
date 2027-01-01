import { mkdtemp, realpath, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { CHECK_COMMAND_MS, checkCommandsContract, createCheckCommandHandlers, stopCheckRun } from "./check-commands-host.ts";
import { createGitLaunch, workspaceGit, type GitLaunch } from "./projects-repo-facts-host.ts";
import { refuse, resolved, type Git, type Place } from "./request-branch-git.ts";
import { checkoutCheckCopy } from "./check-workspace-restore.ts";

export const resultCopy = z.string().regex(/^imperium-check-[a-zA-Z0-9]{6}$/u);
export const resultCheck = z.discriminatedUnion("phase", [
  z.strictObject({ ok: z.literal(true), phase: z.literal("prepare"), copy: resultCopy }),
  z.strictObject({ ok: z.literal(true), phase: z.literal("run"), ...checkCommandsContract.runCheckCommand.output.shape, changedPaths: z.array(z.string().max(4096)).max(40).optional() }),
  z.strictObject({ ok: z.literal(true), phase: z.literal("discard") }),
]);

export const PROJECT_CHECK_MS = 30 * 60_000;

type Context = Parameters<ReturnType<typeof createCheckCommandHandlers>["runCheckCommand"]>[1];
const scratch = (ctx: Context) => ctx.experimental_paths.tempDir ?? ctx.experimental_paths.dataDir;
const runner = createCheckCommandHandlers();
const resultRunKey = (repository: string, request: string) => `result-check:${JSON.stringify([repository, request])}`;

export async function prepareResultCopy(place: Place, request: string, head: string, ctx: Context, command: string, launch: GitLaunch, baselineOf?: string) {
  if (await resolved(place.git.repository, `refs/heads/${place.branch}`) !== (baselineOf ?? head)) refuse("branch_moved");
  if (baselineOf && (await place.git.repository(["merge-base", "--is-ancestor", head, baselineOf])).code !== 0) refuse("branch_moved");
  if (!(await stopCheckRun(ctx.experimental_paths.dataDir, resultRunKey(await realpath(place.repository), request)))) refuse("git_busy");
  const cwd = await mkdtemp(join(scratch(ctx), "imperium-check-"));
  try {
    await checkoutCheckCopy(place.repository, cwd, head, command, launch, ctx.signal, place.branch);
    if (ctx.signal.aborted) refuse("git_failed");
    return { ok: true as const, phase: "prepare" as const, copy: basename(cwd) };
  } catch (error) {
    await rm(cwd, { force: true, recursive: true });
    throw error;
  }
}

const changed = { ok: false, reason: "copy_head_changed" } as const;
const failed = { ok: false, reason: "git_failed" } as const;

/** Частный индекс возвращаем к вершине отдельно: восстановление файлов карточки сохраняет её индекс. */
async function restoreResultCopy(cwd: string, head: string, ctx: Context) {
  const workspace = await workspaceGit(cwd);
  if (workspace === undefined) return failed;
  const { command, env, prefix } = workspace;
  const launch = createGitLaunch();
  const git: Git = (args) => launch([...prefix, ...args], { command, cwd, env, timeoutMs: 30_000, signal: ctx.signal });
  if (await resolved(git, "HEAD") !== head) return changed;
  if ((await git(["read-tree", "--reset", head])).code !== 0) return failed;
  const restored = await runner.restoreWorkspace({ cwd, head }, ctx);
  return restored.restored ? undefined : failed;
}

async function trackedChanges(cwd: string, ctx: Context): Promise<string[] | undefined> {
  const workspace = await workspaceGit(cwd);
  if (!workspace) return undefined;
  const { command, env, prefix } = workspace;
  const reply = await createGitLaunch()([...prefix, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", "HEAD", "--"],
    { command, cwd, env, timeoutMs: 30_000, signal: ctx.signal });
  return reply.code === 0 ? reply.stdout.split("\0").filter(Boolean).slice(0, 40) : undefined;
}

export async function runResultCommand(input: { repository: string; request: string; copy: string; head: string; command: string; projectCheck?: true | undefined }, ctx: Context) {
  const { repository, request, copy, head, command } = input;
  const sameRepository = await realpath(repository).catch(() => undefined);
  if (sameRepository === undefined) return failed;
  const key = resultRunKey(sameRepository, request);
  const cwd = join(scratch(ctx), copy);
  const refused = await restoreResultCopy(cwd, head, ctx);
  if (refused !== undefined) return refused;
  const outcome = await runner.runCheckCommand({ cwd, command, timeoutMs: input.projectCheck ? PROJECT_CHECK_MS : CHECK_COMMAND_MS }, ctx, key);
  if ((await runner.workspaceHead({ cwd })).head !== head) return changed;
  const changedPaths = input.projectCheck ? await trackedChanges(cwd, ctx) : undefined;
  return { ok: true as const, phase: "run" as const, ...outcome, ...(changedPaths === undefined ? {} : { changedPaths }) };
}

export async function discardResultCopy(copy: string, ctx: Context) {
  await rm(join(scratch(ctx), copy), { force: true, recursive: true });
  return { ok: true as const, phase: "discard" as const };
}
