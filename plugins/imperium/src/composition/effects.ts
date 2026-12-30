// P3D-01d: участок операции `effects.release` — только связывание (ADR-0007 п. 9). Состояние запуска читается в момент команды.
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { createEffectsOperations, registerCatalogOperations } from "../core/application/ops/register.ts";
import { heldQueue } from "../core/orchestration/dispatcher/effect-hold.ts";
import { nodeIdentity } from "./node-local.ts";

export const effectsSection: Participant = {
  section: "effects",
  operations: ({ registerOperation, effects, startup, reconciled }) => registerCatalogOperations({ registerOperation }, createEffectsOperations({
    bootId: startup.id, journal: startup.journal, reconciled, held: effects.held, queue: (reader) => heldQueue(reader, effects.holds),
    identity: nodeIdentity.state, fingerprintOf: nodeIdentity.fingerprintOf,
  })),
};
