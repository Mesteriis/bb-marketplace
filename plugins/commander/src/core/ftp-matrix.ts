import { copyTimeRow, type CapabilityMatrix, type MatrixBuilder, type MatrixCell } from "./capability-matrix.ts";
import type { Capability } from "./model.ts";

const ORDER: Capability[] = [
  "list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "serverSideCopy", "seek", "checksum", "watch", "trash", "permissions",
];
const yes = (): MatrixCell => ({ state: "yes", note: null });
const conditional = (note: string): MatrixCell => ({ state: "conditional", note });
const no = (note: string | null = null): MatrixCell => ({ state: "no", note });

/**
 * FTP and FTPS (S30). Everything that changes the server has a check window (STOR and RNTO replace silently, DELE has no
 * condition), so it is declared only with the owner's consent; a replacement is never declared. A read that must prove the
 * version needs MDTM.
 */
export const ftpMatrix: MatrixBuilder = ({ write, probe }): CapabilityMatrix => {
  const windowed = (note: string): MatrixCell => (write.write ? conditional("check_window") : no(note));
  const cells: Record<Capability, MatrixCell> = {
    list: yes(), stat: yes(), read: conditional("needs_mdtm"), seek: yes(), mkdir: yes(),
    write: windowed("ftp_consent_needed"), remove: windowed("ftp_consent_needed"), rename: windowed("ftp_consent_needed"),
    atomicReplace: no("ftp_no_atomic"),
    serverSideCopy: no(), checksum: no(), watch: no(), trash: no(), permissions: no(),
  };
  return {
    rows: ORDER.map((capability) => ({ capability, cell: cells[capability] })),
    time: [{ id: "version", value: "none" }, { id: "precision", value: "min_or_s" }, copyTimeRow(probe, "kept_by_mdtm")],
  };
};
