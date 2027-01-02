// К3 (T1575): клиент ветки заявки на сервере. git идёт на машине репозитория (host-вход), где лежит рабочая копия треда,
// говорит BB. Ничего не повторяет: после неизвестного исхода решает ядро — host отвечает на повтор спокойно.
import type { CommandResult } from "../../core/storage/pipeline-whole-check.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { adapterError, type AdapterResult, type CallOptions } from "../../core/ports/errors.ts";
import type { BranchError, BranchResult, RequestBranchPort, RequestBranchTarget } from "../../core/ports/request-branch.ts";
import { createHostReader } from "./host-read.ts";
import { requestBranchContract } from "./request-branch-host.ts";
import { MERGE_CALL_MS } from "./result-merge-window.ts";
import { PROJECT_CHECK_MS } from "./request-result-check-host.ts";
import { CHECK_COMMAND_MS } from "./check-commands-host.ts";
import type { WholeCheckPort } from "../../core/orchestration/pipeline/whole-check.ts";

export type RequestBranchBb = Pick<BbPluginApi, "hosts" | "sdk">;

const HOST_CALL_MS = 120_000;
const READ_MS = 30_000;
const REPO_PROBLEMS = ["repo_config_not_allowed", "repo_layout_not_allowed", "repo_config_changed", "repo_config_rollback_failed"] as const;

const Thread = z.object({ environmentId: z.string().min(1).nullable() });
const Environment = z.object({ hostId: z.string().min(1), path: z.string().min(1).nullable(), branchName: z.string().nullable() });

type Method = keyof typeof requestBranchContract;
const CANCELLABLE_METHODS: readonly Method[] = ["readCopyChangedPaths", "schemeGraphBasis", "inspectCardCopy", "tidyRequestRef", "tidyAttemptHead", "reserveRequestMerge", "mergeRequestResult"];
type EnvironmentOf = (threadId: string, options: CallOptions | undefined) => Promise<AdapterResult<z.infer<typeof Environment> & { readonly environmentId: string }>>;
type Host = <M extends Method>(method: M, target: RequestBranchTarget, extra: object, mutating: boolean, options: CallOptions | undefined) => Promise<BranchResult<Accepted<M>>>;
type Input<M extends Method> = z.input<(typeof requestBranchContract)[M]["input"]>;
type Accepted<M extends Method> = Extract<z.infer<(typeof requestBranchContract)[M]["output"]>, { ok: true }>;
type WithoutTarget<T> = T extends unknown ? Omit<T, "repository" | "request"> : never;
type ProductInput = WithoutTarget<Input<"prepareProductRepository">>;
type TidyInput = WithoutTarget<Input<"tidyRequestRef">>;
type CopyProof = Omit<WithoutTarget<Input<"inspectCardCopy">>, "path">;

const fail = (error: BranchError) => ({ ok: false as const, error });
const unexpected = (mutating: boolean) =>
  fail(adapterError(mutating ? "AdapterUnknownOutcome" : "AdapterRejected", "host reply has an unexpected shape", { reason: "invalid_response" }));

/** Чтения о работе прежней попытки: ветка её копии и коммиты в ней. */
function priorWorkReads(environmentOf: EnvironmentOf, host: Host): Pick<RequestBranchPort, "branchOf" | "ahead"> {
  return {
    async branchOf(threadId, options) {
      const found = await environmentOf(threadId, options);
      return found.ok ? { ok: true, value: found.value.branchName } : found;
    },
    async ahead(target, source, base, options) {
      const done = await host("requestBranchAhead", target, { source, base }, false, options);
      return done.ok ? { ok: true, value: done.value.ahead } : done;
    },
  };
}

/** `remembered` — окружение, в котором тред видели живым: удалённый тред своего окружения уже не называет. */
/** Из ответа host — только названное поле; отказ идёт как есть. */
const picked = <T, V>(done: BranchResult<T>, pick: (value: T) => V): BranchResult<V> => (done.ok ? { ok: true, value: pick(done.value) } : done);

function toWorkspace(found: Awaited<ReturnType<EnvironmentOf>>): Awaited<ReturnType<RequestBranchPort["workspaceOf"]>> {
  if (!found.ok) return found;
  const { environmentId, hostId, path, branchName } = found.value;
  if (path === null) return fail(adapterError("AdapterRejected", "environment has no working copy"));
  return { ok: true, value: { environmentId, hostId, path, branch: branchName } };
}

