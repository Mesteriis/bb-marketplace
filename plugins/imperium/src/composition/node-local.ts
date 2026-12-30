// P31-05b: участок допуска собственного узла в корне: только связывание (ADR-0007 п. 9). Идентичность получается при старте
// фоном; операция `node.admit_local` читает состояние именно этого запуска.
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { createNodeIdentityStart } from "../adapters/bb/node-identity-start.ts";
import { createNodeLocalOperations, registerCatalogOperations } from "../core/application/ops/register.ts";

export const nodeLocalSectionFor = (identity: ReturnType<typeof createNodeIdentityStart>): Participant => ({
  section: "node-local",
  operations: ({ registerOperation }) => registerCatalogOperations(
    { registerOperation }, createNodeLocalOperations({ identity: identity.begin(), fingerprintOf: identity.fingerprintOf }),
  ),
  transports: identity.transports,
});

/** Один на плагин: у него же чтение для диагностики (`diagnostics`, транспорт — P4-14). */
export const nodeIdentity = createNodeIdentityStart();
export const nodeLocalSection = nodeLocalSectionFor(nodeIdentity);
