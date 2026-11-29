import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, closeSync, readdirSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { extensionFixture, writePackage } from "./testing/extension-package.ts";

const load = () => import("./extension-store.ts");
const signal = new AbortController().signal;

test.each(["tgz", "zip"])("installs a %s package with a manifest at the root", async (format) => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const source = writePackage(join(root, "source"));
  mkdirSync(join(source.path, "nested"));
  writeFileSync(join(source.path, "nested/note"), "hello");
  const path = join(root, "package." + format);
  if (format === "tgz") execFileSync("tar", ["-czf", path, "."], { cwd: source.path });
  else execFileSync("zip", ["-qr", path, "."], { cwd: source.path });
  const store = createExtensionStore({ db, dataDir: data, host });
  await expect(store.install({ kind: "archive", path }, signal)).resolves.toMatchObject({ id: "owner.echo", version: "1.0.0" });
  expect(store.verify("owner.echo")).toBe("ok");
});

test.each(["../x", "/x"])("rejects unsafe tar entry %s before publishing the package", async (name) => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  // A valid ustar header with a raw name that tar's creation CLI would sanitize.
  const block = Buffer.alloc(1536);
  block.write(name);
  block.write("0000644\0", 100);
  block.write("00000000000\0", 124);
  block.write("00000000000\0", 136);
  block.fill(32, 148, 156);
  block.write("0", 156);
  block.write("ustar\0", 257);
  const checksum = block.subarray(0, 512).reduce((sum, byte) => sum + byte, 0);
  block.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148);
  const path = join(root, "unsafe.tgz");
  const { gzipSync } = await import("node:zlib");
  writeFileSync(path, gzipSync(block));
  const store = createExtensionStore({ db, dataDir: data, host });
  await expect(store.install({ kind: "archive", path }, signal)).rejects.toThrow(/path/i);
  expect(store.list()).toEqual([]);
  expect(readdirSync(data)).toEqual(["data.db"]);
});

test.each(["symlink", "size", "count"])("rejects package exceeding the %s boundary without publishing files", async (scenario) => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const source = writePackage(join(root, "source"));
  const path = join(source.path, "bad");
  if (scenario === "symlink") symlinkSync("../outside", path);
  if (scenario === "size") {
    writeFileSync(path, "");
    truncateSync(path, 268_435_457);
  }
  if (scenario === "count") {
    for (let i = 0; i < 9_997; i++) closeSync(openSync(path + i, "wx"));
  }
  const store = createExtensionStore({ db, dataDir: data, host });
  await expect(store.install(source, signal)).rejects.toThrow(scenario === "symlink" ? /link/i : /limit/i);
  expect(store.list()).toEqual([]);
  expect(readdirSync(data)).toEqual(["data.db"]);
}, 15_000);

test("installs a tagged file URL from a bare git repository without copying .git", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const source = writePackage(join(root, "source"));
  function git(args: string[]) { execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: source.path, stdio: "pipe" }); }
  git(["init"]);
  git(["add", "."]);
  git(["-c", "user.name=S36", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture"]);
  git(["tag", "v1"]);
  const bare = join(root, "bare.git");
  git(["clone", "--bare", ".", bare]);
  const store = createExtensionStore({ db, dataDir: data, host });
  const installed = await store.install({ kind: "git", url: pathToFileURL(bare).href, ref: "v1" }, signal);
  expect(installed).toMatchObject({ id: "owner.echo", version: "1.0.0" });
  expect(existsSync(join(installed.dir, ".git"))).toBe(false);
  expect(db.prepare("SELECT sha256 FROM extension_files WHERE path = 'value.txt'").get()).toEqual({
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
});

test("accepts an entry path with a dot segment supported by the manifest schema", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const source = writePackage(join(root, "source"));
  const { readFileSync, renameSync } = await import("node:fs");
  const manifest = join(source.path, "commander-extension.json");
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace("s36-echo.mjs", "scripts/./s36-echo.mjs"));
  mkdirSync(join(source.path, "scripts"));
  renameSync(join(source.path, "s36-echo.mjs"), join(source.path, "scripts/s36-echo.mjs"));
  const store = createExtensionStore({ db, dataDir: data, host });
  await expect(store.install(source, signal)).resolves.toMatchObject({ id: "owner.echo", version: "1.0.0" });
});

test.each(["tgz", "zip"])("rejects a %s with a symlink pointing outside the package", async (format) => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const source = writePackage(join(root, "source"));
  symlinkSync("../outside", join(source.path, "escape"));
  const path = join(root, "symlink." + format);
  if (format === "tgz") execFileSync("tar", ["-czf", path, "."], { cwd: source.path });
  else execFileSync("zip", ["-qry", path, "."], { cwd: source.path });
  const store = createExtensionStore({ db, dataDir: data, host });
  await expect(store.install({ kind: "archive", path }, signal)).rejects.toThrow(/symlink/i);
  expect(readdirSync(data)).toEqual(["data.db"]);
});

test("rejects tar hardlinks before extraction", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { linkSync } = await import("node:fs");
  const source = writePackage(join(root, "source"));
  linkSync(join(source.path, "value.txt"), join(source.path, "hard"));
  const path = join(root, "hardlink.tgz");
  execFileSync("tar", ["-czf", path, "."], { cwd: source.path });
  const store = createExtensionStore({ db, dataDir: data, host });
  await expect(store.install({ kind: "archive", path }, signal)).rejects.toThrow(/hardlink/i);
  expect(readdirSync(data)).toEqual(["data.db"]);
});

test("preserves package-internal symlinks and detects a changed target", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { readFileSync, unlinkSync } = await import("node:fs");
  const source = writePackage(join(root, "source"));
  symlinkSync("value.txt", join(source.path, "alias"));
  const store = createExtensionStore({ db, dataDir: data, host });
  const result = await store.install(source, signal);
  expect(readFileSync(join(result.dir, "alias"), "utf8")).toBe("abc");
  unlinkSync(join(result.dir, "alias"));
  symlinkSync("peer.mjs", join(result.dir, "alias"));
  expect(store.verify("owner.echo")).toBe("modified");
});
