// The radar's main chat: one BB thread per Ledger, the parent of every run's subthreads. Its current state is the header
// row (`radar.header`, read by the app's thread header; no agent turn). Into its timeline Ledger writes at most one
// record per finished run, never while the chat's agent works (records wait for it to be idle and merge), never twice
// (the run keeps `announced`), with the chat's rules and the texts inside a marked data block. Ledger never clears its
// context. Only an explicit «no such thread» or an archived/deleted thread makes a new main chat; any other failure,
// or a start BB does not answer in time, opens the run's threads without a parent, written to the journal.
import { runRecord, mainChatTask } from "../../../core/radar/summary.ts";
import type { RadarRun } from "../../../core/radar/contract.ts";
import { noPersonalProject } from "../agent-run/personal.ts";
import type { RadarStore } from "./store.ts";

export const mainChatTitle = "Ledger · Фискальный радар";
/** How long a start of the main chat may take before the run goes on without it. */
export const mainThreadTimeoutMs = 20_000;
/** `projectId` — the project the thread lives in (absent when BB does not say). */
export type MainThreadState = { status: string; archivedAt: number | null; deletedAt: number | null; projectId?: string | null };
export type MainThreadHost = {
  /** The thread as BB knows it; throws when BB does not answer or says there is no such thread. */
  get(threadId: string): Promise<MainThreadState>;
  spawn(request: { projectId: string; providerId: string; model: string; title: string; prompt: string }): Promise<{ threadId: string }>;
  send(threadId: string, text: string): Promise<void>;
  archive(threadId: string): Promise<void>;
  stop(threadId: string): Promise<void>;
};

/** BB's «no such thread»: a not-found code or status; anything else is a passing failure. */
export function missingThread(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { code, status, message } = error as { code?: unknown; status?: unknown; message?: unknown };
  return code === "not_found" || status === 404 || (typeof message === "string" && /\bnot[ _-]?found\b/iu.test(message));
}
/**
 * A failure of the moment (BB unreachable, timing out, failing inside — said by its code or HTTP status): not BB's answer —
 * asked again, never counted. An error that says nothing (no code, no status) is counted as a refusal: the limit of five
 * holds for it too, so an unexplained failure is not asked forever.
 */
export function momentaryFailure(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  if (typeof status === "number") return status >= 500 || status === 408 || status === 429;
  return ["unavailable", "timeout", "internal", "handler_error", "rate_limited", "aborted"].includes(String(code));
}
const busy = new Set(["active", "starting", "pending", "stopping"]);
/** Scheduled runs that ask BB again to archive a run's threads before the radar gives up on them. */
export const archiveTryLimit = 5;

