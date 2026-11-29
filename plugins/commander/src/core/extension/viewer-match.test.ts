import { describe, expect, it } from "vitest";
import { matchViewers } from "./viewer-match.ts";
import type { ViewerContribution } from "./manifest.ts";

const source = { name: "a.rs", size: 1000, head: new Uint8Array() };
const elf = Uint8Array.of(0x7f, 0x45, 0x4c, 0x46);

function contribution(extensionId: string, id: string, match: ViewerContribution["match"], priority = 10, maxBytes?: number) {
  return { extensionId, viewer: { id, title: id, match, priority, maxBytes } };
}

describe("matchViewers", () => {
  it.each(["a.rs", "A.RS", "a.test.rs"])("matches the final suffix of %s case-insensitively", (name) => {
    expect(matchViewers({ ...source, name }, [contribution("dev.code", "code", { extensions: ["rs"] })]))
      .toMatchObject([{ extensionId: "dev.code", viewerId: "code" }]);
  });

  it("matches ELF at byte zero, independently of the filename", () => {
    const viewers = [contribution("dev.bin", "elf", { extensions: ["elf"], signatures: ["7f454c46"] })];
    expect(matchViewers({ name: "a.bin", size: 123, head: elf }, viewers))
      .toMatchObject([{ extensionId: "dev.bin", viewerId: "elf" }]);
    expect(matchViewers({ name: "a.bin", size: 123, head: Uint8Array.of(0, ...elf) }, viewers)).toEqual([]);
    expect(matchViewers({ name: "a.bin", size: 123, head: Uint8Array.of(0x7f, 0x45) }, viewers)).toEqual([]);
  });

  it("matches Makefile by signature or MIME, with no suffix match", () => {
    const file = { name: "Makefile", size: 123, head: Uint8Array.of(0x23, 0x20), mime: "text/plain" };
    const byName = contribution("dev.code", "make", { extensions: ["makefile"] });
    const byMime = contribution("dev.code", "plain", { mime: ["text/plain"] });
    const bySignature = contribution("dev.code", "hash", { signatures: ["2320"] });
    expect(matchViewers(file, [byName])).toEqual([]);
    expect(matchViewers(file, [byName, byMime, bySignature])).toMatchObject([
      { extensionId: "dev.code", viewerId: "hash" },
      { extensionId: "dev.code", viewerId: "plain" },
    ]);
  });

  it("matches README by MIME regardless of case and parameters", () => {
    expect(matchViewers({ ...source, name: "README", mime: "Text/Plain; charset=utf-8" }, [
      contribution("dev.code", "plain", { mime: ["text/plain"] }),
    ])).toMatchObject([{ extensionId: "dev.code", viewerId: "plain" }]);
  });

  it("matches both gz and tar.gz suffixes", () => {
    expect(matchViewers({ ...source, name: "x.TAR.GZ" }, [
      contribution("dev.bin", "tar", { extensions: ["tar.gz"] }),
      contribution("dev.bin", "gz", { extensions: ["gz"] }),
    ])).toMatchObject([{ extensionId: "dev.bin", viewerId: "gz" }, { extensionId: "dev.bin", viewerId: "tar" }]);
  });

  it("matches .bashrc by suffix", () => {
    expect(matchViewers({ ...source, name: ".bashrc" }, [contribution("dev.code", "shell", { extensions: ["bashrc"] })]))
      .toMatchObject([{ extensionId: "dev.code", viewerId: "shell" }]);
  });

  it("uses MIME only when file metadata supplies it", () => {
    const viewers = [contribution("dev.code", "plain", { mime: ["text/plain"] })];
    expect(matchViewers(source, viewers)).toEqual([]);
    expect(matchViewers({ ...source, mime: "text/plain" }, viewers))
      .toMatchObject([{ extensionId: "dev.code", viewerId: "plain" }]);
  });

  it("sorts by descending priority, then extension id, then local viewer id", () => {
    const match = { extensions: ["rs"] };
    expect(matchViewers(source, [
      contribution("dev.z", "a", match, 10),
      contribution("dev.a", "z", match, 10),
      contribution("dev.a", "a", match, 10),
      contribution("dev.z", "z", match, 20),
    ])).toMatchObject([
      { extensionId: "dev.z", viewerId: "z", priority: 20 },
      { extensionId: "dev.a", viewerId: "a", priority: 10 },
      { extensionId: "dev.a", viewerId: "z", priority: 10 },
      { extensionId: "dev.z", viewerId: "a", priority: 10 },
    ]);
  });

  it("excludes size 1001 at maxBytes 1000 and includes size 1000", () => {
    const viewers = [contribution("dev.code", "code", { extensions: ["rs"] }, 10, 1000)];
    expect(matchViewers({ ...source, size: 1001 }, viewers)).toEqual([]);
    expect(matchViewers(source, viewers)).toMatchObject([{ extensionId: "dev.code", viewerId: "code" }]);
  });
});
