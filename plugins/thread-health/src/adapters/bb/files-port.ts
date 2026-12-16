// The core's FilesPort on the host entry: the files are on the machine of the thread.
import type { ExperimentalHostClient } from "@get-bb/plugin-sdk";
import type { FilesPort } from "../../core/transfer-ports.ts";
import type { hostContract } from "./host-contract.ts";

export type HostClient = ExperimentalHostClient<typeof hostContract>;

const VERIFY_TIMEOUT_MS = 60_000;

/** `storageRoot` is the storage of the thread being moved: the only place the plugin writes into. */
export function createFilesPort(host: HostClient, storageRoot: () => Promise<string>): FilesPort {
  return {
    async exists(hostId, path) {
      return (await host.call("exists", { path }, { hostId })).exists;
    },
    async writeText(hostId, path, text) {
      await host.call("writeText", { path, text, storageRoot: await storageRoot() }, { hostId });
    },
    verifyCopies(hostId, manifestPath, oldRoot, newRoot) {
      return host.call("verifyCopies", { manifestPath, oldRoot, newRoot }, { hostId, timeoutMs: VERIFY_TIMEOUT_MS });
    },
  };
}
