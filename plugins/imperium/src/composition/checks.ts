// P7-14: участок проверки независимым кодом (ADR-0007 п. 9): только связывание. Функции хранилища из `quality` — под
// интерфейс операций; наблюдение хоста — ячейка подготовки. Транспорт команды (P3C-06) исполняет её через
// `checkPrepare.execute`; приёмка (P7-06) берёт вид и состояние из того же хранилища.
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { createCheckPrepare } from "../adapters/bb/check-prepare.ts";
import { checkRunGoal, type CheckStorePort } from "../core/application/ops/checks.ts";
import { authorizeWithGuard, createCheckOperations, registerCatalogOperations } from "../core/application/ops/register.ts";
import { acceptTarget } from "../core/application/ops/task.ts";
import { lastRunNo, mandatoryCriteria, recordRun, writeCriterion, writeExpectation } from "../core/quality/check-store.ts";

export const checkStore: CheckStorePort = { mandatoryCriteria, lastRunNo, writeCriterion, writeExpectation, recordRun };

/** Версия SDK, с которой собран плагин (D925): на ходу её не отдаёт никто; равенство package.json закреплено тестом. */
export const BUILD_SDK_VERSION = "0.6.255";

/** Один на плагин: транспорт `check.run` и `task.accept` исполняет команду через `checkPrepare.execute`. */
export const checkPrepare = createCheckPrepare({
  goal: checkRunGoal(checkStore), acceptGoal: acceptTarget, store: checkStore, sdkVersion: BUILD_SDK_VERSION,
});

export const checksSection: Participant = {
  section: "checks",
  operations: ({ registerOperation, permissions }) => registerCatalogOperations({ registerOperation }, createCheckOperations({
    authorize: authorizeWithGuard(permissions.forExecute), store: checkStore, observation: checkPrepare.observation,
  })),
  transports: checkPrepare.transports,
};
