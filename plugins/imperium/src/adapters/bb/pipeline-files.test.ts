// К6 (T1575): файл стадии читается из рабочей копии треда на машине проекта.
import { describe, expect, it, vi } from "vitest";
import { pipelineFile } from "./pipeline-files.ts";

const bb = (read: () => Promise<unknown>) => {
  const spy = vi.fn(read);
  return { spy, file: pipelineFile({ sdk: { files: { read: spy } } } as never) };
};

describe("файл стадии из рабочей копии", () => {
  it("читает внутри корня копии и отдаёт текст", async () => {
    const { spy, file } = bb(async () => ({ content: "{}", contentEncoding: "utf8" }));
    expect(await file("h1", "/w/card/", "docs/c1/plan.json")).toEqual({ kind: "text", text: "{}" });
    expect(spy).toHaveBeenCalledWith({ hostId: "h1", rootPath: "/w/card/", path: "/w/card/docs/c1/plan.json" });
  });

  it.each([
    ["нет файла", async () => Promise.reject(Object.assign(new Error("x"), { code: "ENOENT" })), { kind: "missing" }],
    ["не текст", async () => ({ content: "AAE=", contentEncoding: "base64" }), { kind: "unreadable" }],
    ["host не ответил", async () => Promise.reject(new Error("timeout")), undefined],
  ])("%s", async (_name, read, expected) => {
    expect(await bb(read).file("h1", "/w/card", "plan.json")).toEqual(expected);
  });
});
