import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { createExtensionStore } from "../../src/adapters/bb/extension-store.ts";
import { extensionFixture } from "../../src/adapters/bb/testing/extension-package.ts";
import { matchViewers } from "../../src/core/extension/viewer-match.ts";

const example = fileURLToPath(new URL("../../extensions/source-viewer/", import.meta.url));
const id = "makosh.source-viewer";
const signal = new AbortController().signal;

test.each(["dir", "archive"] as const)("installs the built source viewer from %s and calls it through fd 3", async (kind) => {
  const { root, data, db, host } = extensionFixture();
  const store = createExtensionStore({ db, dataDir: data, host });
  const pkg = join(root, "package");
  execFileSync(process.execPath, [join(example, "scripts/build.mjs"), pkg]);
  expect(readFileSync(join(pkg, "dist/THIRD_PARTY_NOTICES"), "utf8")).toContain("Copyright (c) 2012 Lea Verou");
  let path = pkg;
  if (kind === "archive") {
    path = join(root, "source-viewer.tgz");
    execFileSync("tar", ["-czf", path, "-C", pkg, "commander-extension.json", "dist"]);
  }
  const inspected = await store.inspect({ kind, path }, signal);
  expect(inspected).toMatchObject({ status: "ready", manifest: { id, version: "0.1.0", permissions: ["read"] } });
  if (inspected.status !== "ready") throw new Error("Package inspection refused");
  const installed = await store.install({ token: inspected.token }, signal);
  expect(installed).toMatchObject({ id, state: "disabled" });
  await store.enable(id);

  const fixture = join(example, "tests/fixtures/a.rs");
  const { size } = await stat(fixture);
  const contributions = installed.manifest.contributes.viewers!.map((viewer) => ({ extensionId: id, viewer }));
  expect(matchViewers({ name: "a.rs", size, head: new Uint8Array() }, contributions))
    .toMatchObject([{ extensionId: id, viewerId: "source" }]);
  expect(matchViewers({ name: "a.unknown", size, head: new Uint8Array() }, contributions)).toEqual([]);

  const file = await open(fixture, "r");
  const params = { viewerId: "source", file: { fileHandle: "fixture", name: "a.rs", size: "31", endpoint: "host:fixture" } };
  try {
    const result = await store.call(id, "viewer.open", params, signal, { serve: {
      fileHandle: "fixture",
      async read({ offset, length }) {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await file.read(buffer, 0, length, Number(offset));
        return buffer.subarray(0, bytesRead);
      },
    } });
    expect(result).toMatchObject({
      total: 1, totalLines: 1,
      blocks: [{ kind: "text", lang: "rust", firstLine: 1, lines: ['let s = "<script>"; // literal'],
        tokens: expect.arrayContaining([{ line: 0, from: 8, to: 18, class: "string" }]) }],
    });
    expect(host.state(id, "0.1.0")).toBe("ready");
    await store.call(id, "viewer.close", { docId: (result as { docId: string }).docId }, signal);
  } finally {
    await file.close();
  }
  await store.disable(id);
  expect(host.state(id, "0.1.0")).toBe("stopped");
  await expect(store.call(id, "viewer.open", params, signal))
    .rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
}, 30_000);
