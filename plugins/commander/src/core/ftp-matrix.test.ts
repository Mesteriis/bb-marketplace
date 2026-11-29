import { expect, test } from "vitest";
import { ftpMatrix } from "./ftp-matrix.ts";

const row = (capability: string, state: string, note: string | null) => ({ capability, cell: { state, note } });
const time = [{ id: "version", value: "none" }, { id: "precision", value: "min_or_s" }, { id: "copy_time", value: "not_checked" }];

test("the FTP matrix without the owner's consent, in full", () => {
  expect(ftpMatrix({ write: { state: "unverified", write: false, window: false, atomicReplace: false }, probe: null })).toEqual({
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
  expect(ftpMatrix({ write: { state: "window", write: true, window: true, atomicReplace: false }, probe: null })).toEqual({
    rows: [
      row("list", "yes", null), row("stat", "yes", null), row("read", "conditional", "needs_mdtm"),
      row("write", "conditional", "check_window"), row("mkdir", "yes", null), row("rename", "conditional", "check_window"), row("remove", "conditional", "check_window"),
      row("atomicReplace", "no", "ftp_no_atomic"), row("serverSideCopy", "no", null), row("seek", "yes", null), row("checksum", "no", null),
      row("watch", "no", null), row("trash", "no", null), row("permissions", "no", null),
    ],
    time,
  });
});

test("the copy-time row follows a fresh probe: kept (with its time) or not kept", () => {
  const write = { state: "window", write: true, window: true, atomicReplace: false } as const;
  const at = "2026-11-29T10:00:00.000Z";
  expect(ftpMatrix({ write, probe: { at, fresh: true, keepsTime: true } }).time.at(-1)).toEqual({ id: "copy_time", value: "kept_by_mdtm", at });
  expect(ftpMatrix({ write, probe: { at, fresh: true, keepsTime: false } }).time.at(-1)).toEqual({ id: "copy_time", value: "not_kept" });
});
