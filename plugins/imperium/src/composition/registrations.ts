// Связывание регистраций server.ts: каждая независима (P3D-01c, ядро PR-04).
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { registerIndependently, type NamedRegistration } from "../adapters/bb/plugin-registrations.ts";

export const composeRegistrations = (bb: BbPluginApi, registrations: readonly NamedRegistration[]): Promise<void> =>
  registerIndependently(bb, registrations);
