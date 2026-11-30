import { execFile } from "node:child_process";
import { cp, mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { createExtensionStore } from "../../src/adapters/bb/extension-store.ts";
import { extensionFixture } from "../../src/adapters/bb/testing/extension-package.ts";
import { createViewerOperations } from "../../src/adapters/bb/viewer-operations.ts";
import { parsePosix } from "../../src/core/path.ts";
import { FakeProvider } from "../../src/core/testing/fake-provider.ts";
import { ViewerDocument } from "../../src/core/extension/viewer-document.ts";

const run = promisify(execFile);
const example = fileURLToPath(new URL("../../extensions/binary-viewer/", import.meta.url));
const id = "makosh.binary-viewer";
const signal = new AbortController().signal;
const native = test.skipIf(process.platform !== "darwin" || process.arch !== "arm64");

let output: string;
beforeAll(async () => {
  if (process.platform !== "darwin" || process.arch !== "arm64") return;
  output = await mkdtemp(join(tmpdir(), "commander-s40b-"));
  await run("bash", [join(example, "scripts/build.sh"), join(output, "package")], { timeout: 115_000 });
}, 120_000);

afterAll(async () => {
  if (output) await rm(output, { recursive: true, force: true });
});

function setup() {
  const { root, host, db, data } = extensionFixture();
  return { root, host, store: createExtensionStore({ db, dataDir: data, host }) };
}

type Store = ReturnType<typeof createExtensionStore>;

async function install(store: Store, kind: "dir" | "archive", path: string) {
  const inspection = await store.inspect({ kind, path }, signal);
  expect(inspection).toMatchObject({ status: "ready" });
  if (inspection.status !== "ready") throw new Error(JSON.stringify(inspection));
  const installed = await store.install({ token: inspection.token }, signal);
  expect(installed).toMatchObject({ id, version: "1.0.0", state: "disabled" });
  await store.enable(id);
}

async function withFile(store: Store, path: string, check: (result: ViewerDocument, readBytes: () => number,
  window: (from: number, count: number) => Promise<ViewerDocument>) => Promise<void>) {
  const file = await open(path, "r");
  let bytes = 0;
  const serve = {
    fileHandle: "test-file",
    async read({ offset, length }: { offset: string; length: number }) {
      bytes += length;
      const content = Buffer.alloc(length);
      const result = await file.read(content, 0, length, Number(offset));
      return content.subarray(0, result.bytesRead);
    },
  };
  try {
    const document = ViewerDocument.parse(await store.call(id, "viewer.open", {
      viewerId: "binary",
      file: { fileHandle: "test-file", name: basename(path), size: String((await stat(path)).size), endpoint: "host:test" },
    }, signal, { serve }));
    const { docId } = document;
    try {
      await check(document, () => bytes, async (from, count) => ViewerDocument.parse(
        await store.call(id, "viewer.window", { docId, from, count }, signal, { serve }),
      ));
    } finally {
      await expect(store.call(id, "viewer.close", { docId }, signal)).resolves.toEqual({});
    }
    await expect(store.call(id, "viewer.window", { docId, from: 0, count: 1 }, signal))
      .rejects.toMatchObject({ code: "not_found" });
  } finally {
    await file.close();
  }
}

native("проходит тесты разборщиков Rust", async () => {
  await run("npm", ["test"], { cwd: example, timeout: 115_000 });
}, 120_000);

native.each(["dir", "archive"] as const)("устанавливает %s, читает ELF и SQLite и отключается", async (kind) => {
  const { root, store } = setup();
  const built = join(output, "package");
  const archive = join(root, "binary-viewer.tgz");
  if (kind === "archive") await run("tar", ["-czf", archive, "-C", built, "commander-extension.json", "bin", "THIRD_PARTY_NOTICES"]);
  await install(store, kind, kind === "dir" ? built : archive);

  await withFile(store, join(example, "tests/fixtures/tiny.elf"), async (doc, _, window) => {
    const [tree, header] = doc.blocks;
    expect(tree?.kind).toBe("tree");
    expect(header?.kind).toBe("hex");
    if (tree?.kind !== "tree") throw new Error("ELF tree expected");
    expect(tree.nodes).toContainEqual({ depth: 1, label: ".text", range: { offset: 128, length: 64 } });
    expect((await window(0, 1)).blocks).toEqual([tree]);
    expect((await window(1, 1)).blocks).toEqual([header]);
  });
  await withFile(store, join(example, "tests/fixtures/tiny.sqlite"), async (doc) => {
    expect(doc.blocks.find((block) => block.kind === "table")).toMatchObject({
      rows: [
        ["books", "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT )"],
        ["authors", "CREATE TABLE authors (id INTEGER PRIMARY KEY)"],
      ],
    });
  });
  await store.disable(id);
  await expect(store.call(id, "viewer.close", { docId: "closed" }, signal))
    .rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
});

native("читает paged.sqlite через бюджет host.read Commander", async () => {
  const { store } = setup();
  await install(store, "dir", join(output, "package"));
  const provider = new FakeProvider("host:test");
  const path = parsePosix("/paged.sqlite");
  provider.put(path, await readFile(join(example, "tests/fixtures/paged.sqlite")), "1");
  const reads = vi.spyOn(provider, "read");
  const viewers = createViewerOperations(store);
  onTestFinished(() => viewers.shutdown());
  const opened = await viewers.openViewer(
    { endpoint: "host:test", path, viewerId: "makosh.binary-viewer/binary" },
    provider, async () => {}, "agent", signal,
  );
  expect(opened.kind).toBe("extension");
  if (opened.kind !== "extension") throw new Error("Extension document expected");
  // BB rejects an RPC response with own properties whose values are undefined.
  expect(opened).not.toHaveProperty("totalLines");
  const rows = opened.window.flatMap((block) => block.kind === "table" ? block.rows : []);
  expect(rows).toHaveLength(14);
  expect(rows[0]?.[0]).toBe("books");
  expect(rows[0]?.[1]).toMatch(/xxxx \*\/\)$/);
  expect(rows[13]).toEqual(["catalog_11", "CREATE TABLE catalog_11 (id INTEGER PRIMARY KEY, name TEXT)"]);
  const callbacks = reads.mock.calls.slice(1);
  expect(callbacks.length).toBeGreaterThan(1);
  expect(callbacks.reduce((total, [, , count]) => total + count, 0)).toBeLessThanOrEqual(1_048_576);
});

