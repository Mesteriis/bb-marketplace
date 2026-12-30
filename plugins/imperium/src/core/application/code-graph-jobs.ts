import { graphBuilderSetting } from "../storage/code-graph-settings.ts";
import type { BuildAnswer, CodeGraphBuilder, ProjectSource } from "../ports/code-graph.ts";
import type { AbortSignalLike } from "../ports/errors.ts";
import {
  beginGraphCleanup, beginGraphJob, deferPendingGraph, discardPendingGraph, finishGraphJob, forgetGraphSource, graphBuildersToRun, GRAPH_SOURCE_CHECK_MS,
  nextGraphWork, observeGraphHead, retryGraphJob, settleGraphBuilder, settleGraphCleanup, type GraphJob, type GraphLease,
} from "../storage/code-graph.ts";
import { sha256Hex } from "../storage/hash-chain.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import { tryOptionalWrite, type Tx, type UnitOfWork } from "../storage/unit-of-work.ts";

export { queueGraph, nextGraphJob, recoverGraphJobs, type GraphJob } from "../storage/code-graph.ts";

interface GraphSource {
  readonly bindingId: string;
  readonly source: ProjectSource;
  readonly commit: string;
}

export interface CodeGraphJobsDeps {
  readonly uow: UnitOfWork;
  readonly builders: readonly CodeGraphBuilder[];
  forgetProject?(job: GraphJob): Promise<void>;
  enabled?(reader: SqlReader, hostId: string, builder: string): boolean;
  now(): number;
  newId(): string;
  /** null — источник действительно исчез, undefined — хост не подтвердил его состояние. */
  resolve(job: GraphJob): Promise<GraphSource | null | undefined>;
  /** По истечении срока отменяет работу и ждёт её остановки; undefined обозначает истёкший срок. */
  within(ms: number, work: (signal: AbortSignalLike) => Promise<BuildAnswer>): Promise<BuildAnswer | undefined>;
}

const sourceKey = ({ hostId, path }: ProjectSource): string => sha256Hex(JSON.stringify([hostId, path]));

async function resolve(deps: CodeGraphJobsDeps, job: GraphJob): Promise<GraphSource | null | undefined> {
  try { return await deps.resolve(job); }
  catch { return undefined; }
}

interface BuildResult {
  readonly answer: BuildAnswer;
  readonly current: GraphSource | null | undefined;
}

async function build(deps: CodeGraphJobsDeps, builder: CodeGraphBuilder, job: GraphJob, lease: GraphLease, source: ProjectSource): Promise<BuildResult> {
  let answer: BuildAnswer;
  try {
    answer = await deps.within(120_000, signal => builder.build({ projectId: job.projectId, source, commit: lease.commit }, signal))
      ?? { ok: false, code: "timed_out", detail: "Истёк срок перестройки" };
  } catch {
    answer = { ok: false, code: "failed", detail: "Ошибка построителя" };
  }
  return { answer, current: await resolve(deps, job) };
}

function saveBuild(tx: Tx, lease: GraphLease, builder: string, { answer, current }: BuildResult, now: number): boolean {
  if (current === undefined) return false;
  if (current === null) return forgetGraphSource(tx, lease, false, now);
  if (current.bindingId !== lease.bindingId || sourceKey(current.source) !== lease.sourceKey) return forgetGraphSource(tx, lease, true, now);
  if (!settleGraphBuilder(tx, lease, builder, answer, now)) return false;
  observeGraphHead(tx, lease, current.commit, now);
  return true;
}

