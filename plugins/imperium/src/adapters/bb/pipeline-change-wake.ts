import { z } from "zod";
import { changeCursors, intakeBindings } from "../../core/storage/pipeline-change-cursor.ts";
import { ACTIVITY_CHANNEL } from "./executor-attention.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { startChangeIntake } from "./pipeline-change-intake.ts";

const Dispatched = z.object({ entry: z.object({ threadId: z.string().min(1) }) });
const Active = z.object({ thread: z.object({ id: z.string().min(1) }) });

export function watchChangeIntake(context: TransportsContext, signal: AbortSignal, log: (error: unknown) => void): () => void {
  const { uow } = context.storage;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const intake = startChangeIntake({
    uow, nodeId: context.nodeId, now: context.clock.now, signal,
    list: (args) => context.bb.sdk.threads.events.list(args),
    changed: (runId) => context.bb.realtime.publish(ACTIVITY_CHANNEL, { runId }),
    retryLater(runId, ms) {
      clearTimeout(timers.get(runId));
      timers.set(runId, setTimeout(() => send(runId), ms));
    },
  });
  const ready = () => !signal.aborted && context.reconciled();
  function send(runId: string): void {
    clearTimeout(timers.get(runId));
    timers.delete(runId);
    if (ready()) void intake(runId).catch(log);
  }
  signal.addEventListener("abort", () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }, { once: true });
  const notice = (event: unknown) => {
    const threadId = Dispatched.safeParse(event).data?.entry.threadId ?? Active.safeParse(event).data?.thread.id;
    if (!threadId || !ready()) return;
    const run = uow.read(intakeBindings).find(({ main_thread }) => main_thread === threadId);
    if (run) send(run.campaign_id);
  };
  // Доставка может быть объявлена раньше записи хода. Переход в active даёт второй повод дочитать.
  for (const event of ["message.dispatched", "thread.active"] as const) {
    try { context.bb.events.on(event, notice); }
    catch {
      // Без подписки остаются чтения при восстановлении и при смене привязки.
    }
  }
  let seen = new Map<string, string | null>();
  return () => {
    if (!ready()) return;
    const bindings = uow.read(intakeBindings);
    for (const { campaign_id, main_thread } of bindings) {
      const retry = uow.read(reader => {
        const next = changeCursors(reader, campaign_id)[0];
        return next?.failed === true && (next.retryAt ?? 0) <= context.clock.now();
      });
      if (seen.get(campaign_id) !== main_thread || retry) send(campaign_id);
    }
    seen = new Map(bindings.map(({ campaign_id, main_thread }) => [campaign_id, main_thread]));
  };
}
