import { describe, expect, it } from "vitest";
import { webdavMatrix } from "./webdav-matrix.ts";

const cell = (matrix: ReturnType<typeof matrixOf>, capability: string) => matrix.rows.find((row) => row.capability === capability)!.cell;
const AT = "2026-11-29T00:00:00.000Z";
const access = (over: Partial<Parameters<typeof webdavMatrix>[0]["write"]> = {}) => ({ state: "atomic" as const, write: true, window: false, atomicReplace: true, ...over });
const matrixOf = (write: Parameters<typeof webdavMatrix>[0]["write"], probe: Parameters<typeof webdavMatrix>[0]["probe"] = null) => webdavMatrix({ write, probe });

describe("the capability matrix of a WebDAV profile", () => {
  it("before any probe: only reading, and every write capability says that a probe is needed", () => {
    const matrix = matrixOf({ state: "unverified", write: false, window: false, atomicReplace: false });
    expect(matrix.rows.map((row) => [row.capability, row.cell.state, row.cell.note])).toEqual([
      ["list", "yes", null], ["stat", "yes", null], ["read", "yes", null],
      ["write", "no", "needs_probe"], ["mkdir", "no", "needs_probe"], ["rename", "no", "needs_probe"], ["remove", "no", "needs_probe"],
      ["atomicReplace", "no", "needs_probe"], ["serverSideCopy", "no", null], ["seek", "yes", null],
      ["checksum", "no", null], ["watch", "no", null], ["trash", "no", null], ["permissions", "no", null],
    ]);
  });

  it("a probe that did not confirm an atomic create: writing is refused and the matrix says the server is not atomic", () => {
    const matrix = matrixOf({ state: "unconfirmed", write: false, window: false, atomicReplace: false });
    expect([cell(matrix, "write").note, cell(matrix, "rename").note]).toEqual(["server_not_atomic", "server_not_atomic"]);
  });

  it("Apache-like: create by MOVE Overwrite: F, conditional replace, conditional delete of a file, kept time", () => {
    const matrix = matrixOf(access({ conditionalDelete: true }), { at: AT, fresh: true, keepsTime: true });
    expect([cell(matrix, "write"), cell(matrix, "mkdir"), cell(matrix, "rename")]).toEqual([
      { state: "yes", note: "move_create" }, { state: "yes", note: "mkcol" }, { state: "yes", note: "move_no_overwrite" },
    ]);
    expect(cell(matrix, "remove")).toEqual({ state: "yes", note: "file_delete_conditional" });
    expect(cell(matrix, "atomicReplace")).toEqual({ state: "yes", note: "conditional_move" });
    expect(matrix.time).toEqual([{ id: "version", value: "etag" }, { id: "precision", value: "s_or_ns" }, { id: "copy_time", value: "kept_dav", at: AT }]);
  });

  it("Go or rclone with the owner's consent: write, mkdir and rename are a check window; replace and removal are not offered; the time may not be kept", () => {
    const matrix = matrixOf({ state: "window", write: true, window: true, atomicReplace: false }, { at: AT, fresh: true, keepsTime: false });
    expect([cell(matrix, "write"), cell(matrix, "mkdir"), cell(matrix, "rename")]).toEqual([
      { state: "conditional", note: "check_window" }, { state: "conditional", note: "check_window" }, { state: "conditional", note: "check_window" },
    ]);
    expect(cell(matrix, "atomicReplace")).toEqual({ state: "no", note: "needs_probe" });
    expect(cell(matrix, "remove")).toEqual({ state: "no", note: "needs_probe_delete" });
    expect(matrix.time.at(-1)).toEqual({ id: "copy_time", value: "not_kept" });
    expect(matrixOf(access()).time.at(-1)).toEqual({ id: "copy_time", value: "not_checked" });
  });
});
