import { expect, test } from "vitest";
import { capabilityMatrix } from "./capability-matrix.ts";

const row = (capability: string, state: string, note: string | null) => ({ capability, cell: { state, note } });
const time = [{ id: "version", value: "none" }, { id: "precision", value: "min_or_s" }, { id: "copy_time", value: "kept_by_mdtm" }];

test("the FTP matrix without the owner's consent, in full", () => {
  expect(capabilityMatrix({ protocol: "ftp", write: { state: "unverified", write: false, window: false, atomicReplace: false } })).toEqual({
    rows: [
      row("list", "yes", null), row("stat", "yes", null), row("read", "conditional", "needs_mdtm"),
      row("write", "no", "ftp_consent_needed"), row("mkdir", "yes", null), row("rename", "no", "ftp_consent_needed"), row("remove", "no", "ftp_consent_needed"),
      row("atomicReplace", "no", "ftp_no_atomic"), row("serverSideCopy", "no", null), row("seek", "yes", null), row("checksum", "no", null),
      row("watch", "no", null), row("trash", "no", null), row("permissions", "no", null),
    ],
    time,
  });
});

test("the FTP matrix with the check-window consent, in full: the same, with write, rename and remove conditional", () => {
  expect(capabilityMatrix({ protocol: "ftp", write: { state: "window", write: true, window: true, atomicReplace: false } })).toEqual({
    rows: [
      row("list", "yes", null), row("stat", "yes", null), row("read", "conditional", "needs_mdtm"),
      row("write", "conditional", "check_window"), row("mkdir", "yes", null), row("rename", "conditional", "check_window"), row("remove", "conditional", "check_window"),
      row("atomicReplace", "no", "ftp_no_atomic"), row("serverSideCopy", "no", null), row("seek", "yes", null), row("checksum", "no", null),
      row("watch", "no", null), row("trash", "no", null), row("permissions", "no", null),
    ],
    time,
  });
});
