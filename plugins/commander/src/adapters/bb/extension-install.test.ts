import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, closeSync, readdirSync, renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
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

async function badArchive(format: "tgz" | "zip", items: Parameters<typeof import("./testing/extension-archives.ts").fixtureZip>[0]) {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { readFileSync } = await import("node:fs");
  const { fixtureTar, fixtureZip } = await import("./testing/extension-archives.ts");
  const source = writePackage(join(root, "source"));
  const entries = [
    ...["commander-extension.json", "s36-echo.mjs"].map((name) => ({ name, body: readFileSync(join(source.path, name)) })),
    ...items,
  ];
  const path = join(root, "fixture." + format);
  writeFileSync(path, format === "zip" ? fixtureZip(entries) : await fixtureTar(entries));
  const { install, list } = createExtensionStore({ db, dataDir: data, host });
  return { attempt: install({ kind: "archive", path }, signal), list, data };
}

test("ZIP refuses a stream claiming 10 bytes that expands to 100 MiB and removes staging", async () => {
  const { attempt, list, data } = await badArchive("zip", [{ name: "large", body: Buffer.alloc(104_857_600), declaredSize: 10 }]);
  await expect(attempt).rejects.toMatchObject({ code: "invalid_archive", reason: "size_mismatch" });
  expect(list()).toEqual([]);
  expect(readdirSync(data)).toEqual(["data.db"]);
});

test.each([
  ["/outside", "bad_range"], ["parent/../outside", "bad_range"],
] as const)("ZIP reports a typed refusal for %s", async (name, reason) => {
  const { attempt, data } = await badArchive("zip", [{ name }]);
  await expect(attempt).rejects.toMatchObject({ code: "invalid_archive", reason });
  expect(readdirSync(data)).toEqual(["data.db"]);
});

test.each(["tgz", "zip"] as const)("%s rejects the archive review probes", async (format) => {
  const probes = [
    { items: [{ name: "device", type: "character-device" }], reason: "unsupported_format" },
    { items: [{ name: "pipe", type: "fifo" }], reason: "unsupported_format" },
    { items: [{ name: "dup" }, { name: "dup" }], reason: "duplicate_name" },
    { items: [{ name: "dup" }, { name: "./dup" }], reason: "duplicate_name" },
    { items: [{ name: "Name" }, { name: "name" }], reason: "name_collision" },
    { items: [{ name: "é" }, { name: "e\u0301" }], reason: "name_collision" },
    { items: [{ name: "short", body: Buffer.from("x"), declaredSize: 10 }], reason: "size_mismatch" },
  ] as const;
  for (const { items, reason } of probes) {
    const { attempt, data } = await badArchive(format, [...items]);
    await expect(attempt).rejects.toMatchObject({
      code: reason === "unsupported_format" ? "unsupported" : "invalid_archive", reason,
    });
    expect(readdirSync(data)).toEqual(["data.db"]);
  }
});

function barePackage(root: string, oversized = false) {
  const { path } = writePackage(join(root, "source"));
  const git = (args: string[], input?: string) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd: path, input, stdio: ["pipe", "pipe", "pipe"], encoding: "utf8",
  }).trim();
  git(["init"]);
  git(["add", "."]);
  if (oversized) {
    const hash = git(["hash-object", "-w", "value.txt"]);
    git(["update-index", "--index-info"], Array.from({ length: 9_997 }, (_, i) => `100644 ${hash}\tfixture-${i}\n`).join(""));
  }
  git(["-c", "user.name=S36", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture"]);
  const commit = git(["rev-parse", "HEAD"]);
  const ref = "fixture-branch";
  git(["branch", ref]);
  const bare = join(root, "bare.git");
  git(["clone", "--bare", ".", bare]);
  return { url: pathToFileURL(bare).href, ref, commit };
}

test("Git rejects 10 001 tree files during preflight", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { url, ref } = barePackage(root, true);
  const store = createExtensionStore({ db, dataDir: data, host });
  await expect(store.install({ kind: "git", url, ref }, signal))
    .rejects.toMatchObject({ code: "limit_exceeded", reason: "too_many_entries", message: "Git extension tree exceeds the file limit" });
  expect(readdirSync(data)).toEqual(["data.db"]);
});

test.each(["branch", "commit"] as const)("Git records the fetched SHA and %s ref classification", async (refType) => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { url, ref, commit } = barePackage(root);
  const store = createExtensionStore({ db, dataDir: data, host });
  const result = await store.install({ kind: "git", url, ref: refType === "commit" ? commit : ref }, signal);
  expect(result.source).toMatchObject({ kind: "git", refType, mutable: refType === "branch", commit });
  expect(store.list()[0].source).toEqual(result.source);
});

test("Git failures preserve a bounded diagnostic without echoing the URL", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { url } = barePackage(root);
  const store = createExtensionStore({ db, dataDir: data, host });
  const error = await store.install({ kind: "git", url, ref: "missing-fixture-branch" }, signal).catch((error: unknown) => error);
  expect(error).toMatchObject({ code: "connection_failed", message: expect.stringContaining("missing-fixture-branch") });
  expect(String(error)).not.toContain(url);
});


test("installing an inspected Git package does not fetch its source again", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { url, ref } = barePackage(root);
  const store = createExtensionStore({ db, dataDir: data, host });
  const staged = await store.inspect({ kind: "git", url, ref }, signal);
  if (staged.status !== "ready") throw new Error("Expected ready Git stage");
  renameSync(join(root, "bare.git"), join(root, "unavailable.git"));
  await expect(store.install({ token: staged.token }, signal)).resolves.toMatchObject({
    id: "owner.echo", version: "1.0.0", source: { kind: "git", ref: "fixture-branch", refType: "branch", mutable: true },
  });
  expect(readdirSync(data).sort()).toEqual(["data.db", "extensions"]);
  await store.shutdown();
});
