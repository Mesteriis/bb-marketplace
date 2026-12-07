// The mechanics of a radar run shared by the watch of the law (R1) and the search of opportunities (R2): a request with
// its lifetime, the agent's thread opened within a minute or given up, the tool call accepted only from its own thread
// and project, refused calls counted apart from refused items, one run of each kind at a time, an expired run read as
// expired and written so only by the next start, a scheduled run that cannot start written to the journal.
import { noPersonalProject } from "../agent-run/personal.ts";
import { maxRefusalStreak, type AgentRequest, type RadarRun, type RunKind } from "../../../core/radar/contract.ts";
import { madridDay } from "../../../core/radar/schedule.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { RadarStore } from "./store.ts";
import { requestIdOf, refusedArguments, spawnTimeoutMs, spawnWithin, type ToolAnswer } from "../agent-run/spawn.ts";

export { requestIdOf, refusedArguments, spawnTimeoutMs, type ToolAnswer };

export class RadarError extends Error {
  readonly code: "invalid" | "conflict" | "not_found" | "forbidden";
  constructor(code: RadarError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type Role = "researcher" | "verifier";
/** The role in the thread's plugin metadata: it decides which tool the thread is offered. */
export type ThreadRole = Role | "opportunity_researcher" | "opportunity_verifier";
/** `parentThreadId` — the radar's main chat: every run's thread is its subthread; `null` — none could be had. */
export type SpawnRequest = { projectId: string; providerId: string; model: string; title: string; prompt: string; role: ThreadRole; requestId: string;
  parentThreadId: string | null };
export type RunCoreDeps = {
  db: ImportDatabase; store: RadarStore;
  /** BB's personal project, where every agent thread opens (agent-run/personal.ts); `null` — BB named none. */
  agentProject(): Promise<string | null>;
  spawn(request: SpawnRequest): Promise<{ threadId: string }>;
  /** Stops a thread BB opened after its run had already given up on it. */
  stop(threadId: string): Promise<void>;
  /** Resolves after `ms`: how long a start waits for BB to open a thread. */
  delay(ms: number): Promise<void>;
  now(): Date;
  /** The main chat the run's threads open under (created when missing); a failure opens them without a parent. */
  parent?(note: (text: string) => void): Promise<string | null>;
  /** A run finished: the main chat's summary is refreshed. */
  settled?(run: RadarRun): void;
};
export type ToolContext = { threadId: string; projectId: string };

export const unavailableRequest = "Запрос радара недоступен для этого треда или истёк.";
const activeStatuses = new Set<RadarRun["status"]>(["researching", "verifying"]);
const note = (text: string) => text.slice(0, 500);
export const requestOf = (run: RadarRun) => run.status === "verifying" ? run.verifier : run.researcher;
const closeRequest = (request: AgentRequest | null) => request && { ...request, closed: true };
export const emptyCounts = () => ({ proposed: 0, verified: 0, rejected: 0, duplicates: 0, droppedSources: 0, pushed: 0 });

const roleWords: Record<Role, string> = { researcher: "исследователь", verifier: "проверяющий" };

/** `label` — the kind in the subthreads' titles («Радар · законы · исследователь · 05.12.2026»). */
export function createRunCore(deps: RunCoreDeps, kind: RunKind, threads: Record<Role, { role: ThreadRole }>, items: string, label: string) {
  const { store } = deps;
  let starting = false;
  const iso = () => deps.now().toISOString();
  const conflict = () => new RadarError("conflict", kind === "watch" ? "Прогон радара уже идёт: дождитесь его завершения."
    : "Поиск возможностей уже идёт: дождитесь его завершения.");

  const isActive = (run: RadarRun, at = iso()) => activeStatuses.has(run.status) && (requestOf(run)?.expiresAt ?? "") > at;
  /** As the owner reads it: an active run past its request's lifetime is expired. Writes nothing. */
  const shown = (run: RadarRun): RadarRun => activeStatuses.has(run.status) && !isActive(run) ? { ...run, status: "expired" } : run;
  const runs = (limit = 10) => store.runs(limit, kind);
  const active = () => runs().find(run => isActive(run)) ?? null;

  function request(model: string, projectId: string): AgentRequest {
    const ttl = store.settings().requestTtlMinutes * 60_000;
    return { requestId: crypto.randomUUID(), projectId, threadId: null, model, expiresAt: new Date(deps.now().getTime() + ttl).toISOString(), closed: false,
      refusals: { total: 0, streak: 0, reasons: [] } };
  }

  function finish(run: RadarRun, status: RadarRun["status"], extra: string[] = []): RadarRun {
    const done = { ...run, status, finishedAt: iso(), notes: [...run.notes, ...extra.map(note)].slice(-20),
      researcher: closeRequest(run.researcher), verifier: closeRequest(run.verifier) };
    store.putRun(done);
    store.record("radar", "radar.finish", { run: run.id, kind, status });
    deps.settled?.(done);
    return done;
  }

  /** Opens the agent's thread; a start BB does not answer within `spawnTimeoutMs` fails the run, and a thread that
   * opens after that is stopped: a hung start never blocks the radar. */
  async function spawnFor(run: RadarRun, role: Role, prompt: string): Promise<RadarRun> {
    const settings = store.settings();
    const own = (role === "researcher" ? run.researcher : run.verifier)!;
    const who = role === "researcher" ? "исследователя" : "проверяющего";
    // The main chat (made when missing) and the thread start share one window: a hung BB never holds the radar.
    const notes: string[] = [];
    const started = (async () => {
      const parentThreadId = deps.parent ? await deps.parent(text => notes.push(text)).catch(() => {
        notes.push("Основной чат радара недоступен: тред открыт без него.");
        return null;
      }) : null;
      return deps.spawn({ projectId: own.projectId, providerId: settings.providerId, model: own.model, prompt, role: threads[role].role,
        requestId: own.requestId, parentThreadId,
        title: `Радар · ${label} · ${roleWords[role]} · ${madridDay(deps.now()).split("-").reverse().join(".")}` });
    })();
    const outcome = await spawnWithin(started, deps);
    const stored = store.run(run.id) ?? run;
    const latest = notes.length ? { ...stored, notes: [...stored.notes, ...notes.map(note)].slice(-20) } : stored;
    if (outcome.kind === "timeout") return finish(latest, "failed", [`BB не ответил на запуск треда ${who} за ${spawnTimeoutMs / 1000} с.`]);
    if (outcome.kind === "failed") return finish(latest, "failed", [`BB не открыл тред ${who}.`]);
    const bound = role === "researcher" ? { ...latest, researcher: { ...latest.researcher!, threadId: outcome.threadId } }
      : { ...latest, verifier: { ...latest.verifier!, threadId: outcome.threadId } };
    store.putRun(bound);
    return bound;
  }

  /** A refused call of an agent's tool, kept on its request apart from refused items (the first 20 reasons and journal
   * rows, then only the count); it also means the agent did reach its sources. Refused calls in a row past the limit
   * close the request: the run fails instead of waiting for the request's lifetime. */
  function refuse(run: RadarRun, role: Role, reason: string, text: string): ToolAnswer {
    const latest = store.run(run.id) ?? run;
    const mine = (role === "researcher" ? latest.researcher : latest.verifier)!;
    const { total, streak, reasons } = mine.refusals;
    const kept = reasons.length < 20;
    const refusals = { total: total + 1, streak: streak + 1, reasons: kept ? [...reasons, reason.slice(0, 1000)] : reasons };
    const updated: RadarRun = role === "researcher" ? { ...latest, researcher: { ...mine, refusals } } : { ...latest, verifier: { ...mine, refusals } };
    store.putRun(updated);
    if (kept) store.record("radar", "radar.refused", { run: run.id, kind, role });
    if (refusals.streak >= maxRefusalStreak) {
      finish(updated, "failed", [`Сбой: агент не смог сдать ${role === "researcher" ? items : "вердикты"} (${maxRefusalStreak} отказов аргументов подряд).`]);
    }
    return { ok: false, text };
  }
  /** An accepted call ends a run of refusals. */
  function accepted(run: RadarRun, role: Role): RadarRun {
    const mine = (role === "researcher" ? run.researcher : run.verifier)!;
    if (!mine.refusals.streak) return run;
    const refusals = { ...mine.refusals, streak: 0 };
    const updated: RadarRun = role === "researcher" ? { ...run, researcher: { ...mine, refusals } } : { ...run, verifier: { ...mine, refusals } };
    store.putRun(updated);
    return updated;
  }
  const refusedBefore = (run: RadarRun, role: Role) => ((role === "researcher" ? run.researcher : run.verifier)?.refusals.total ?? 0) > 0;

  /** Creates the run and opens the researcher's thread with the task `prompt` builds for the new request. */
  async function begin(trigger: RadarRun["trigger"], prompt: (requestId: string) => string): Promise<RadarRun> {
    if (starting || active()) throw conflict();
    starting = true;
    try {
      const project = await deps.agentProject().catch(() => null);
      if (!project) throw new RadarError("invalid", noPersonalProject);
      const settings = store.settings();
      const run = registryTransaction(deps.db, () => {
        if (active()) throw conflict();
        for (const stale of runs().filter(row => activeStatuses.has(row.status))) finish(stale, "expired", ["Срок запроса истёк."]);
        const created: RadarRun = { id: crypto.randomUUID(), kind, trigger, startedAt: iso(), finishedAt: null, status: "researching",
          researcher: request(settings.researcherModel, project), verifier: null, counts: emptyCounts(), rejections: [], notes: [], archived: false, announced: false };
        store.putRun(created);
        store.record("radar", "radar.start", { run: created.id, kind, trigger });
        return created;
      });
      return await spawnFor(run, "researcher", prompt(run.researcher!.requestId));
    } finally {
      starting = false;
    }
  }

  /** Hands the batch to the verifier: closes the researcher's request and opens the verifier's thread. */
  async function toVerifier(run: RadarRun, prompt: (requestId: string) => string): Promise<RadarRun> {
    // The verifier opens in BB's personal project — also for a run whose researcher opened in a project chosen before
    // (each request keeps its own project, which its tools are checked against). After the wait the run is read again:
    // only a run still with its researcher moves on (a second final batch meanwhile changes nothing).
    // `prompt` reads the batch only now, after the wait: a batch of the same researcher accepted meanwhile reaches the
    // verifier too (small slice 7, item 11). With no personal project named the run ends here, nothing is started (item 13).
    const project = await deps.agentProject().catch(() => null);
    const current = runs().find(row => row.id === run.id) ?? run;
    if (current.status !== "researching") return current;
    if (!project) return finish(current, "not_configured", [noPersonalProject]);
    const settings = store.settings();
    const next: RadarRun = { ...current, status: "verifying", researcher: closeRequest(current.researcher),
      verifier: request(settings.verifierModel, project) };
    store.putRun(next);
    return spawnFor(next, "verifier", prompt(next.verifier!.requestId));
  }

  /** The run whose open request of this role carries the id, called from its own thread and project. */
  function own(requestId: string, role: Role, context: ToolContext) {
    const run = runs().find(row => (role === "researcher" ? row.researcher : row.verifier)?.requestId === requestId);
    const mine = run && (role === "researcher" ? run.researcher : run.verifier);
    const status = role === "researcher" ? "researching" : "verifying";
    if (!run || !mine || run.status !== status || !isActive(run) || mine.closed || mine.threadId !== context.threadId
      || mine.projectId !== context.projectId) return null;
    return run;
  }

  /** The active run whose open request belongs to this thread. */
  const ofThread = (threadId: string) => runs().find(row => isActive(row) && requestOf(row)?.threadId === threadId && !requestOf(row)?.closed) ?? null;

  /** A scheduled run that does not start is said in the journal of runs, never swallowed. */
  function missed(status: "not_configured" | "skipped", text: string) {
    store.putRun({ id: crypto.randomUUID(), kind, trigger: "schedule", startedAt: iso(), finishedAt: iso(), status, researcher: null,
      verifier: null, counts: emptyCounts(), rejections: [], notes: [text], archived: false, announced: true });
    store.record("radar", `radar.${status}`, { kind });
  }

  /** The schedule's slot came: start, or write why not. */
  async function scheduled(start: () => Promise<RadarRun>) {
    try {
      await start();
    } catch (error) {
      if (error instanceof RadarError && error.message === noPersonalProject) {
        missed("not_configured", `${noPersonalProject} Прогон по расписанию не запущен.`);
        return;
      }
      if (!(error instanceof RadarError && error.code === "conflict")) throw error;
      missed("skipped", "Пропущено: прогон уже идёт.");
    }
  }
  const lastScheduledAt = () => store.runs(50, kind).find(run => run.trigger === "schedule")?.startedAt ?? null;

  return { iso, isActive, shown, active, runs, finish, refuse, accepted, refusedBefore, begin, toVerifier, own, ofThread, scheduled, lastScheduledAt };
}
export type RunCore = ReturnType<typeof createRunCore>;
