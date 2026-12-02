import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { createBackupVault } from "../../src/adapters/bb/backup-vault/index.ts";
const id = "40efe309-9124-446c-8e54-806e7652d937";
const otherId = "40efe309-9124-446c-8e54-806e7652d938";
const ref = `refs/ledger-backups/${id}`;
const otherRef = `refs/ledger-backups/${otherId}`;
const key = Buffer.alloc(32, 0x31);
const payload = Buffer.from("private snapshot\0\xff", "latin1");

function git(dir: string, args: string[], input?: Buffer | string): Buffer {
  return execFileSync("git", ["--git-dir", dir, ...args], { input, stdio: ["pipe", "pipe", "pipe"] });
}

async function fixture(t: TestContext, maxPackageBytes?: number) {
  const root = await mkdtemp(join(tmpdir(), "ledger-vault-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "vault.git");
  git(dir, ["init", "--bare", "--quiet"]);
  return { root, dir, vault: createBackupVault({ gitDir: dir, maxPackageBytes }) };
}

test("stores authenticated ciphertext with neutral Git metadata and restores the original bytes", async (t) => {
  const { dir, vault } = await fixture(t);
  const commit = await vault.write(id, payload, key);
  assert.equal(git(dir, ["rev-parse", ref]).toString().trim(), commit);
  assert.equal(git(dir, ["show", "-s", "--format=%an <%ae>%n%s", commit]).toString(),
    "Ledger Backup <backup@localhost>\nEncrypted backup\n");
  const container = git(dir, ["cat-file", "blob", `${commit}:snapshot.enc`]);
  assert.equal(container.includes(payload), false);
  assert.equal(container.includes(key), false);
  assert.deepEqual(Buffer.from(await vault.restore(id, key)), payload);
  await assert.rejects(vault.restore(id, Buffer.alloc(32, 0x32)), { code: "authentication" });
  await assert.rejects(vault.restore(id, new Uint8Array(31)), { code: "invalid-key" });
});

test("rejects ciphertext edits, unknown versions and a valid commit under a different snapshot ID", async (t) => {
  const { dir, vault } = await fixture(t);
  const commit = await vault.write(id, payload, key);
  git(dir, ["update-ref", otherRef, commit]);
  await assert.rejects(vault.restore(otherId, key), { code: "authentication" });
  const original = git(dir, ["cat-file", "blob", `${commit}:snapshot.enc`]);
  for (const [offset, code] of [[original.length - 1, "authentication"], [4, "format"]] as const) {
    const changed = Buffer.from(original);
    changed[offset] ^= 0x80;
    const blob = git(dir, ["hash-object", "-w", "--stdin"], changed).toString().trim();
    const tree = git(dir, ["mktree"], `100644 blob ${blob}\tsnapshot.enc\n`).toString().trim();
    const replacement = git(dir, [
      "-c", "user.name=Fixture", "-c", "user.email=fixture@localhost",
      "commit-tree", "--no-gpg-sign", tree, "-m", "Fixture",
    ]).toString().trim();
    git(dir, ["update-ref", ref, replacement]);
    await assert.rejects(vault.restore(id, key), { code });
  }
});

test("concurrent retries converge on one commit and a different package cannot overwrite it", async (t) => {
  const { dir, vault } = await fixture(t);
  const writes = await Promise.all(Array.from({ length: 5 }, () => vault.write(id, payload, key)));
  assert.equal(new Set(writes).size, 1);
  await vault.write(otherId, Buffer.from("another package"), key);
  assert.equal(await vault.write(id, payload, key), writes[0]);
  await assert.rejects(vault.write(id, Buffer.from("replacement"), key), { code: "conflict" });
  assert.equal(git(dir, ["rev-parse", ref]).toString().trim(), writes[0]);
});

test("keeps an interrupted stream and a failed Git ref transaction unpublished", async (t) => {
  const { dir, vault } = await fixture(t);
  const abort = new AbortController();
  async function* interrupted() {
    yield Buffer.from("partial");
    abort.abort();
    yield Buffer.from("unreachable");
  }
  await assert.rejects(vault.write(id, interrupted(), key, abort.signal), { name: "AbortError" });
  await assert.rejects(vault.restore(id, key), { code: "not-found" });

  await mkdir(join(dir, "refs/ledger-backups"), { recursive: true });
  const lock = join(dir, `${ref}.lock`);
  await writeFile(lock, "");
  await assert.rejects(vault.write(id, payload, key), { code: "git" });
  await assert.rejects(vault.restore(id, key), { code: "not-found" });
  await rm(lock);
  await vault.write(id, payload, key);
  assert.deepEqual(Buffer.from(await vault.restore(id, key)), payload);
});

test("bounds bytes and streams on write and bounds existing containers before restore", async (t) => {
  const { dir, vault } = await fixture(t, 3);
  await assert.rejects(vault.write(id, Buffer.from("1234"), key), { code: "size" });
  async function* tooLarge() {
    yield Buffer.from("12");
    yield Buffer.from("34");
  }
  await assert.rejects(vault.write(id, tooLarge(), key), { code: "size" });
  await assert.rejects(vault.restore(id, key), { code: "not-found" });
  await vault.write(id, Buffer.from("123"), key);
  assert.equal(Buffer.from(await vault.restore(id, key)).toString(), "123");
  await assert.rejects(createBackupVault({ gitDir: dir, maxPackageBytes: 2 }).restore(id, key), { code: "size" });
  await vault.write(otherId, Buffer.alloc(0), key);
  assert.equal((await vault.restore(otherId, key)).byteLength, 0);
});

test("copies mutable stream chunks before requesting the next chunk", async (t) => {
  const { vault } = await fixture(t);
  async function* reusedBuffer() {
    const chunk = Buffer.from("abc");
    yield chunk;
    chunk.write("def");
    yield chunk;
    chunk.fill(0);
  }
  await vault.write(id, reusedBuffer(), key);
  assert.equal(Buffer.from(await vault.restore(id, key)).toString(), "abcdef");
});

test("rejects a tree used in place of a backup commit", async (t) => {
  const { dir, vault } = await fixture(t);
  const commit = await vault.write(id, payload, key);
  const tree = git(dir, ["rev-parse", `${commit}^{tree}`]).toString().trim();
  git(dir, ["update-ref", ref, tree]);
  await assert.rejects(vault.restore(id, key), { code: "format" });
});

test("accepts a backup synchronized by a local bare Git ref transfer", async (t) => {
  const { dir, root, vault } = await fixture(t);
  const replica = join(root, "replica.git");
  git(replica, ["init", "--bare", "--quiet"]);
  const commit = await vault.write(id, payload, key);
  git(replica, ["fetch", "--quiet", dir, `${ref}:${ref}`]);
  const restored = createBackupVault({ gitDir: replica });
  assert.deepEqual(Buffer.from(await restored.restore(id, key)), payload);
  assert.equal(await restored.write(id, payload, key), commit);
});
