import type { StorageSizes } from "../../core/domain/storage-sizes.ts";
import { importPort, type ImportPort } from "./import-port.ts";
import type { ExportPort } from "../owner/export-settings.tsx";
import { answered, ask, PRESENCE_TIMEOUT_MS, type PanelRpc } from "./panel-rpc.ts";

export interface BackupList {
  readonly path: string;
  readonly startupIssue?: string;
  readonly sizes?: StorageSizes;
  readonly copies: readonly { readonly name: string; readonly at: number; readonly compatible: boolean; readonly damaged?: true }[];
}

export type BackupAnswer = { readonly ok: true; readonly value?: { readonly warning?: string } } | { readonly ok: false; readonly error?: { readonly message: string } };

export interface BackupPort {
  readonly transfer?: ExportPort;
  readonly importer?: ImportPort;
  list(): Promise<{ readonly ok: true; readonly value: BackupList } | Extract<BackupAnswer, { ok: false }>>;
  make(): Promise<BackupAnswer>;
  restore(name: string): Promise<BackupAnswer>;
}

export const backupPort = (rpc: PanelRpc, download?: ExportPort["download"]): BackupPort => ({
  ...(download && { transfer: { list: () => answered(rpc, "export.list", {}), make: async (target) => {
    const reply = await ask(rpc, "export.make", target, PRESENCE_TIMEOUT_MS);
    if (!reply.replied) throw new Error("no_reply");
    return reply.value as Awaited<ReturnType<ExportPort["make"]>>;
  }, download } }),
  importer: importPort(rpc),
  list: () => answered(rpc, "backup.list", {}),
  make: () => answered(rpc, "backup.make", {}),
  async restore(name) {
    const reply = await ask(rpc, "backup.restore", { name }, PRESENCE_TIMEOUT_MS);
    if (!reply.replied) throw new Error("no_reply");
    return reply.value as BackupAnswer;
  },
});

export interface BackupStartupView {
  readonly issue: string;
  readonly path: string;
}
export interface BackupStartupPort {
  read(): Promise<BackupStartupView | null>;
  retry(): Promise<BackupStartupView | null>;
}

export function backupStartupPort(rpc: PanelRpc): BackupStartupPort {
  const request = async (method: string) => {
    const response = await answered<{ readonly ok: boolean; readonly value?: BackupStartupView | null }>(rpc, method, {});
    if (!response.ok || response.value === undefined) throw new Error("no_reply");
    return response.value;
  };
  return { read: () => request("backup.startup"), retry: () => request("backup.retry_startup") };
}