/** Один вызов обслуживает одну перестройку или одну уборку. Рабочий такт заявок его не ждёт. */
export function createCodeGraphJobs(deps: CodeGraphJobsDeps): { tick(): Promise<void> } {
  let busy = false;
  let releasePending: ((tx: Tx) => void) | undefined;

  function release(finish: (tx: Tx) => void): void {
    releasePending = finish;
    if (deps.uow.run(finish, { immediate: true }).ok) releasePending = undefined;
  }

  async function cleanup(job: GraphJob): Promise<void> {
    const token = deps.newId();
    const claimed = deps.uow.run(tx => beginGraphCleanup(tx, job, token), { immediate: true });
    if (!claimed.ok || !claimed.value) return;
    const tasks = deps.forgetProject === undefined ? deps.builders.map(async builder => builder.forget(job.projectId)) : [deps.forgetProject(job)];
    const results = await Promise.allSettled(tasks);
    const removed = results.every(result => result.status === "fulfilled");
    release(tx => settleGraphCleanup(tx, job, token, removed, deps.now()));
  }

  async function buildAll(job: GraphJob, lease: GraphLease, source: ProjectSource, builders: readonly { readonly builder: CodeGraphBuilder; readonly setting: string | undefined }[]): Promise<void> {
    let remaining = builders.length;
    if (remaining === 0) {
      release(tx => finishGraphJob(tx, lease));
      return;
    }
    let retryEarlier = false;
    await Promise.all(builders.map(async ({ builder, setting }) => {
      const result = await build(deps, builder, job, lease, source);
      const persist = (tx: Tx, now: number): boolean =>
        deps.enabled?.(tx, source.hostId, builder.id) === false ||
        graphBuilderSetting(tx, source.hostId, builder.id) !== setting || saveBuild(tx, lease, builder.id, result, now);
      if (--remaining > 0) {
        try {
          const saved = deps.uow.run(tx => persist(tx, deps.now()), { immediate: true });
          if (!saved.ok || !saved.value) retryEarlier = true;
        } catch {
          retryEarlier = true;
        }
        return;
      }

      release(tx => {
        const now = deps.now();
        let accepted = false;
        const saved = tryOptionalWrite(tx, () => { accepted = persist(tx, now); });
        const completed = !retryEarlier && saved && accepted;
        if (!completed) retryGraphJob(tx, lease, now);
        finishGraphJob(tx, lease, completed);
      });
    }));
  }

  async function tick(): Promise<void> {
    if (busy || deps.builders.length === 0) return;
    busy = true;
    try {
      if (releasePending !== undefined) {
        release(releasePending);
        if (releasePending !== undefined) return;
      }
      const next = deps.uow.read(reader => nextGraphWork(reader, deps.now()));
      if (next === undefined) return;
      const { cleanup: cleaning, ...job } = next;
      if (cleaning === 1) return await cleanup(job);
      const location = await resolve(deps, job);
      if (location == null) {
        deps.uow.run(tx => location === null ? discardPendingGraph(tx, job, deps.now()) : deferPendingGraph(tx, job, deps.now()), { immediate: true });
        return;
      }
      const claim = deps.uow.run(tx => {
        const eligible = deps.builders.filter(builder => deps.enabled?.(tx, location.source.hostId, builder.id) !== false);
        const source = { bindingId: location.bindingId, sourceKey: sourceKey(location.source), commit: location.commit };
        const ids = new Set(graphBuildersToRun(tx, job, source, eligible.map(builder => builder.id)));
        const builders = eligible.filter(builder => ids.has(builder.id));
        const lease = beginGraphJob(tx, job, { ...source, token: deps.newId(), hostId: location.source.hostId,
          sourceCheckAfter: deps.now() + GRAPH_SOURCE_CHECK_MS }, builders.map(builder => builder.id));
        if (lease === undefined) deferPendingGraph(tx, job, deps.now());
        return lease === undefined ? undefined : { lease, builders: builders.map(builder => ({
          builder, setting: graphBuilderSetting(tx, location.source.hostId, builder.id),
        })) };
      }, { immediate: true });
      if (!claim.ok || claim.value === undefined) return;
      await buildAll(job, claim.value.lease, location.source, claim.value.builders);
    } finally {
      busy = false;
    }
  }
  return { tick };
}
