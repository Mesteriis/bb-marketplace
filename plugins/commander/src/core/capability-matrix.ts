import type { NetworkProtocol, WriteAccess } from "./connection-profile.ts";
import type { Capability } from "./model.ts";

/**
 * The capability matrix of a profile (the `capabilities` screen of the stage-2b design): what Commander will allow on the
 * endpoint, from what the owner has decided and what the last probe proved. Pure: it reads the profile's own write
 * access, the same value the provider declares its capabilities from, so the screen cannot promise more than the planner
 * will allow. A note is a key; the screen turns it into a footnote.
 */
export type CellState = "yes" | "conditional" | "no";
export interface MatrixCell { state: CellState; note: string | null }
export interface MatrixRow { capability: Capability; cell: MatrixCell }
export interface TimeRow { id: "version" | "precision" | "copy_time"; value: string }
export interface CapabilityMatrix { rows: MatrixRow[]; time: TimeRow[] }

const ORDER: Capability[] = [
  "list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "serverSideCopy", "seek", "checksum", "watch", "trash", "permissions",
];

const yes = (note: string | null = null): MatrixCell => ({ state: "yes", note });
const conditional = (note: string): MatrixCell => ({ state: "conditional", note });
const no = (note: string | null = null): MatrixCell => ({ state: "no", note });

export type MatrixWrite = Pick<WriteAccess, "state" | "write" | "window" | "atomicReplace" | "conditionalDelete">;
/** What a protocol's matrix is made from: the profile's own write access (the value its provider declares capabilities from). */
export type MatrixBuilder = (write: MatrixWrite) => CapabilityMatrix;

function s3Matrix(write: MatrixWrite): CapabilityMatrix {
  const why = write.state === "unconfirmed" ? "server_not_atomic" : "needs_probe";
  const cells: Record<Capability, MatrixCell> = {
    list: yes(), stat: yes(), read: yes(), seek: yes(),
    write: write.write ? (write.window ? conditional("check_window") : yes("direct_upload")) : no(why),
    mkdir: write.write ? (write.window ? conditional("check_window") : yes("prefix_marker")) : no(why),
    // The servers measured ignore If-Match on DELETE: unless the probe proved it honoured, removal has a window where a concurrent change is lost.
    remove: write.write ? (write.conditionalDelete ? yes("conditional_delete") : conditional("delete_window")) : no(why),
    atomicReplace: write.write && write.atomicReplace ? yes("conditional_write") : no("needs_probe"),
    rename: no("move_is_copy"),
    serverSideCopy: no(), checksum: no(), watch: no(), trash: no(), permissions: no(),
  };
  return {
    rows: ORDER.map((capability) => ({ capability, cell: cells[capability] })),
    time: [{ id: "version", value: "etag" }, { id: "precision", value: "s_or_ns" }, { id: "copy_time", value: "kept_in_metadata" }],
  };
}

/**
 * FTP and FTPS (S30). Everything that changes the server has a check window (STOR and RNTO replace silently, DELE has no
 * condition), so it is declared only with the owner's consent; a replacement is never declared.
 */
function ftpMatrix(write: MatrixWrite): CapabilityMatrix {
  const windowed = (note: string): MatrixCell => (write.write ? conditional("check_window") : no(note));
  const cells: Record<Capability, MatrixCell> = {
    list: yes(), stat: yes(), read: conditional("needs_mdtm"), seek: yes(), mkdir: yes(),
    write: windowed("ftp_consent_needed"), remove: windowed("ftp_consent_needed"), rename: windowed("ftp_consent_needed"),
    atomicReplace: no("ftp_no_atomic"),
    serverSideCopy: no(), checksum: no(), watch: no(), trash: no(), permissions: no(),
  };
  return {
    rows: ORDER.map((capability) => ({ capability, cell: cells[capability] })),
    time: [{ id: "version", value: "none" }, { id: "precision", value: "min_or_s" }, { id: "copy_time", value: "kept_by_mdtm" }],
  };
}

/** One entry per protocol that has a provider (the adapters' protocol registry holds the same builder). */
export const MATRIX_BUILDERS: Readonly<Partial<Record<NetworkProtocol, MatrixBuilder>>> = { s3: s3Matrix, ftp: ftpMatrix };

/** `null` for a protocol whose provider is not registered yet. */
export function capabilityMatrix(profile: { protocol: string; write: MatrixWrite }): CapabilityMatrix | null {
  return Object.hasOwn(MATRIX_BUILDERS, profile.protocol) ? MATRIX_BUILDERS[profile.protocol as NetworkProtocol]!(profile.write) : null;
}
