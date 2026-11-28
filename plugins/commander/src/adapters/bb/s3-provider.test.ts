import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { aliasName } from "../../core/s3-keys.ts";
import type { Entry } from "../../core/model.ts";
import { parsePosix, type ResourcePath } from "../../core/path.ts";
import { buildPlan } from "../../core/planner.ts";
import { startFakeS3, type FakeS3 } from "./testing/fake-s3-server.ts";
import { ATOMIC, READ_ONLY, WINDOW, accessOf, makeS3Provider, s3Profile } from "./testing/s3-kit.ts";

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const seg = (t: string) => ({ t });
const at = (...names: string[]): ResourcePath => ({ segments: names.map(seg) });
const nameText = (entry: Entry) => ("t" in entry.name ? entry.name.t : "b:" + entry.name.b);

let fake: FakeS3;
beforeEach(async () => { fake = await startFakeS3(); });
afterEach(async () => { await fake.close(); });

async function listAll(provider: ReturnType<typeof makeS3Provider>, path: ResourcePath, limit = 1000): Promise<Entry[]> {
  const all: Entry[] = [];
  let cursor: string | null = null;
  do {
    const page: { entries: Entry[]; cursor: string | null } = await provider.list(path, { cursor, limit }, signal());
    all.push(...page.entries);
    cursor = page.cursor;
  } while (cursor !== null);
  return all;
}

describe("keys \"x\" and \"x/y\"", () => {
  it("both are listed, \"x\" reads the object, and removing the directory \"x/\" leaves the key \"x\"", async () => {
    fake.put("x", "OBJ");
    fake.put("x/y", "CHILD");
    const provider = makeS3Provider(fake);
    const entries = await listAll(provider, at());
    expect(entries.map((entry) => [entry.kind, nameText(entry)])).toEqual([["file", "b:/3g="], ["dir", "x"]]);
    const object = entries.find((entry) => entry.kind === "file")!;
    expect(object.name).toEqual(aliasName("x"));
    expect(await provider.read({ segments: [object.name] }, 0n, 3, null, signal())).toEqual(bytes("OBJ"));
    expect((await listAll(provider, at("x"))).map(nameText)).toEqual(["y"]);
    // Not empty: refused, nothing removed.
    await expect(provider.remove(at("x"), { kind: "dir" }, signal())).rejects.toMatchObject({ code: "is_a_directory" });
    expect([...fake.objects.keys()].sort()).toEqual(["x", "x/y"]);
    // Only the marker of an emptied directory goes, and the object "x" beside it stays.
    fake.objects.delete("x/y");
    fake.put("x/", "");
    await provider.remove(at("x"), { kind: "dir" }, signal());
    expect([...fake.objects.keys()]).toEqual(["x"]);
    expect(fake.body("x")).toBe("OBJ");
  });
});

describe("keys \"a//b\", \"./c\", \"../d\" (a server that stores them)", () => {
  it("each unrepresentable prefix is one read-only other, never removed with its parent, alias without NUL, keys unchanged", async () => {
    fake.put("a//b", "1");
    fake.put("a//c", "2");
    fake.put("./c", "3");
    fake.put("../d", "4");
    const provider = makeS3Provider(fake);
    const root = await listAll(provider, at());
    expect(root.map((entry) => [entry.kind, nameText(entry)])).toEqual([
      ["other", "b:" + (aliasName("../") as { b: string }).b], ["other", "b:" + (aliasName("./") as { b: string }).b], ["dir", "a"],
    ]);
    const inside = await listAll(provider, at("a"));
    // "a//b" and "a//c" share the prefix "a//": one other, alias("/") = FF FE.
    expect(inside).toHaveLength(1);
    expect(inside[0].kind).toBe("other");
    expect([...Buffer.from((inside[0].name as { b: string }).b, "base64")]).toEqual([0xff, 0xfe]);
    for (const entry of [...root, ...inside]) {
      if ("b" in entry.name) expect(Buffer.from(entry.name.b, "base64").includes(0)).toBe(false);
    }
    // It cannot be read, copied or removed; its parent cannot be removed while it is there.
    const alias = { segments: [seg("a"), inside[0].name] };
    await expect(provider.read(alias, 0n, 1, null, signal())).rejects.toMatchObject({ code: "is_a_directory" });
    await expect(provider.remove(alias, { kind: "other" }, signal())).rejects.toMatchObject({ code: "unsupported" });
    await expect(provider.remove(at("a"), { kind: "dir" }, signal())).rejects.toMatchObject({ code: "is_a_directory" });
    expect([...fake.objects.keys()].sort()).toEqual(["../d", "./c", "a//b", "a//c"]);
  });
});