function resultCommands(host: Host): WholeCheckPort["run"] {
  const cancelled = () => fail(adapterError("AdapterUnavailable", "result check stopped"));
  async function run(target: RequestBranchTarget, copy: string, head: string, commands: readonly string[], stopped: () => boolean,
    options: Parameters<WholeCheckPort["run"]>[4]) {
    const checks: CommandResult[] = [];
    const commandTails: string[] = [];
    let first: string | undefined;
    let projectTail: string | undefined;
    const projectTails: { command: string; tail: string }[] = [];
    const standalone = options !== undefined && options.projectCommand === undefined && options.projectCommands === undefined;
    for (const command of commands) {
      if (stopped()) return cancelled();
      const shared = options?.projectCommands?.includes(command);
      const project = standalone || command === options?.projectCommand || shared;
      const timeout = project ? PROJECT_CHECK_MS + 120_000 : CHECK_COMMAND_MS + READ_MS * 3;
      const done = await host("checkRequestResult", target, { phase: "run", copy, head, command, ...(project ? { projectCheck: true } : {}) }, false, { timeoutMs: timeout });
      if (!done.ok) return done;
      if (done.value.phase !== "run") return unexpected(false);
      const { exitCode, timedOut, tail, digest, durationMs } = done.value;
      if (!standalone && exitCode === null && !timedOut) return fail(adapterError("AdapterUnavailable", "command did not run"));
      const failed = exitCode !== 0 || timedOut;
      commandTails.push(failed ? tail : "");
      if (standalone || failed) first ??= tail;
      if (command === options?.projectCommand) projectTail = tail;
      if (shared) projectTails.push({ command, tail });
      checks.push({ exitCode, timedOut, ...(digest === undefined ? {} : { digest, durationMs }),
        ...(project ? { missing: done.value.missing, ...(done.value.changedPaths ? { changedPaths: done.value.changedPaths } : {}) } : {}) });
    }
    return stopped() ? cancelled() : { ok: true as const, value: { checks, tail: first ?? "", ...(commandTails.some(Boolean) ? { commandTails } : {}), ...(projectTail === undefined ? {} : { projectTail }),
      ...(projectTails.length ? { projectTails } : {}) } };
  }
  return async (target, head, commands, stopped = () => false, project) => {
    if (stopped()) return cancelled();
    const prepared = await host("checkRequestResult", target, { phase: "prepare", head, ...(project?.baselineOf ? { baselineOf: project.baselineOf } : {}) }, false, { timeoutMs: 2 * HOST_CALL_MS });
    if (!prepared.ok) return prepared;
    if (prepared.value.phase !== "prepare") return unexpected(false);
    const { copy } = prepared.value;
    try {
      return await run(target, copy, head, commands, stopped, project);
    } finally {
      await host("checkRequestResult", target, { phase: "discard", copy }, false, undefined);
    }
  };
}

