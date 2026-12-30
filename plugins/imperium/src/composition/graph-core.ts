// Ядро графа в корне (К6, T1575): только связывание. `connect` подключает `server.ts`, `port` берут участки.
import { createGraphCoreSlot } from "../adapters/bb/graph-core.ts";

export const graphCore = createGraphCoreSlot();
