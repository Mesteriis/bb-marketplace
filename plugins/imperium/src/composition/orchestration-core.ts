// Композиция запуска Империума (P3D-01): регистрация формы `Registration` для `server.ts`. Только регистрации, без ветвлений.
// В `server.ts` НЕ подключена: настоящие обработчики событий хоста (P3C-03) и сверка (P3D-03) ещё не готовы. Пока они не
// поставлены, сверка отказывает (`reconcile_not_implemented`), и `ready` не наступает — запуск без сверки был бы ложной готовностью.
// Подключение — одна строка в `registrations` после того, как эти два хука заменят заглушки ниже.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { startOrchestration, toOrchestrationBb } from "../adapters/bb/orchestration-start.ts";
import { createReadyGate } from "../core/orchestration/dispatcher/startup.ts";
import { registerStorage } from "./storage.ts";

const refuseReconcile = async (): Promise<void> => {
  throw new Error("reconcile_not_implemented");
};

export const registerOrchestrationCore = async (bb: BbPluginApi): Promise<void> => {
  await startOrchestration(
    toOrchestrationBb(bb),
    { gate: createReadyGate(), registerHandlers: () => undefined, reconcile: { attempts: refuseReconcile, artifacts: refuseReconcile } },
    registerStorage,
  );
};