describe("a plan made when only the object \"x\" existed", () => {
  it("does not touch the directory \"x\" once \"x/y\" exists: removal and read are refused, the object stays reachable as alias(\"x\")", async () => {
    const etag = fake.put("x", "OBJ");
    const provider = makeS3Provider(fake);
    const planned = (await provider.stat(at("x"), signal()))!;
    expect(planned.kind).toBe("file");
    const expected = { size: planned.size, mtimeNs: planned.mtimeNs, version: etag };
    fake.put("x/y", "CHILD");
    expect((await provider.stat(at("x"), signal()))?.kind).toBe("dir");
    await expect(provider.remove(at("x"), { kind: "file", expect: expected }, signal())).rejects.toMatchObject({ code: "changed_since_plan" });
    expect([...fake.objects.keys()].sort()).toEqual(["x", "x/y"]);
    // A read without a planned version is not served from the object either: the name is a directory now.
    await expect(provider.read(at("x"), 0n, 3, null, signal())).rejects.toMatchObject({ code: "is_a_directory" });
    const viaAlias = { segments: [aliasName("x")] };
    expect(await provider.read(viaAlias, 0n, 3, null, signal())).toEqual(bytes("OBJ"));
    await provider.remove(viaAlias, { kind: "file", expect: { size: "3", mtimeNs: planned.mtimeNs, version: etag } }, signal());
    expect([...fake.objects.keys()]).toEqual(["x/y"]);
  });
});

describe("listing is complete under concurrent writes", () => {
  it("1500 keys, 3 written while paging: every pre-existing key is listed exactly once", async () => {
    const before = Array.from({ length: 1500 }, (_, index) => `k${String(index).padStart(4, "0")}`);
    for (const key of before) fake.put(key, "v");
    const provider = makeS3Provider(fake);
    const names: string[] = [];
    let cursor: string | null = null;
    let page = 0;
    do {
      const result: { entries: Entry[]; cursor: string | null } = await provider.list(at(), { cursor, limit: 1000 }, signal());
      names.push(...result.entries.map(nameText));
      cursor = result.cursor;
      if (page++ === 0) for (const key of ["k0000a", "k0750a", "k1499a"]) fake.put(key, "new");
    } while (cursor !== null);
    expect(page).toBe(2);
    for (const key of before) expect(names.filter((name) => name === key)).toHaveLength(1);
    expect(new Set(names).size).toBe(names.length);
    // k0000a and k0750a sort inside the first page's range (already passed); only k1499a can still show up.
    expect(names.filter((name) => name.endsWith("a"))).toEqual(["k1499a"]);
  }, 30_000);
});

