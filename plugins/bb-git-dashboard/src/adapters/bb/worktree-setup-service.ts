import { createHash } from "node:crypto";
import { repositoryKey } from "../../core/project-workspace.ts";
import type { GitResult } from "../../core/git.ts";
import { failureFor, type Copy, type Operation } from "../../core/workspace.ts";
import { defaultSetup, ownerReport, setupConfig, setupIsEmpty, type SetupConfig, type SetupReport } from "../../core/worktree-setup/model.ts";

type Kv = {get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<unknown>};
export type SetupHostCall = (input: {hostId: string; root: string; identity: string; target: string; setup: SetupConfig}, signal?: AbortSignal) =>
  Promise<{ok: true; report: SetupReport} | {ok: false; code: string}>;
export type SetupRun = {kind: "none"} | {kind: "not-confirmed"} | {kind: "ran"; report: SetupReport} | {kind: "error"; code: string};

/** What the owner confirms: the files and the commands, in order. Whether it is switched on is not part of it. */
export function setupHash(setup: SetupConfig) {
  return createHash("sha256").update(JSON.stringify([setup.copy, setup.commands.map(command => [command.argv, command.timeoutMs ?? null]), setup.onFailure])).digest("hex");
}

const settingKey = (copy: Copy) => "worktree-setup/" + repositoryKey(copy);
const confirmedKey = (copy: Copy) => "worktree-setup-ack/" + repositoryKey(copy);

/**
 * The per-repository setup of new worktrees. The setting is kept in the plugin's own storage and written only through
 * `set`, which only the owner's interface reaches. A run takes the setting from here and nothing from its caller, and
 * only after the owner confirmed this exact version (by its hash): a changed setting asks again.
 */
export function worktreeSetupService(deps: {kv: Kv; host: SetupHostCall}) {
  const {kv} = deps;
  async function load(copy: Copy): Promise<SetupConfig> {
    // A stored value that no longer parses (damaged, or written by something else) is the default: off.
    const parsed = setupConfig.safeParse(await kv.get<unknown>(settingKey(copy)) ?? {});
    return parsed.success ? parsed.data : defaultSetup;
  }
  return {
    async get(copy: Copy) {
      const setup = await load(copy);
      const hash = setupHash(setup);
      return {setup, hash, acknowledged: await kv.get<string>(confirmedKey(copy)) === hash};
    },
    async set(copy: Copy, value: SetupConfig) {
      const parsed = setupConfig.safeParse(value);
      if (!parsed.success) throw new Error("INVALID_INPUT");
      await kv.set(settingKey(copy), parsed.data);
      return setupHash(parsed.data);
    },
    /** Runs the setup of `copy`'s repository in `target`, a linked worktree just made from it; `confirmed` is the hash the owner saw. */
    async run(copy: Copy, target: string, options: {confirmed?: string | undefined; signal?: AbortSignal | undefined}): Promise<SetupRun> {
      const setup = await load(copy);
      if (!setup.enabled || setupIsEmpty(setup)) return {kind: "none"};
      const hash = setupHash(setup);
      const remembered = await kv.get<string>(confirmedKey(copy)) === hash;
      if (!remembered && options.confirmed !== hash) return {kind: "not-confirmed"};
      if (!remembered) await kv.set(confirmedKey(copy), hash);
      try {
        const answer = await deps.host({hostId: copy.hostId, root: copy.root, identity: copy.identity, target, setup}, options.signal);
        return answer.ok ? {kind: "ran", report: ownerReport(answer.report)} : {kind: "error", code: answer.code};
      } catch { return {kind: "error", code: "SETUP_UNAVAILABLE"}; }
    },
  };
}
export type WorktreeSetupService = ReturnType<typeof worktreeSetupService>;

type Caller = {experimental_caller: {kind: string}; experimental_signal?: AbortSignal};
/** The interface's three calls; an agent, or anything that is not the app, is refused. `created` checks a folder against the copy as a linked worktree of it. */
export function setupHandlers(service: WorktreeSetupService, copyOf: (copyId: string) => Copy | undefined | Promise<Copy | undefined>,
  created: (copy: Copy, signal?: AbortSignal) => (destination: string) => Promise<string | null>) {
  return {
    setupGet: async ({copyId}: {copyId: string}, context: Caller) => {
      if (context.experimental_caller.kind !== "client") return failureFor(undefined, "ACCESS_DENIED");
      const copy = await copyOf(copyId);
      return copy ? {ok: true as const, ...await service.get(copy)} : failureFor(undefined, "NOT_FOUND");
    },
    setupSet: async ({copyId, setup}: {copyId: string; setup: SetupConfig}, context: Caller) => {
      if (context.experimental_caller.kind !== "client") return failureFor(undefined, "ACCESS_DENIED");
      const copy = await copyOf(copyId);
      if (!copy) return failureFor(undefined, "NOT_FOUND");
      try { return {ok: true as const, hash: await service.set(copy, setup)}; } catch (error) { return failureFor(error, "INVALID_INPUT"); }
    },
    /**
     * The owner prepares a worktree that already exists (an agent's, say), by hand, with the same gate: the files come from the copy the
     * owner has open (`copyId`), the commands run in `target`, and only the exact setup the dialog showed (`hash`) runs.
     */
    setupRun: async ({copyId, target, hash}: {copyId: string; target: string; hash: string}, context: Caller) => {
      if (context.experimental_caller.kind !== "client") return failureFor(undefined, "ACCESS_DENIED");
      const signal = context.experimental_signal;
      const copy = await copyOf(copyId);
      if (!copy) return failureFor(undefined, "NOT_FOUND");
      const current = await service.get(copy);
      if (!current.setup.enabled) return failureFor(undefined, "SETUP_OFF");
      if (current.hash !== hash) return failureFor(undefined, "SETUP_CHANGED");
      const ran = await setupForNewWorktree(service, created(copy, signal), copy, target, hash, signal);
      if (ran.kind === "ran") return {ok: true as const, report: ran.report};
      return failureFor(undefined, ran.kind === "error" ? ran.code : ran.kind === "none" ? "SETUP_OFF" : "SETUP_CHANGED");
    },
  };
}

/**
 * After the interface made a worktree, or when the owner prepares one that exists: the setup of the new folder if the owner switched it on and confirmed it. `created` returns the
 * folder's verified root when it is a new linked worktree of `copy`, else null. An existing worktree (the branch was taken) never gets here.
 */
export async function setupForNewWorktree(service: WorktreeSetupService, created: (destination: string) => Promise<string | null>,
  copy: Copy, destination: string, confirmed: string | undefined, signal?: AbortSignal): Promise<SetupRun> {
  const root = await created(destination).catch(() => null);
  if (!root || root === copy.root) return {kind: "error", code: "INVALID_WORKTREE"};
  return service.run(copy, root, {confirmed, signal});
}

/** The git answer with the setup's outcome added (the owner's view), and the one word the operation journal keeps. */
export function withSetup(value: GitResult, ran: SetupRun): {value: GitResult; state: Operation["setup"]} {
  if (ran.kind === "none") return {value, state: undefined};
  if (ran.kind === "ran") return {value: {...value, setup: ran.report}, state: ran.report.state};
  return {value: {...value, setupSkipped: ran.kind === "error" ? "error" : "not-confirmed"}, state: ran.kind === "error" ? "error" : "not-confirmed"};
}
