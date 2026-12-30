// P3D-05b: связывание остановки и заморозки (ADR-0007 п. 9): участок корня регистрирует операции и обработчик исхода
// остановки. Только связывание.
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { authorizeWithGuard, registerCatalogOperations } from "../core/application/ops/register.ts";
import { createStopOperations } from "../core/application/ops/stop.ts";
import { stopOutcomeHandler, stopRules } from "../core/orchestration/stop/wiring.ts";
import { orchestrationCore } from "./orchestration-core.ts";

export { freezeRules, stopRules } from "../core/orchestration/stop/wiring.ts";

export const stopParticipant: Participant = {
  section: "stop",
  operations: ({ registerOperation, permissions, storage, outcomes, stops }) => {
    registerCatalogOperations(
      { registerOperation },
      createStopOperations({ rules: stopRules(stops), authorize: authorizeWithGuard(permissions.forExecute), nodeId: stops.nodeId }),
    );
    const settle = stopOutcomeHandler(storage.uow, stops);
    outcomes.on("thread.stop", (row, outcome, refusal) => {
      settle(row, outcome, refusal);
      orchestrationCore.stopIssued();
    });
  },
};
