import { z } from "zod";
import { CAPABILITY_NAMES } from "./errors.ts";
import type { ProbeResult, WriteAccess } from "./connection-profile.ts";
import type { Capability } from "./model.ts";

/**
 * The capability matrix of a profile (the `capabilities` screen of the stage-2b design): what Commander will allow on the
 * endpoint, from what the owner has decided and what the last probe proved. Pure. The matrix of a protocol is described by
 * its entry in the adapters' protocol registry (a `MatrixBuilder`); the server builds it into the profile view the owner's
 * screen receives, so there is one source: a protocol registered with a builder shows it, one without shows none. A note is
 * a key; the screen turns it into a footnote.
 */
export const CellState = z.enum(["yes", "conditional", "no"]);
export type CellState = z.infer<typeof CellState>;
export const MatrixCell = z.strictObject({ state: CellState, note: z.string().max(60).nullable() });
export type MatrixCell = z.infer<typeof MatrixCell>;
export const TimeRow = z.strictObject({
  id: z.enum(["version", "precision", "copy_time"]), value: z.string().max(60),
  /** When the probe that decided this row was made (only where a probe decides). */
  at: z.iso.datetime().optional(),
});
export type TimeRow = z.infer<typeof TimeRow>;
export const CapabilityMatrix = z.strictObject({
  rows: z.array(z.strictObject({ capability: z.enum(CAPABILITY_NAMES), cell: MatrixCell })).max(32),
  time: z.array(TimeRow).max(8),
});
export type CapabilityMatrix = z.infer<typeof CapabilityMatrix>;
export type MatrixRow = CapabilityMatrix["rows"][number];

const ORDER: Capability[] = [
  "list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "serverSideCopy", "seek", "checksum", "watch", "trash", "permissions",
];

const yes = (note: string | null = null): MatrixCell => ({ state: "yes", note });
const conditional = (note: string): MatrixCell => ({ state: "conditional", note });
const no = (note: string | null = null): MatrixCell => ({ state: "no", note });

export type MatrixWrite = Pick<WriteAccess, "state" | "write" | "window" | "atomicReplace" | "conditionalDelete" | "keepsTime">;
/**
 * What a protocol's matrix is made from: the profile's own write access (the value its provider declares capabilities from)
 * and the last probe, if any: when it was made, whether it still holds, and whether it proved that a copy keeps its time.
 */
export interface MatrixInput { write: MatrixWrite; probe: { at: string; fresh: boolean; /** null: the probe did not record it (an older result, or the part path was not checked). */ keepsTime: boolean | null; extensionCapabilities?: ProbeResult["extensionCapabilities"]; extensionVersion?: string } | null }
export type MatrixBuilder = (input: MatrixInput) => CapabilityMatrix;

/** "Does a copy keep its time on this server?" as the screen shows it: not checked, not kept, or kept (and when it was proven). */
export function copyTimeRow(probe: MatrixInput["probe"], kept: string): TimeRow {
  if (probe === null || !probe.fresh || probe.keepsTime === null) return { id: "copy_time", value: "not_checked" };
  return probe.keepsTime ? { id: "copy_time", value: kept, at: probe.at } : { id: "copy_time", value: "not_kept" };
}

export const s3Matrix: MatrixBuilder = ({ write, probe }) => {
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
    time: [{ id: "version", value: "etag" }, { id: "precision", value: "s_or_ns" }, copyTimeRow(probe, "kept_in_metadata")],
  };
};

export const smbMatrix: MatrixBuilder = ({ write, probe }) => {
  const why = write.state === "unconfirmed" ? "server_not_atomic" : "needs_probe";
  const cells: Record<Capability, MatrixCell> = {
    list: yes(), stat: yes(), read: yes(), seek: yes(),
    write: write.write ? yes("temp_rename") : no(why),
    mkdir: write.write ? yes() : no(why),
    rename: write.write ? yes("rename_atomic") : no(why),
    remove: write.write ? yes("remove_window") : no(why),
    // No conditional rename exists on SMB: a replacement that checks the target's version has a window, so it needs the owner's consent.
    atomicReplace: write.write && write.atomicReplace ? conditional("replace_window") : no(write.write ? "replace_needs_consent" : "needs_probe"),
    serverSideCopy: no("no_server_copy"), checksum: no(), watch: no(), trash: no(), permissions: no(),
  };
  return {
    rows: ORDER.map((capability) => ({ capability, cell: cells[capability] })),
    time: [{ id: "version", value: "time_size" }, { id: "precision", value: "ns_100" }, copyTimeRow(probe, "kept_set_before_rename")],
  };
};
