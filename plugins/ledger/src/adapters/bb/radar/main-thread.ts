// The radar's main chat: one BB thread per Ledger, the parent of every run's subthreads, holding only the current
// summary. BB gives a plugin no way to write into a thread without a turn, nor to replace its own earlier message
// (`threads.editMessage` re-runs a turn and cuts what came after), so each summary is a new message: before it the
// chat's agent context is cleared (`threads.clearContext`), the summary says the earlier ones are void, and the chat's
// agent answers one line. A summary equal to the last one is not sent again. A main chat archived or deleted is
// replaced by a new one, written to the radar's journal; nothing here breaks a run.
import { madridDay } from "../../../core/radar/schedule.ts";
import { mainChatTask, radarSummary, type SummaryInput } from "../../../core/radar/summary.ts";
import type { RadarStore } from "./store.ts";

export const mainChatTitle = "Ledger · Фискальный радар";
export type MainThreadHost = {
  /** The thread as BB knows it; `null` — not found. */
  get(threadId: string): Promise<{ archivedAt: number | null; deletedAt: number | null } | null>;
  spawn(request: { projectId: string; providerId: string; model: string; title: string; prompt: string }): Promise<{ threadId: string }>;
  clearContext(threadId: string): Promise<void>;
  send(threadId: string, text: string): Promise<void>;
  archive(threadId: string): Promise<void>;
};

export function createMainThread(deps: { store: RadarStore; host: MainThreadHost; now(): Date;
  /** Ledger's data for the summary (the moment and the day are added here). */
  data(): Promise<Omit<SummaryInput, "at" | "today">> }) {
  const { store } = deps;
  let ensuring: Promise<{ threadId: string; created: boolean }> | null = null;
  let lastSent: { threadId: string; text: string } | null = null;
  let refreshing = Promise.resolve();

  const moment = () => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit" }).format(deps.now()).replace(",", "");
  async function summary() {
    return radarSummary({ ...await deps.data(), at: moment(), today: madridDay(deps.now()) });
  }

  async function alive(threadId: string) {
    const thread = await deps.host.get(threadId).catch(() => null);
    return thread !== null && thread.archivedAt === null && thread.deletedAt === null;
  }

  /** The live main chat, created with the first summary when there is none (or it was archived or deleted). */
  async function ensure(note?: (text: string) => void): Promise<{ threadId: string; created: boolean }> {
    ensuring ??= (async () => {
      const settings = store.settings();
      if (settings.mainThreadId && await alive(settings.mainThreadId)) return { threadId: settings.mainThreadId, created: false };
      if (!settings.projectId) throw new Error("Не выбран проект BB для тредов радара.");
      const text = await summary();
      const { threadId } = await deps.host.spawn({ projectId: settings.projectId, providerId: settings.providerId, model: settings.researcherModel,
        title: mainChatTitle, prompt: `${mainChatTask}\n\n${text}` });
      const latest = store.settings();
      store.saveSettings({ ...latest, mainThreadId: threadId });
      lastSent = { threadId, text };
      if (settings.mainThreadId) {
        const message = "Основной чат радара был удалён или в архиве: создан новый.";
        note?.(message);
        store.record("radar", "radar.mainThread.replaced", { previous: settings.mainThreadId, threadId });
      } else store.record("radar", "radar.mainThread.created", { threadId });
      return { threadId, created: true };
    })().finally(() => { ensuring = null; });
    return ensuring;
  }

  /** The current summary in the main chat; one at a time, never the same twice in a row. */
  function refresh() {
    refreshing = refreshing.then(async () => {
      if (!store.settings().projectId) return;
      const { threadId, created } = await ensure();
      if (created) return;
      const text = await summary();
      // The moment line changes every minute: compare what follows it.
      const body = (value: string) => value.split("\n").slice(1).join("\n");
      if (lastSent && lastSent.threadId === threadId && body(lastSent.text) === body(text)) return;
      await deps.host.clearContext(threadId).catch(() => undefined);
      await deps.host.send(threadId, text);
      lastSent = { threadId, text };
      store.record("radar", "radar.mainThread.summary", { threadId });
    }).catch(error => {
      // The profile may be closed by now (a reload): the journal is best effort here.
      try {
        store.record("radar", "radar.mainThread.failed", { reason: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
      } catch {
        // nothing to write to
      }
    });
    return refreshing;
  }

  /** Archives the subthreads of runs finished more than the setting's days ago (by default never). */
  async function archiveOld() {
    const days = store.settings().archiveAfterDays;
    if (days === null) return;
    const edge = new Date(deps.now().getTime() - days * 86_400_000).toISOString();
    for (const run of store.runs(200).filter(row => !row.archived && row.finishedAt !== null && row.finishedAt < edge)) {
      for (const id of [run.researcher?.threadId, run.verifier?.threadId]) if (id) await deps.host.archive(id).catch(() => undefined);
      store.putRun({ ...run, archived: true });
    }
  }

  return { ensure, refresh, archiveOld, parent: async (note: (text: string) => void) => (await ensure(note)).threadId };
}
export type MainThread = ReturnType<typeof createMainThread>;