export function createRequestBranch(bb: RequestBranchBb, remembered: (threadId: string) => string | undefined = () => undefined): RequestBranchPort & {
  workspaceAt(environmentId: string, options?: CallOptions): ReturnType<RequestBranchPort["workspaceOf"]>;
  readCopyChangedPaths(target: RequestBranchTarget, path: string, since: string, options?: CallOptions): Promise<BranchResult<readonly string[]>>;
  schemeGraphBasis(target: RequestBranchTarget, input: { path: string; head?: string } | { base: string; head: string }, options?: CallOptions):
    Promise<BranchResult<{ readonly base: string; readonly paths: readonly string[]; readonly added: readonly string[]; readonly inherited?: string }>>;
  inspectCardCopy(target: RequestBranchTarget, path: string, options?: CallOptions, proof?: CopyProof): Promise<AdapterResult<{ files: number; unmerged: boolean }>>;
  tidyRequestRef(target: RequestBranchTarget, input: TidyInput, options: CallOptions): Promise<BranchResult<Accepted<"tidyRequestRef">["outcome"]>>;
  tidyAttemptHead(target: RequestBranchTarget, branch: string, options: CallOptions): Promise<BranchResult<string | null>>;
  readProofCommit(target: RequestBranchTarget, sha: string): Promise<BranchResult<Accepted<"readProofCommit">>>;
  readProjectChoice(target: RequestBranchTarget, path: string, shown?: string): Promise<BranchResult<Accepted<"readProjectChoice">>>;
  reserveMerge(target: RequestBranchTarget, signal?: AbortSignal): Promise<BranchResult<Accepted<"reserveRequestMerge">>>;
  prepareProduct(target: RequestBranchTarget, input: ProductInput): Promise<BranchResult<Accepted<"prepareProductRepository">>>;
  checkResult: WholeCheckPort["run"];
  recordProjectChoice(target: RequestBranchTarget, shown: string, path: string, text: string): Promise<BranchResult<Accepted<"putRequestFile">>>;
} {
  const read = createHostReader({ defaultTimeoutMs: READ_MS });

  async function host<M extends Method>(method: M, target: RequestBranchTarget, extra: object, mutating: boolean, options: CallOptions | undefined): Promise<BranchResult<Accepted<M>>> {
    const { hostId, repository, request } = target;
    let raw: unknown;
    try {
      const client = bb.hosts.experimental_client({ contract: requestBranchContract });
      const input = { repository, request, ...extra } as Input<M>;
      const signal = CANCELLABLE_METHODS.includes(method) && options?.signal instanceof AbortSignal ? options.signal : undefined;
      raw = await client.call(method, input as never, { hostId, timeoutMs: options?.timeoutMs ?? HOST_CALL_MS, ...(signal === undefined ? {} : { signal }) });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return fail(adapterError(mutating ? "AdapterUnknownOutcome" : "AdapterUnavailable", "host call failed", { originalDetail: detail }));
    }
    const parsed = requestBranchContract[method].output.safeParse(raw);
    if (!parsed.success) return unexpected(mutating);
    const answer = parsed.data;
    if (!answer.ok) {
      const { ok: _ok, reason, ...details } = answer;
      const code = reason === "repo_config_rollback_failed" ? "AdapterUnknownOutcome" : "AdapterRejected";
      const error = adapterError(code, `request branch refused: ${reason}`, { originalDetail: reason });
      const refused = REPO_PROBLEMS.find((known) => known === reason);
      return refused === undefined ? fail(error) : fail({ ...error, repoRefusal: { refused, ...details } });
    }
    return { ok: true, value: answer as Accepted<M> };
  }
  const reserveMerge = (target: RequestBranchTarget, signal?: AbortSignal) =>
    host("reserveRequestMerge", target, { remainingMs: MERGE_CALL_MS }, false, { signal, timeoutMs: READ_MS });

  /** Окружение треда, как его называет хост; копии у него может уже не быть. */
  async function environmentOf(threadId: string, options: CallOptions | undefined): Promise<AdapterResult<z.infer<typeof Environment> & { readonly environmentId: string }>> {
    const thread = await read(options, (signal) => bb.sdk.threads.get({ threadId, signal }));
    const seen = thread.ok ? Thread.safeParse(thread.value) : undefined;
    const environmentId = seen?.data?.environmentId ?? remembered(threadId);
    if (environmentId === undefined) {
      if (!thread.ok) return thread;
      return seen?.success ? fail(adapterError("AdapterRejected", "thread has no environment")) : unexpected(false);
    }
    return readEnvironment(environmentId, options);
  }

  async function readEnvironment(environmentId: string, options: CallOptions | undefined): ReturnType<EnvironmentOf> {
    const found = await read(options, (signal) => bb.sdk.environments.get({ environmentId, signal }));
    if (!found.ok) return found;
    const environment = Environment.safeParse(found.value);
    return environment.success ? { ok: true, value: { ...environment.data, environmentId } } : unexpected(false);
  }

  return {
    readProofCommit: (target: RequestBranchTarget, sha: string) => host("readProofCommit", target, {sha}, false, undefined),
    readProjectChoice: (target: RequestBranchTarget, path: string, shown?: string) =>
      host("readProjectChoice", target, { path, shown }, false, undefined),
    prepareProduct: (target: RequestBranchTarget, input: ProductInput) =>
      host("prepareProductRepository", target, input, true, undefined),
    checkResult: resultCommands(host),
    recordProjectChoice: (target: RequestBranchTarget, shown: string, path: string, text: string) =>
      host("putRequestFile", target, { expected: shown, path, text, message: "Империум: решение о новом проекте", author: null }, true, undefined),
    async open(target, base, options) {
      const done = await host("openRequestBranch", target, { base }, true, options);
      if (!done.ok) return done;
      const { branch, head, created } = done.value;
      return { ok: true, value: { branch, head, created } };
    },
    async merge(target, source, options) {
      const done = await host("mergeIntoRequestBranch", target, { source, ...(options?.discussion ? { discussion: options.discussion } : {}),
        ...(options?.protection ? { protection: options.protection } : {}) }, true, options);
      if (!done.ok) return done;
      const { ok: _ok, ...outcome } = done.value;
      return { ok: true, value: outcome };
    },
    async author(target, options) {
      const done = await host("requestBranchAuthor", target, {}, false, options);
      return done.ok ? { ok: true, value: done.value.author } : done;
    },
    reserveMerge,
    async mergeResult(target, into, author, shown, options) {
      const signal = options?.signal instanceof AbortSignal ? options.signal : undefined;
      const reserved = options?.ticket === undefined ? await reserveMerge(target, signal) : undefined;
      if (reserved?.ok === false) return reserved;
      const ticket = options?.ticket ?? reserved?.value.ticket;
      const input = { into, author, ticket, remainingMs: options?.remainingMs ?? MERGE_CALL_MS, ...(shown === undefined ? {} : { head: shown }) };
      const done = await host("mergeRequestResult", target, input, true, { ...options, timeoutMs: MERGE_CALL_MS });
      if (!done.ok) return done;
      const { ok: _ok, ...outcome } = done.value;
      return { ok: true, value: outcome };
    },
    async resultMerged(target, into, commit, options) {
      const done = await host("requestResultMerged", target, { into, head: commit }, false, options);
      if (!done.ok) return done;
      const { merged, author, hooksSkipped } = done.value;
      return { ok: true, value: { merged, author, hooksSkipped } };
    },
    async cardScope(target, head, inherited, options) {
      return picked(await host("cardScope", target, { head, ...(inherited === undefined ? {} : { inherited }) }, false, options), (value) => value.files);
    },
    async changes(target, path, since, options) {
      const submitted = options?.submittedHead === undefined ? {} : { submittedHead: options.submittedHead };
      return picked(await host("copyChanges", target, { path, since, ...submitted }, false, options), (value) => value.changes);
    },
    async readCopyChangedPaths(target, path, since, options) {
      return picked(await host("readCopyChangedPaths", target, { path, since }, false, options), value => value.paths);
    },
    async schemeGraphBasis(target, input, options) {
      return picked(await host("schemeGraphBasis", target, input, false, options), ({ base, paths, added, inherited }) => ({ base, paths, added, ...(inherited && { inherited }) }));
    },
    async specialistEvidence(target, path, head) {
      return picked(await host("specialistEvidence", target, { path, head }, false, undefined), ({ runHead, base, diff }) => ({ runHead, base, diff }));
    },
    async head(target, options) {
      const done = await host("requestBranchHead", target, {}, false, options);
      return done.ok ? { ok: true, value: done.value.head } : done;
    },
    async put(target, path, text, message, author, options) {
      const done = await host("putRequestFile", target, { path, text, message, author, ...(options?.resultBase === undefined ? {} : { resultBase: options.resultBase }) }, true, options);
      return done.ok ? { ok: true, value: { head: done.value.head } } : done;
    },
    async workspaceOf(threadId, options) {
      return toWorkspace(await environmentOf(threadId, options));
    },
    async workspaceAt(environmentId, options) {
      return toWorkspace(await readEnvironment(environmentId, options));
    },
    async inspectCardCopy(target, path, options, proof) {
      return picked(await host("inspectCardCopy", target, { path, ...proof }, false, options), ({ files, unmerged }) => ({ files, unmerged }));
    },
    async tidyRequestRef(target, input, options) {
      return picked(await host("tidyRequestRef", target, input, true, options), ({ outcome }) => outcome);
    },
    async tidyAttemptHead(target, branch, options) {
      return picked(await host("tidyAttemptHead", target, { branch }, false, options), ({ head }) => head);
    },
    ...priorWorkReads(environmentOf, host),
    async commit(target, path, message, author, keep, options) {
      const since = options?.since;
      const done = await host("commitCardWork", target, { path, message, author, keep: [...keep], ...(since === undefined ? {} : { since }) }, true, options);
      if (!done.ok) return done;
      const { ok: _ok, ...outcome } = done.value;
      return { ok: true, value: outcome };
    },
  };
}