describe("what a profile allows decides what the provider declares", () => {
  it("fresh probe with atomic create and replace → write, mkdir, remove and atomicReplace", async () => {
    const provider = makeS3Provider(fake, { access: accessOf(await s3Profile(fake.port, { probe: {} })) });
    expect([...provider.capabilities].sort()).toEqual(["atomicReplace", "list", "mkdir", "read", "remove", "seek", "stat", "write"]);
  });

  it("stale probe (the server now says another Server header) drops atomicReplace until a new owner profile_test; the check-window write needs a fresh atomic probe or the consent", async () => {
    const provider = makeS3Provider(fake, { access: accessOf(await s3Profile(fake.port, { probe: { server: "Other/9" } })) });
    // Before any answer the server's header is unknown: the probe still holds.
    expect(provider.capabilities.has("atomicReplace")).toBe(true);
    await provider.stat(at("missing"), signal());
    expect(provider.capabilities.has("atomicReplace")).toBe(false);
    // A stale probe alone grants no write either.
    expect(provider.capabilities.has("write")).toBe(false);
    const consenting = makeS3Provider(fake, { access: accessOf(await s3Profile(fake.port, { probe: { server: "Other/9" }, consent: true })) });
    await consenting.stat(at("missing"), signal());
    expect([...consenting.capabilities].sort()).toEqual(["list", "mkdir", "read", "remove", "seek", "stat", "write"]);
  });

  it("a fresh probe that did NOT confirm atomicity and checkWindowConsent=false → unsupported/capability_write, 0 bytes written", async () => {
    const profile = await s3Profile(fake.port, { probe: { atomicCreate: false, atomicReplace: false } });
    const provider = makeS3Provider(fake, { access: accessOf(profile) });
    expect(provider.capabilities.has("write")).toBe(false);
    await expect(provider.openWrite(at("f"), { tempName: seg(".f.part"), size: "3" }, signal())).rejects.toMatchObject({
      code: "unsupported", reason: "capability_write",
    });
    await expect(provider.mkdir(at("d"), signal())).rejects.toMatchObject({ code: "unsupported", reason: "capability_mkdir" });
    expect(fake.requests).toHaveLength(0);
    expect(fake.objects.size).toBe(0);
  });

  it("neither a probe nor the consent → unsupported/capability_write with no request at all", async () => {
    const provider = makeS3Provider(fake, { access: READ_ONLY });
    await expect(provider.openWrite(at("f"), { tempName: seg(".f.part"), size: "3" }, signal())).rejects.toMatchObject({ reason: "capability_write" });
    expect(fake.requests).toHaveLength(0);
  });

  it("a replacement without atomicReplace is unsupported/capability_atomicReplace and the target stays", async () => {
    fake.put("t.txt", "old");
    const provider = makeS3Provider(fake, { access: WINDOW });
    const current = (await provider.stat(at("t.txt"), signal()))!;
    const session = await provider.openWrite(at("t.txt"), { tempName: seg(".t.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    await expect(session.commit({ replace: true, expectTarget: { size: current.size, mtimeNs: current.mtimeNs, version: current.version } }, signal()))
      .rejects.toMatchObject({ code: "unsupported", reason: "capability_atomicReplace" });
    expect(fake.body("t.txt")).toBe("old");
  });

  it("a create with a confirmed atomic probe sends If-None-Match; a stale expectTarget on replace sends no PUT", async () => {
    const provider = makeS3Provider(fake, { access: ATOMIC });
    const created = await provider.openWrite(at("n.txt"), { tempName: seg(".n.part"), size: "3" }, signal());
    await created.write(0n, bytes("one"), signal());
    await created.commit({ replace: false, expectTarget: null }, signal());
    expect(fake.body("n.txt")).toBe("one");
    const again = await provider.openWrite(at("n.txt"), { tempName: seg(".n2.part"), size: "3" }, signal());
    await again.write(0n, bytes("two"), signal());
    await expect(again.commit({ replace: false, expectTarget: null }, signal())).rejects.toMatchObject({ code: "already_exists" });
    expect(fake.body("n.txt")).toBe("one");
    const stale = await provider.openWrite(at("n.txt"), { tempName: seg(".n3.part"), size: "3" }, signal());
    await stale.write(0n, bytes("six"), signal());
    fake.clearRequests();
    await expect(stale.commit({ replace: true, expectTarget: { size: "3", mtimeNs: "1", version: '"stale"' } }, signal()))
      .rejects.toMatchObject({ code: "changed_since_plan" });
    expect(fake.requests.filter((request) => request.method === "PUT")).toHaveLength(0);
    expect(fake.body("n.txt")).toBe("one");
  });

  it("an owner-consented window write looks first (HEAD), and refuses an existing target", async () => {
    fake.put("w.txt", "mine");
    const provider = makeS3Provider(fake, { access: WINDOW });
    const session = await provider.openWrite(at("w.txt"), { tempName: seg(".w.part"), size: "5" }, signal());
    await session.write(0n, bytes("yours"), signal());
    fake.clearRequests();
    await expect(session.commit({ replace: false, expectTarget: null }, signal())).rejects.toMatchObject({ code: "already_exists" });
    expect(fake.requests.map((request) => request.method)).toContain("HEAD");
    expect(fake.requests.filter((request) => request.method === "PUT")).toHaveLength(0);
    expect(fake.body("w.txt")).toBe("mine");
  });
});

describe("batch rename on S3", () => {
  it("is unsupported/capability_rename at plan time", async () => {
    fake.put("src/a.txt", "1");
    const provider = makeS3Provider(fake, { access: ATOMIC });
    const pending = buildPlan({
      kind: "rename", initiator: { kind: "owner" }, sources: [{ endpoint: provider.endpoint.id, path: parsePosix("/src/a.txt") }],
      targetDir: null, newName: null, conflictPolicy: "ask", verify: "size", pattern: { template: "[N]_[C]", counter: { start: 1, step: 1, width: 3 } },
    }, {
      provider: () => provider, now: () => new Date("2026-11-28T00:00:00.000Z"), uuid: () => "00000000-0000-4000-8000-000000000005",
      limits: { maxItems: 100, maxDepth: 32 }, protectedPathsFor: () => [],
    }, signal());
    await expect(pending).rejects.toMatchObject({ code: "unsupported", reason: "capability_rename" });
    await expect(provider.rename(at("a"), at("b"), { replace: false }, signal())).rejects.toMatchObject({ reason: "capability_rename" });
  });
});

describe("redirects never carry credentials", () => {
  async function redirected(target: (other: FakeS3) => string, otherOptions: Parameters<typeof startFakeS3>[0] = {}) {
    const other = await startFakeS3(otherOptions);
    const first = await startFakeS3({
      intercept: () => ({ status: 307, headers: { location: target(other) + "/bucket/x" } }),
    });
    try {
      const provider = makeS3Provider(first, { access: ATOMIC });
      for (const call of [
        () => provider.stat(at("x"), signal()),
        () => provider.list(at(), { cursor: null, limit: 10 }, signal()),
        () => provider.read(at("x"), 0n, 1, { size: "1", mtimeNs: "1", version: '"v"' }, signal()),
      ]) {
        const failure = await call().then(() => null, (error: unknown) => error);
        expect(failure).toBeInstanceOf(CommanderError);
        expect((failure as CommanderError).code).toBe("connection_failed");
        expect((failure as CommanderError).retryable).toBe(false);
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(other.requests).toHaveLength(0);
      expect(other.requests.filter((request) => request.authorization)).toHaveLength(0);
      expect(first.requests.length).toBeGreaterThan(0);
    } finally {
      await first.close();
      await other.close();
    }
  }

  it("to another host (a different name for the same machine) → refused, nothing sent there", async () => {
    await redirected((other) => `https://localhost:${other.port}`);
  });
  it("to another port → refused, nothing sent there", async () => {
    await redirected((other) => `https://127.0.0.1:${other.port}`);
  });
  it("from https to http → refused, nothing sent there", async () => {
    await redirected((other) => `http://127.0.0.1:${other.port}`, { scheme: "http" });
  });
});

describe("the secret", () => {
  it("is read once, only when the first request is made, and never appears in an error", async () => {
    let reads = 0;
    const provider = makeS3Provider(fake, { secret: async () => { reads++; return { secretAccessKey: "s3cr3t-fixture" }; } });
    expect(reads).toBe(0);
    await provider.stat(at("a"), signal());
    await provider.stat(at("b"), signal());
    expect(reads).toBe(1);
    const down = makeS3Provider(fake, { pin: "0".repeat(64) });
    const failure = await down.stat(at("a"), signal()).then(() => null, (error: unknown) => error as CommanderError);
    expect(failure?.reason).toBe("tls_rejected");
    expect(JSON.stringify(failure?.toShape())).not.toContain("s3cr3t-fixture");
    expect(fake.requests.every((request) => request.authorization)).toBe(true);
  });
});

describe("Vault is unavailable", () => {
  it("the secret cannot be read → auth_failed/credential_unavailable, no request sent, no secret in the text", async () => {
    const { createVaultClient } = await import("./vault-client.ts");
    const vault = createVaultClient({ callRpc: async () => { throw new Error("down s3cr3t-fixture"); } } as never);
    const provider = makeS3Provider(fake, { secret: async () => {
      const envelope = await vault.get("cmdr:v1:s3:5b568675-f842-4a96-83e0-78ae53d96024:" + "a".repeat(32), signal());
      return envelope.secret as { secretAccessKey: string };
    } });
    const failure = await provider.stat(at("a"), signal()).then(() => null, (error: unknown) => error as CommanderError);
    expect(failure).toBeInstanceOf(CommanderError);
    expect([failure?.code, failure?.reason, failure?.retryable]).toEqual(["auth_failed", "credential_unavailable", true]);
    expect(JSON.stringify(failure?.toShape())).not.toContain("s3cr3t-fixture");
    expect(fake.requests).toHaveLength(0);
  });
});
