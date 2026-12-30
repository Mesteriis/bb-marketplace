// T1552: прежние треды задачи перед новым пуском. Чтения хоста — здесь, до команды; правило отказа — в пуске. Остановка
// ожившему треду ставится только после отказа самой команды: права и ревизию она уже проверила.
import { randomUUID } from "node:crypto";
import type { Result } from "../../core/application/result.ts";
import { earlierThreads, readEarlier, stopAgain, type EarlierSeen } from "../../core/orchestration/stop/previous.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { previousSeat } from "./pipeline-thread-reads.ts";
import { createThreadsAdapter } from "./threads.ts";

export type PreviousContext = Pick<TransportsContext, "bb" | "storage" | "nodeId" | "clock">;

export interface PreviousGuard {
  look(taskId: string, sdk?: PreviousContext["bb"]["sdk"]): Promise<EarlierSeen>;
  /** Команда пуска ответила: оживший тред останавливается. */
  answered(result: Result, seen: EarlierSeen): void;
}

/** `deliver` — выдать поставленное сейчас: остановка не ждёт следующей команды. */
export function createPreviousGuard(deliver: () => void) {
  let current: PreviousContext | undefined;
  const ctx = (): PreviousContext => {
    if (current === undefined) throw new Error("previous_guard_not_started");
    return current;
  };
  return {
    transports(context: PreviousContext): void {
      current = context;
    },
    async look(taskId: string, observed?: PreviousContext["bb"]["sdk"]): Promise<EarlierSeen> {
      const { bb, storage, nodeId } = ctx();
      const sdk = observed ?? bb.sdk;
      const earlier = storage.uow.read((reader) => earlierThreads(reader, taskId, nodeId));
      return readEarlier(createThreadsAdapter(sdk), earlier, previousSeat({ sdk, pluginId: bb.pluginId }));
    },
    answered(result: Result, { revive }: EarlierSeen): void {
      const reason = result.error?.params["reason"];
      // Отвергнутую остановку тоже просим снова: владелец мог уже убрать причину отказа.
      if ((reason !== "previous_thread_alive" && reason !== "previous_thread_refused") || revive.length === 0) return;
      const { storage, nodeId, clock } = ctx();
      const deps = { nodeId, clock, newId: randomUUID };
      if (storage.uow.run((tx) => revive.forEach((thread) => stopAgain(tx, deps, thread))).ok) deliver();
    },
  };
}
