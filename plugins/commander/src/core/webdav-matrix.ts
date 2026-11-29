import { copyTimeRow, type CellState, type MatrixBuilder, type MatrixCell } from "./capability-matrix.ts";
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

export const webdavMatrix: MatrixBuilder = ({ write, probe }) => {
  const why = write.state === "unconfirmed" ? "server_not_atomic" : "needs_probe";
  const cells: Record<Capability, MatrixCell> = {
    list: cell("yes"), stat: cell("yes"), read: cell("yes"), seek: cell("yes"),
    // Without a proof of every guarantee the write exists only by the owner's consent, as a documented window.
    write: write.write ? (write.window ? cell("conditional", "check_window") : cell("yes", "move_create")) : cell("no", why),
    mkdir: write.write ? (write.window ? cell("conditional", "check_window") : cell("yes", "mkcol")) : cell("no", why),
    rename: write.write ? (write.window ? cell("conditional", "check_window") : cell("yes", "move_no_overwrite")) : cell("no", why),
    // A file is removed only where the probe proved a conditional DELETE: DELETE is recursive, and a file may be swapped for a directory in between.
    remove: write.write && write.conditionalDelete ? cell("yes", "file_delete_conditional") : cell("no", write.write ? "needs_probe_delete" : why),
    atomicReplace: write.write && write.atomicReplace ? cell("yes", "conditional_move") : cell("no", "needs_probe"),
    serverSideCopy: cell("no"), checksum: cell("no"), watch: cell("no"), trash: cell("no"), permissions: cell("no"),
  };
  return {
    rows: ORDER.map((capability) => ({ capability, cell: cells[capability] })),
    time: [{ id: "version", value: "etag" }, { id: "precision", value: "s_or_ns" }, copyTimeRow(probe, "kept_dav")],
  };
};
