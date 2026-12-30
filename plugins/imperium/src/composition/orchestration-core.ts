// P3D-01e: значения корня для приёма событий, исхода запуска и сверки с драйвером P3D-03c. Только связывание (ADR-0007 п. 9):
// всё, что ветвится, — в `src/adapters/bb/orchestration-delivery.ts`.
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { createDelivery } from "../adapters/bb/orchestration-delivery.ts";
import { startReconcileDriver } from "../core/orchestration/dispatch/reconcile-driver.ts";

const delivery = createDelivery({ startDriver: startReconcileDriver });

export const orchestrationCore = {
  registerHandlers: delivery.registerHandlers,
  reconcile: delivery.reconcile,
  stopIssued: delivery.stopIssued,
  deliver: delivery.deliver,
  recheckSends: delivery.recheckSends,
};

export const orchestrationParticipant: Participant = { section: "orchestration", operations: delivery.operations };
