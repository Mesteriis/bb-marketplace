import type { WriteAccess } from "./connection-profile.ts";
import type { CapabilityMatrix, CellState, MatrixCell } from "./capability-matrix.ts";
import type { Capability } from "./model.ts";

/**
 * The capability matrix of a WebDAV profile (the passport of the `capabilities` screen, ADR 0003 §3): what Commander will
 * allow, from the owner's last probe. Pure: it reads the same write access the provider declares its capabilities from.
 * A directory is never removed (DELETE of a collection is recursive on every server measured), so `remove` is about files.
 * The notes are keys; `src/ui/webdav-matrix-texts.ts` holds their text.
 */
const ORDER: Capability[] = [
  "list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "serverSideCopy", "seek", "checksum", "watch", "trash", "permissions",
];

const cell = (state: CellState, note: string | null = null): MatrixCell => ({ state, note });

export function webdavMatrix(write: Pick<WriteAccess, "state" | "write" | "window" | "atomicReplace" | "conditionalDelete"> & { keepsTime?: boolean }): CapabilityMatrix {
  const why = write.state === "unconfirmed" ? "server_not_atomic" : "needs_probe";
  const cells: Record<Capability, MatrixCell> = {
    list: cell("yes"), stat: cell("yes"), read: cell("yes"), seek: cell("yes"),
    write: write.write ? cell("yes", "move_create") : cell("no", why),
    mkdir: write.write ? cell("yes", "mkcol") : cell("no", why),
    rename: write.write ? cell("yes", "move_no_overwrite") : cell("no", why),
    remove: write.write ? (write.conditionalDelete ? cell("yes", "file_delete_conditional") : cell("conditional", "file_delete_window")) : cell("no", why),
    atomicReplace: write.write && write.atomicReplace ? cell("yes", "conditional_move") : cell("no", "needs_probe"),
    serverSideCopy: cell("no"), checksum: cell("no"), watch: cell("no"), trash: cell("no"), permissions: cell("no"),
  };
  return {
    rows: ORDER.map((capability) => ({ capability, cell: cells[capability] })),
    time: [{ id: "version", value: "etag" }, { id: "precision", value: "s_or_ns" }, { id: "copy_time", value: write.keepsTime === true ? "kept_dav" : "not_kept" }],
  };
}
