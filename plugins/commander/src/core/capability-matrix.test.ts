import { describe, expect, it } from "vitest";
import { CapabilityMatrix, s3Matrix, smbMatrix } from "./capability-matrix.ts";
import type { WriteAccess } from "./connection-profile.ts";

const atomic: WriteAccess = { state: "atomic", write: true, window: false, atomicReplace: true };
const matrix = (access: WriteAccess, probe: Parameters<typeof s3Matrix>[0]["probe"] = null) => s3Matrix({ write: access, probe });
const cell = (access: WriteAccess, capability: string) => matrix(access).rows.find((row) => row.capability === capability)!.cell;

describe("the S3 capability matrix of a profile", () => {
  it("fresh atomic probe: write, mkdir and atomicReplace are there; remove has its window; rename is not there", () => {
    expect(cell(atomic, "list")).toEqual({ state: "yes", note: null });
    expect(cell(atomic, "write")).toEqual({ state: "yes", note: "direct_upload" });
    expect(cell(atomic, "mkdir")).toEqual({ state: "yes", note: "prefix_marker" });
    expect(cell(atomic, "atomicReplace")).toEqual({ state: "yes", note: "conditional_write" });
    expect(cell(atomic, "remove")).toEqual({ state: "conditional", note: "delete_window" });
    expect(cell(atomic, "rename")).toEqual({ state: "no", note: "move_is_copy" });
    expect(cell(atomic, "seek")).toEqual({ state: "yes", note: null });
  });

  it("a probe that proved conditional DELETE makes removal a plain yes, without the window", () => {
    expect(cell({ ...atomic, conditionalDelete: true }, "remove")).toEqual({ state: "yes", note: "conditional_delete" });
  });

  it("owner's consent without an atomic probe: write and mkdir are conditional (the window), atomicReplace is not there", () => {
    const window: WriteAccess = { state: "window", write: true, window: true, atomicReplace: false };
    expect(cell(window, "write")).toEqual({ state: "conditional", note: "check_window" });
    expect(cell(window, "mkdir")).toEqual({ state: "conditional", note: "check_window" });
    expect(cell(window, "atomicReplace")).toEqual({ state: "no", note: "needs_probe" });
  });

  it.each(["unverified", "stale"] as const)("%s without consent: no write, no mkdir, no remove; the note says a check is needed", (state) => {
    const access: WriteAccess = { state, write: false, window: false, atomicReplace: false };
    for (const capability of ["write", "mkdir", "remove", "atomicReplace"]) expect(cell(access, capability)).toEqual({ state: "no", note: "needs_probe" });
  });

  it("a probe that did not confirm atomicity, without consent: the note says the server is not atomic", () => {
    const access: WriteAccess = { state: "unconfirmed", write: false, window: false, atomicReplace: false };
    expect(cell(access, "write")).toEqual({ state: "no", note: "server_not_atomic" });
  });

  it("never claims what the provider does not implement: serverSideCopy, checksum, watch, trash, permissions", () => {
    for (const capability of ["serverSideCopy", "checksum", "watch", "trash", "permissions"]) expect(cell(atomic, capability).state).toBe("no");
  });

  const copyTime = (probe: Parameters<typeof matrix>[1]) => matrix(atomic, probe).time.find((row) => row.id === "copy_time");
  const at = "2026-11-28T10:00:00.000Z";

  it("the copy-time row says what was proven, not what is hoped: not checked, not kept, or kept and when it was proven", () => {
    expect(copyTime(null)).toEqual({ id: "copy_time", value: "not_checked" });
    expect(copyTime({ at, fresh: false, keepsTime: true })).toEqual({ id: "copy_time", value: "not_checked" });
    // A probe that did not record it (an older result, or the part path was not checked) is "not checked", never "not kept".
    expect(copyTime({ at, fresh: true, keepsTime: null })).toEqual({ id: "copy_time", value: "not_checked" });
    expect(copyTime({ at, fresh: true, keepsTime: false })).toEqual({ id: "copy_time", value: "not_kept" });
    expect(copyTime({ at, fresh: true, keepsTime: true })).toEqual({ id: "copy_time", value: "kept_in_metadata", at });
  });

  it("the other comparison rows: ETag version and one-second time precision", () => {
    expect(matrix(atomic).time.slice(0, 2)).toEqual([{ id: "version", value: "etag" }, { id: "precision", value: "s_or_ns" }]);
  });

  it("the matrix is a valid wire value (it travels in the profile view)", () => {
    expect(CapabilityMatrix.safeParse(matrix(atomic, { at, fresh: true, keepsTime: true })).success).toBe(true);
    expect(CapabilityMatrix.safeParse({ rows: [{ capability: "teleport", cell: { state: "yes", note: null } }], time: [] }).success).toBe(false);
  });
});

it("the SMB matrix: reads always, writes only with a proven write, rename and replace atomic, no server-side copy (S29)", () => {
  const confirmed = smbMatrix({ write: { state: "atomic", write: true, window: false, atomicReplace: true }, probe: null });
  const state = (name: string) => confirmed.rows.find((row) => row.capability === name)!.cell.state;
  expect(["list", "stat", "read", "seek", "write", "mkdir", "rename", "remove"].map(state)).toEqual(new Array(8).fill("yes"));
  expect([state("atomicReplace"), confirmed.rows.find((row) => row.capability === "atomicReplace")!.cell.note]).toEqual(["conditional", "replace_window"]);
  const noConsent = smbMatrix({ write: { state: "atomic", write: true, window: false, atomicReplace: false }, probe: null });
  expect(noConsent.rows.find((row) => row.capability === "atomicReplace")!.cell).toEqual({ state: "no", note: "replace_needs_consent" });
  expect(["serverSideCopy", "checksum"].map(state)).toEqual(["no", "no"]);
  expect(confirmed.time).toEqual([{ id: "version", value: "time_size" }, { id: "precision", value: "ns_100" }, { id: "copy_time", value: "not_checked" }]);
  const proven = smbMatrix({ write: { state: "atomic", write: true, window: false, atomicReplace: true }, probe: { at: "2026-11-29T00:00:00.000Z", fresh: true, keepsTime: true } });
  expect(proven.time.at(-1)).toEqual({ id: "copy_time", value: "kept_set_before_rename", at: "2026-11-29T00:00:00.000Z" });
  expect(smbMatrix({ write: { state: "atomic", write: true, window: false, atomicReplace: false }, probe: { at: "2026-11-29T00:00:00.000Z", fresh: true, keepsTime: false } }).time.at(-1)).toEqual({ id: "copy_time", value: "not_kept" });
  const unconfirmed = smbMatrix({ write: { state: "unverified", write: false, window: false, atomicReplace: false }, probe: null });
  expect(unconfirmed.rows.filter((row) => ["write", "mkdir", "rename", "remove", "atomicReplace"].includes(row.capability)).map((row) => [row.cell.state, row.cell.note]))
    .toEqual([["no", "needs_probe"], ["no", "needs_probe"], ["no", "needs_probe"], ["no", "needs_probe"], ["no", "needs_probe"]]);
});