export function createMainThread(deps: { store: RadarStore; host: MainThreadHost; now(): Date; delay(ms: number): Promise<void>;
  /** BB's personal project, where the main chat opens like every agent thread (agent-run/personal.ts). */
  agentProject(): Promise<string | null>;
  /** The titles of what a run made new, for its record. */
  newTitles(run: RadarRun): string[] }) {
  const { store } = deps;
  let ensuring: Promise<{ threadId: string | null; created: boolean }> | null = null;
  let announcing = Promise.resolve();
  const record = (action: string, detail: object) => {
    try {
      store.record("radar", action, detail);
    } catch {
      // the profile is closed (a reload): nothing to write to
    }
  };

  async function create(note: (text: string) => void, previous: string | null): Promise<{ threadId: string | null; created: boolean }> {
    const projectId = await deps.agentProject().catch(() => null);
    if (!projectId) {
      note(`Основной чат радара не создан: ${noPersonalProject}`);
      return { threadId: null, created: false };
    }
    const settings = store.settings();
    const started = deps.host.spawn({ projectId, providerId: settings.providerId, model: settings.researcherModel,
      title: mainChatTitle, prompt: mainChatTask });
    const outcome = await Promise.race([started.then(value => value.threadId, () => null),
      deps.delay(mainThreadTimeoutMs).then(() => "timeout" as const)]);
    if (outcome === "timeout" || outcome === null) {
      if (outcome === "timeout") void started.then(value => deps.host.stop(value.threadId), () => undefined).catch(() => undefined);
      note("Основной чат радара не создан: тред открыт без него, следующий прогон попробует снова.");
      record("radar.mainThread.unavailable", { reason: outcome === "timeout" ? "timeout" : "spawn failed" });
      return { threadId: null, created: false };
    }
    store.saveSettings({ ...store.settings(), mainThreadId: outcome });
    if (previous) {
      note("Основной чат радара был удалён или в архиве: создан новый.");
      record("radar.mainThread.replaced", { previous, threadId: outcome });
    } else record("radar.mainThread.created", { threadId: outcome });
    return { threadId: outcome, created: true };
  }

  /** The live main chat; `null` — none now (the run goes on without a parent). */
  function ensure(note: (text: string) => void = () => undefined): Promise<{ threadId: string | null; created: boolean }> {
    ensuring ??= (async () => {
      const current = store.settings().mainThreadId;
      if (!current) return create(note, null);
      let state: MainThreadState | null = null;
      try {
        state = await deps.host.get(current);
      } catch (error) {
        if (!missingThread(error)) {
          note("Основной чат радара не ответил: тред открыт без него.");
          record("radar.mainThread.unavailable", { reason: "get failed" });
          return { threadId: null, created: false };
        }
      }
      if (state && state.archivedAt === null && state.deletedAt === null) {
        // A main chat opened before in a project's copy of a repository (before every agent thread moved to BB's personal
        // project) is replaced by one in the personal project; the earlier one is left as it is, never archived.
        const personal = state.projectId ? await deps.agentProject().catch(() => null) : null;
        if (!personal || state.projectId === personal) return { threadId: current, created: false };
        // Said after BB has opened the new chat; a failure says its own reason (small slice 7, item 12).
        const made = await create(note, null);
        if (made.created) {
          record("radar.mainThread.moved", { previous: current, threadId: made.threadId });
          note("Основной чат радара открыт заново в личном проекте BB; прежний тред остался в проекте, где был открыт.");
        }
        return made;
      }
      return create(note, current);
    })().finally(() => { ensuring = null; });
    return ensuring;
  }

  /** Writes one record for the finished runs not written yet, when the chat's agent is idle; otherwise they wait. */
  function announce() {
    announcing = announcing.then(async () => {
      const due = store.runs(50).filter(run => !run.announced && run.finishedAt !== null).reverse();
      if (!due.length) return;
      const settings = store.settings();
      const mark = () => { for (const run of due) store.putRun({ ...(store.run(run.id) ?? run), announced: true }); };
      if (!settings.announceRuns || !settings.mainThreadId) return mark();
      const state = await deps.host.get(settings.mainThreadId).catch(() => null);
      if (!state || state.archivedAt !== null || state.deletedAt !== null) return;
      if (busy.has(state.status)) return;
      await deps.host.send(settings.mainThreadId, runRecord(due.map(run => ({ run, titles: deps.newTitles(run) }))));
      mark();
      record("radar.mainThread.record", { runs: due.length });
    }).catch(error => record("radar.mainThread.failed", { reason: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
    return announcing;
  }

  /** Archives the subthreads of runs finished more than the setting's days ago (by default never). */
  async function archiveOld() {
    const days = store.settings().archiveAfterDays;
    if (days === null) return;
    const edge = new Date(deps.now().getTime() - days * 86_400_000).toISOString();
    for (const run of store.runs(200).filter(row => !row.archived && !row.archiveGaveUp && row.finishedAt !== null && row.finishedAt < edge)) {
      // A run is archived only when each of its threads is: a temporary refusal leaves it for the next run, which asks again
      // only for the threads BB does not show archived yet.
      let all = true;
      let refused = false;
      for (const id of [run.researcher?.threadId, run.verifier?.threadId]) {
        if (!id) continue;
        const state = await deps.host.get(id).catch(error => missingThread(error) ? "gone" as const : null);
        if (state === "gone" || (state && (state.archivedAt !== null || state.deletedAt !== null))) continue;
        try {
          await deps.host.archive(id);
        } catch (error) {
          if (missingThread(error)) continue;
          all = false;
          if (!momentaryFailure(error)) refused = true;
        }
      }
      if (all) store.putRun({ ...run, archived: true });
      else if (!refused) {
        // Said once per run: the next runs ask again quietly.
        if (!run.archiveDelayed) {
          store.putRun({ ...run, archiveDelayed: true });
          record("radar.mainThread.archiveLater", { run: run.id });
        }
      }
      else {
        // A refusal that does not pass: after the limit the run stays not archived, said once, and never asked again.
        const tries = (run.archiveTries ?? 0) + 1;
        const gaveUp = tries >= archiveTryLimit;
        store.putRun({ ...run, archiveTries: tries, ...gaveUp ? { archiveGaveUp: true as const } : {} });
        record(gaveUp ? "radar.mainThread.archiveGaveUp" : "radar.mainThread.archiveRetry", { run: run.id, tries });
      }
    }
  }

  return {
    ensure: async () => {
      const notes: string[] = [];
      const { threadId, created } = await ensure(text => notes.push(text));
      if (!threadId) throw new Error(notes[0] ?? "Основной чат радара не создан: выберите проект BB.");
      return { threadId, created };
    },
    parent: async (note: (text: string) => void) => (await ensure(note)).threadId,
    announce, archiveOld,
    /** Whether the thread is the current main chat (the header row shows only there). */
    isMain: (threadId: string) => store.settings().mainThreadId === threadId,
  };
}
export type MainThread = ReturnType<typeof createMainThread>;
