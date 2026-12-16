// Plugin storage: transfer state and the "hidden until worse" number per thread.
// Only numbers, paths and step names are kept; no message text.
import type { PluginKvStorage } from "@get-bb/plugin-sdk";
import { transferStateSchema } from "../../core/contract.ts";
import type { TransferState, TransferStore } from "../../core/transfer-ports.ts";

const transferKey = (threadId: string) => `transfer:${threadId}`;
const dismissedKey = (threadId: string) => `dismissed:${threadId}`;

export interface HealthStore extends TransferStore {
  loadDismissed(threadId: string): Promise<number | null>;
  saveDismissed(threadId: string, level: number): Promise<void>;
}

export function createStore(kv: PluginKvStorage): HealthStore {
  return {
    async load(threadId) {
      const stored = await kv.get<unknown>(transferKey(threadId));
      const parsed = transferStateSchema.safeParse(stored);
      return parsed.success ? parsed.data : null;
    },
    async save(state: TransferState) {
      await kv.set(transferKey(state.threadId), state);
    },
    async loadDismissed(threadId) {
      const stored = await kv.get<unknown>(dismissedKey(threadId));
      return typeof stored === "number" && Number.isFinite(stored) ? stored : null;
    },
    async saveDismissed(threadId, level) {
      await kv.set(dismissedKey(threadId), level);
    },
  };
}