native("ограничивает чтение разреженного ELF размером 5 ГиБ", async () => {
  const { root, store } = setup();
  await install(store, "dir", join(output, "package"));
  const path = join(root, "sparse.elf");
  await cp(join(example, "tests/fixtures/tiny.elf"), path);
  const file = await open(path, "r+");
  try { await file.truncate(5_368_709_120); } finally { await file.close(); }
  await withFile(store, path, async (doc, bytes) => {
    expect(doc.blocks.some((block) => block.kind === "tree")).toBe(true);
    expect(bytes()).toBeGreaterThan(0);
    expect(bytes()).toBeLessThanOrEqual(131_072);
  });
});

native.each([
  {
    name: "мусор в fd 3 и немедленный выход",
    create: (entry: string) => writeFile(entry, "#!/bin/sh\nprintf 'garbage' >&3\n"),
    // S39 допускает обе причины при гонке выхода (racingExitFailure в extension-host.test.ts).
    reason: expect.stringMatching(/^(crashed|protocol_error)$/),
  },
  {
    name: "мусор в fd 3 от живого процесса Rust",
    create: (entry: string) => run("rustc", ["tests/fixtures/bad-wire.rs", "-o", entry], { cwd: example }),
    reason: "protocol_error",
  },
])("останавливает процесс и продолжает обслуживать запросы: $name", async ({ create, reason }) => {
  const { host, root, store } = setup();
  const dir = join(root, "broken");
  await cp(join(output, "package"), dir, { recursive: true });
  await create(join(dir, "bin/commander-binary-viewer"));
  await install(store, "dir", dir);
  await expect(store.call(id, "viewer.close", { docId: "closed" }, signal))
    .rejects.toMatchObject({ code: "extension_failed", reason });
  // reset only succeeds after the old session has closed. Observe this before disable can stop it.
  await vi.waitFor(() => expect(host.reset(id, "1.0.0")).toBe(true));
  expect(host.state(id, "1.0.0")).toBe("stopped");
  await store.disable(id);
  const manifest = join(dir, "commander-extension.json");
  await cp(join(output, "package"), dir, { recursive: true, force: true });
  const { readFile } = await import("node:fs/promises");
  const pkg = JSON.parse(await readFile(manifest, "utf8"));
  pkg.version = "1.0.1";
  await writeFile(manifest, JSON.stringify(pkg));
  const inspection = await store.inspect({ kind: "dir", path: dir }, signal);
  if (inspection.status !== "ready") throw new Error(JSON.stringify(inspection));
  await store.update(id, { token: inspection.token }, signal);
  await store.enable(id);
  await withFile(store, join(example, "tests/fixtures/tiny.elf"), async (doc) => {
    expect(doc.blocks.some((block) => block.kind === "tree")).toBe(true);
  });
  expect(host.state(id, "1.0.1")).toBe("ready");
});
