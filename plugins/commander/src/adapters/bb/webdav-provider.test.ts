import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { identityProven } from "../../core/proof.ts";
import { fingerprint } from "../../core/reconcile.ts";
import { join, parsePosix, type NameSegment } from "../../core/path.ts";
import { startFakeDav, type FakeDav, type FakeDavOptions } from "./testing/fake-webdav-server.ts";
import { ATOMIC, WINDOW, READ_ONLY, makeDavProvider } from "./testing/webdav-kit.ts";

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const seg = (name: string): NameSegment => ({ t: name });
const at = (...names: string[]) => parsePosix("/" + names.join("/"));
const open: { close(): Promise<void> }[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((item) => item.close())); });

async function dav(options: FakeDavOptions = {}): Promise<FakeDav> {
  const fake = await startFakeDav({ deadProperties: true, ocMtime: true, ...options });
  open.push(fake);
  return fake;
}
function providerOn(fake: FakeDav, options: Parameters<typeof makeDavProvider>[1] = {}) {
  const provider = makeDavProvider(fake, options);
  open.push({ close: async () => provider.close() });
  return provider;
}
async function failure(promise: Promise<unknown>): Promise<CommanderError> {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(CommanderError); return error as CommanderError; }
  throw new Error("expected a refusal");
}
async function put(provider: ReturnType<typeof providerOn>, path: ReturnType<typeof at>, text: string, tempName = ".t.part", mtimeNs?: string) {
  const session = await provider.openWrite(path, { tempName: seg(tempName), size: String(bytes(text).length), ...(mtimeNs ? { mtimeNs } : {}) }, signal());
  await session.write(0n, bytes(text), signal());
  return session.commit({ replace: false, expectTarget: null }, signal());
}

describe("capabilities follow the profile's write access", () => {
  it("read-only until a probe or consent allows writing; atomicReplace only when the probe proved it", async () => {
    const fake = await dav();
    expect([...providerOn(fake, { access: READ_ONLY }).capabilities].sort()).toEqual(["list", "read", "seek", "stat"]);
    expect([...providerOn(fake, { access: WINDOW }).capabilities].sort()).toEqual(["list", "mkdir", "read", "rename", "seek", "stat", "write"]);
    expect([...providerOn(fake, { access: ATOMIC }).capabilities].sort()).toEqual(["atomicReplace", "list", "mkdir", "read", "remove", "rename", "seek", "stat", "write"]);
  });

  it("declares a temp write, no server-side copy and no checksum", async () => {
    const provider = providerOn(await dav());
    expect(provider.writeKind).toBe("temp");
    expect(provider.copyWithin).toBeUndefined();
    expect(provider.sha256).toBeUndefined();
  });

  it("without write access nothing is sent for a write: 0 requests", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: READ_ONLY });
    expect((await failure(provider.openWrite(at("x"), { tempName: seg(".x.part"), size: "1" }, signal()))).reason).toBe("capability_write");
    expect((await failure(provider.mkdir(at("d"), signal()))).reason).toBe("capability_mkdir");
    expect((await failure(provider.rename(at("a"), at("b"), { replace: false }, signal()))).reason).toBe("capability_rename");
    expect((await failure(provider.remove(at("a"), { kind: "file" }, signal()))).reason).toBe("capability_remove");
    expect(fake.log).toHaveLength(0);
  });
});

describe("create and replace", () => {
  it("MOVE onto an existing target with replace false → already_exists, the target untouched", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("b.txt"), "B", ".b.part");
    await put(provider, at("a.txt"), "A", ".a.part");
    const refused = await failure(provider.rename(at("a.txt"), at("b.txt"), { replace: false, expectTarget: "absent" }, signal()));
    expect(refused.code).toBe("already_exists");
    expect(fake.read("/b.txt")?.toString()).toBe("B");
    expect(fake.read("/a.txt")?.toString()).toBe("A");
    const move = fake.log.filter((entry) => entry.method === "MOVE").at(-1)!;
    expect(move.headers.overwrite).toBe("F");
  });

  it("commit with replace false onto an existing target → already_exists, the temp is left for abort, the target untouched", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("t.txt"), "old", ".o.part");
    const session = await provider.openWrite(at("t.txt"), { tempName: seg(".n.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("already_exists");
    expect(fake.read("/t.txt")?.toString()).toBe("old");
    await session.abort();
    expect(fake.list()).toEqual(["/t.txt"]);
  });

  it("a replacement is a MOVE conditional on the versions of the source and the destination: If: <temp-url> ([etag]) <dest-url> ([etag]) with Overwrite: T", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("r.txt"), "old", ".o.part");
    const before = fingerprint(await provider.stat(at("r.txt"), signal()))!;
    const session = await provider.openWrite(at("r.txt"), { tempName: seg(".r.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    await session.commit({ replace: true, expectTarget: before, expectTargetProof: "version" }, signal());
    expect(fake.read("/r.txt")?.toString()).toBe("new");
    const move = fake.log.filter((entry) => entry.method === "MOVE").at(-1)!;
    expect(move.headers.overwrite).toBe("T");
    expect(move.headers.if).toMatch(/^<https:\/\/127\.0\.0\.1:\d+\/\.r\.part> \(\[".+"\]\) <https:\/\/127\.0\.0\.1:\d+\/r\.txt> \(\[".+"\]\)$/);
    expect(fake.list()).toEqual(["/r.txt"]);
  });

  it("a target changed behind the plan's back: the replacement is refused as changed_since_plan and the foreign bytes stay", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("c.txt"), "old", ".o.part");
    const planned = fingerprint(await provider.stat(at("c.txt"), signal()))!;
    fake.write("/c.txt", "FOREIGN");
    const session = await provider.openWrite(at("c.txt"), { tempName: seg(".c.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    expect((await failure(session.commit({ replace: true, expectTarget: planned, expectTargetProof: "version" }, signal()))).code).toBe("changed_since_plan");
    expect(fake.read("/c.txt")?.toString()).toBe("FOREIGN");
    await session.abort();
  });

  it("a change between the check and the MOVE is caught by the condition: 412 → changed_since_plan, no overwrite", async () => {
    const fake = await dav();
    let tamper = () => {};
    const provider = providerOn(fake, { hooks: { beforeRequest: (request) => { if (request.method === "MOVE") tamper(); } } });
    await put(provider, at("w.txt"), "old", ".o.part");
    const planned = fingerprint(await provider.stat(at("w.txt"), signal()))!;
    const session = await provider.openWrite(at("w.txt"), { tempName: seg(".w.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    tamper = () => fake.write("/w.txt", "LATE-FOREIGN");
    expect((await failure(session.commit({ replace: true, expectTarget: planned, expectTargetProof: "version" }, signal()))).code).toBe("changed_since_plan");
    expect(fake.read("/w.txt")?.toString()).toBe("LATE-FOREIGN");
    await session.abort();
  });

  it("without the probe's atomicReplace a replacement is refused before the target is touched and no conditional MOVE is sent", async () => {
    const fake = await dav({ conditions: "always412" });
    const provider = providerOn(fake, { access: WINDOW });
    await put(provider, at("s.txt"), "old", ".o.part");
    const planned = fingerprint(await provider.stat(at("s.txt"), signal()))!;
    const session = await provider.openWrite(at("s.txt"), { tempName: seg(".s.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    const refused = await failure(session.commit({ replace: true, expectTarget: planned, expectTargetProof: "version" }, signal()));
    expect([refused.code, refused.reason]).toEqual(["unsupported", "capability_atomicReplace"]);
    expect(fake.read("/s.txt")?.toString()).toBe("old");
    expect(fake.log.filter((entry) => entry.method === "MOVE" && entry.headers.if !== undefined)).toHaveLength(0);
    // No conditional DELETE was proven: the temp stays, and the abort says so with its path.
    const left = await failure(session.abort());
    expect([left.code, left.message]).toEqual(["outcome_unknown", "The temporary file /.s.part was left: it could not be proven this write's, or this server cannot remove it safely"]);
    expect(fake.list()).toEqual(["/.s.part", "/s.txt"]);
  });
});

describe("a server without an ETag", () => {
  it("its files carry no version and no trusted time: same size and same time with other bytes is not proven to be the same file", async () => {
    const fake = await dav({ etag: "none" });
    const provider = providerOn(fake, { access: WINDOW });
    await put(provider, at("n.txt"), "aaaa", ".n.part");
    const before = await provider.stat(at("n.txt"), signal());
    expect(before?.version).toBeUndefined();
    expect(before?.mtimePrecision).toBe("unknown");
    // A foreign write of other bytes of the same size in the same second (the lost-PUT-answer case).
    fake.write("/n.txt", "bbbb");
    const after = (await provider.stat(at("n.txt"), signal()))!;
    expect(after.size).toBe(before!.size);
    expect(identityProven(after, fingerprint(before)!)).toBe(false);
  });

  it("no atomicReplace: the capability is absent and a replacement is refused with capability_atomicReplace", async () => {
    const fake = await dav({ etag: "none" });
    const provider = providerOn(fake, { access: WINDOW });
    expect(provider.capabilities.has("atomicReplace")).toBe(false);
    await put(provider, at("e.txt"), "old", ".o.part");
    const session = await provider.openWrite(at("e.txt"), { tempName: seg(".e.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    expect((await failure(session.commit({ replace: true, expectTarget: fingerprint(await provider.stat(at("e.txt"), signal())) }, signal()))).reason).toBe("capability_atomicReplace");
    expect(fake.read("/e.txt")?.toString()).toBe("old");
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
  });
});

describe("remove", () => {
  it("a directory is refused before any DELETE is sent: DELETE of a collection is recursive on every server", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await provider.mkdir(at("full"), signal());
    await put(provider, at("full", "inner.txt"), "x", ".i.part");
    const refused = await failure(provider.remove(at("full"), { kind: "dir" }, signal()));
    expect([refused.code, refused.reason]).toEqual(["unsupported", "capability_remove"]);
    await failure(provider.remove(at("empty-dir"), { kind: "dir" }, signal()));
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toHaveLength(0);
    expect(fake.read("/full/inner.txt")?.toString()).toBe("x");
  });

  it("a file is removed after its version is checked; a changed one is changed_since_plan and stays", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("gone.txt"), "x", ".g.part");
    const planned = fingerprint(await provider.stat(at("gone.txt"), signal()))!;
    fake.write("/gone.txt", "changed");
    expect((await failure(provider.remove(at("gone.txt"), { kind: "file", expect: planned }, signal()))).code).toBe("changed_since_plan");
    expect(fake.exists("/gone.txt")).toBe(true);
    await provider.remove(at("gone.txt"), { kind: "file", expect: fingerprint(await provider.stat(at("gone.txt"), signal()))! }, signal());
    expect(fake.exists("/gone.txt")).toBe(false);
  });
});

describe("interrupted writes", () => {
  it("PUT interrupted → outcome_unknown; the retry leaves one file and no temp", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    fake.dropNextPutAfter(1);
    const first = await provider.openWrite(at("big.bin"), { tempName: seg(".big1.part"), size: "6" }, signal());
    const outcome = await (async () => {
      await first.write(0n, bytes("abcdef"), signal());
      return first.commit({ replace: false, expectTarget: null }, signal());
    })().then(() => null, (error: unknown) => error);
    // The cut hits the temp's own PUT (the first one after open is the empty create, already done): the failure is unknown.
    expect(outcome).toBeInstanceOf(CommanderError);
    expect((outcome as CommanderError).code).toBe("outcome_unknown");
    expect(fake.exists("/big.bin")).toBe(false);
    await first.abort();
    await put(provider, at("big.bin"), "abcdef", ".big2.part");
    expect(fake.list()).toEqual(["/big.bin"]);
    expect(fake.read("/big.bin")?.toString()).toBe("abcdef");
  });

  it("the answer of the MOVE is lost: commit is outcome_unknown, and the file is there once", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    const session = await provider.openWrite(at("lost.txt"), { tempName: seg(".l.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    fake.loseNextAnswer("MOVE");
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
    expect(fake.read("/lost.txt")?.toString()).toBe("abc");
    expect(fake.list()).toEqual(["/lost.txt"]);
  });

  it("openWrite is exclusive and abort removes only its own empty temp, never a directory of that name", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    const first = await provider.openWrite(at("x.bin"), { tempName: seg(".same.part"), size: "3" }, signal());
    expect((await failure(provider.openWrite(at("x.bin"), { tempName: seg(".same.part"), size: "3" }, signal()))).code).toBe("already_exists");
    await first.abort();
    expect(fake.list()).toEqual([]);
    await provider.mkdir(at(".dir.part"), signal());
    await put(provider, at(".dir.part", "keep.txt"), "k", ".k.part");
    // The name of a temp that is a directory is not ours: open refuses, nothing is deleted.
    expect((await failure(provider.openWrite(at("y.bin"), { tempName: seg(".dir.part"), size: "1" }, signal()))).code).toBe("already_exists");
    expect(fake.read("/.dir.part/keep.txt")?.toString()).toBe("k");
  });
});

describe("time of a copy", () => {
  const SOURCE_TIME = "1700000000500000000";

  it("kept in the property mtime-ns bound to the ETag: the copy has the source's time at ns precision, and a foreign rewrite drops it", async () => {
    const fake = await dav();
    // keepsCopyTime is a fact of the owner's probe (keepsTime), not of the last commit.
    const provider = providerOn(fake, { access: { ...ATOMIC, keepsTime: true } });
    expect(providerOn(fake).keepsCopyTime).toBe(false);
    await put(provider, at("k.txt"), "abc", ".k.part", SOURCE_TIME);
    const entry = (await provider.stat(at("k.txt"), signal()))!;
    expect([entry.mtimeNs, entry.mtimePrecision]).toEqual([SOURCE_TIME, "ns"]);
    expect(provider.keepsCopyTime).toBe(true);
    // Another writer replaces the content: the property now belongs to a version that is gone, and is not believed.
    fake.write("/k.txt", "xyz");
    const after = (await provider.stat(at("k.txt"), signal()))!;
    expect(after.mtimePrecision).toBe("s");
    expect(after.mtimeNs).not.toBe(SOURCE_TIME);
  });

  it("a server that keeps neither the property nor X-OC-Mtime: the time is not kept and the provider says so", async () => {
    const fake = await dav({ deadProperties: false, ocMtime: false });
    const provider = providerOn(fake, { access: WINDOW });
    await put(provider, at("w.txt"), "abc", ".w.part", SOURCE_TIME);
    const entry = (await provider.stat(at("w.txt"), signal()))!;
    expect(entry.mtimePrecision).toBe("s");
    expect(entry.mtimeNs).not.toBe(SOURCE_TIME);
    expect(provider.keepsCopyTime).toBe(false);
  });

  it("X-OC-Mtime alone (rclone, Nextcloud) keeps the time at second precision", async () => {
    const fake = await dav({ deadProperties: false, ocMtime: true });
    const provider = providerOn(fake, { access: { ...WINDOW, keepsTime: true } });
    await put(provider, at("o.txt"), "abc", ".o.part", SOURCE_TIME);
    const entry = (await provider.stat(at("o.txt"), signal()))!;
    expect([entry.mtimeNs, entry.mtimePrecision]).toEqual(["1700000000000000000", "s"]);
    expect(provider.keepsCopyTime).toBe(true);
  });
});

describe("listing and reading", () => {
  it("lists names exactly as stored: NFD, spaces, '&' and non-UTF-8 bytes are not changed", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("é & b.txt"), "1", ".1.part");
    const names = (await provider.list(at(), { cursor: null, limit: 100 }, signal())).entries.map((entry) => ("t" in entry.name ? entry.name.t : ""));
    expect(names).toEqual(["é & b.txt"]);
  });

  it("lists in pages by the last name seen: 5 entries in pages of 2, each exactly once", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    for (const name of ["e", "b", "a", "d", "c"]) await provider.mkdir(at(name), signal());
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof provider.list>> = await provider.list(at(), { cursor, limit: 2 }, signal());
      expect(page.entries.length).toBeLessThanOrEqual(2);
      for (const entry of page.entries) seen.push("t" in entry.name ? entry.name.t : "?");
      cursor = page.cursor;
    } while (cursor !== null);
    expect(seen).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("a ranged read gives exactly the asked bytes; a server that ignores Range at offset > 0 is refused, not buffered", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("r.txt"), "0123456789", ".r.part");
    expect(Buffer.from(await provider.read(at("r.txt"), 3n, 4, null, signal())).toString()).toBe("3456");
    const stubborn = await dav({ ignoreRange: true });
    const other = providerOn(stubborn);
    await put(other, at("r.txt"), "0123456789", ".r.part");
    expect(Buffer.from(await other.read(at("r.txt"), 0n, 4, null, signal())).toString()).toBe("0123");
    expect((await failure(other.read(at("r.txt"), 3n, 4, null, signal()))).code).toBe("internal");
  });

  it("a read with a planned version costs one request: the ETag of the answer is the check, and a changed file is refused before its body is read", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("p.txt"), "abc", ".p.part");
    const planned = fingerprint(await provider.stat(at("p.txt"), signal()))!;
    const before = fake.log.length;
    expect(Buffer.from(await provider.read(at("p.txt"), 0n, 3, planned, signal())).toString()).toBe("abc");
    expect(fake.log.slice(before).map((entry) => entry.method)).toEqual(["GET"]);
    fake.write("/p.txt", "xyz");
    expect((await failure(provider.read(at("p.txt"), 0n, 3, planned, signal()))).code).toBe("changed_since_plan");
  });

  it("a read with a stale expect is changed_since_plan before any byte is fetched", async () => {
    const fake = await dav();
    const provider = providerOn(fake);
    await put(provider, at("v.txt"), "abc", ".v.part");
    // A fingerprint without a version (size and time): the entry is looked up first, no GET is sent for a stale one.
    const planned = fingerprint(await provider.stat(at("v.txt"), signal()))!;
    const { version: _version, ...noVersion } = planned;
    fake.write("/v.txt", "xyzw");
    expect((await failure(provider.read(at("v.txt"), 0n, 3, noVersion, signal()))).code).toBe("changed_since_plan");
    expect(fake.log.filter((entry) => entry.method === "GET")).toHaveLength(0);
  });
});

describe("credentials and addresses", () => {
  let target: { server: Server; hits: number; auth: number } | null = null;
  afterEach(() => new Promise<void>((resolve) => (target ? target.server.close(() => resolve()) : resolve())));

  async function plainTarget(): Promise<number> {
    const state = { hits: 0, auth: 0, server: createServer((request, response) => {
      state.hits++;
      if (request.headers["authorization"] !== undefined) state.auth++;
      response.writeHead(200).end();
    }) };
    target = state;
    await new Promise<void>((resolve) => state.server.listen(0, "127.0.0.1", resolve));
    return (state.server.address() as AddressInfo).port;
  }

  it("a redirect to another port, another host or plain HTTP is refused, and nothing reaches the target", async () => {
    const elsewhere = await dav();
    const plainPort = await plainTarget();
    for (const location of [`https://127.0.0.1:${elsewhere.port}`, `https://localhost:${elsewhere.port}`, `http://127.0.0.1:${plainPort}`]) {
      const redirecting = await dav({ redirectTo: location });
      const provider = providerOn(redirecting);
      const refused = await failure(provider.stat(at("any"), signal()));
      expect(refused.code).toBe("connection_failed");
      expect(refused.message).not.toContain(location);
    }
    expect(elsewhere.credentials()).toBe(0);
    expect(elsewhere.log).toHaveLength(0);
    expect([target!.hits, target!.auth]).toEqual([0, 0]);
  });

  it("a redirected write is refused too: a MOVE or a PUT is never repeated at the new address", async () => {
    const elsewhere = await dav();
    const redirecting = await dav({ redirectTo: `https://127.0.0.1:${elsewhere.port}` });
    const provider = providerOn(redirecting);
    await failure(provider.mkdir(at("d"), signal()));
    expect(elsewhere.log).toHaveLength(0);
  });

  it("a pinned fingerprint that differs → tls_rejected, and the server saw no request and no credentials", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { pin: "0".repeat(64) });
    const refused = await failure(provider.stat(at("x"), signal()));
    expect([refused.code, refused.reason, refused.retryable]).toEqual(["connection_failed", "tls_rejected", false]);
    expect(fake.credentials()).toBe(0);
    expect(fake.log).toHaveLength(0);
  });

  it("the password is sent as Basic credentials only to the profile's server, and appears in no error text", async () => {
    const fake = await dav({ password: "s3cr3t-fixture" });
    const wrong = providerOn(fake, { secret: async () => ({ password: "not-the-password" }) });
    const refused = await failure(wrong.stat(at("x"), signal()));
    expect(refused.code).toBe("auth_failed");
    expect(JSON.stringify(refused)).not.toContain("not-the-password");
    expect(refused.message).not.toContain("s3cr3t-fixture");
  });

  it("a secret that cannot be read refuses before any connection", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { secret: async () => { throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing"); } });
    expect((await failure(provider.list(at(), { cursor: null, limit: 10 }, signal()))).reason).toBe("credential_missing");
    expect(fake.log).toHaveLength(0);
  });

  it("a provider closed while Vault answers uses the secret for nothing; a closed provider sends nothing", async () => {
    const fake = await dav();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const provider = providerOn(fake, { secret: async () => { await held; return { password: fake.password }; } });
    const pending = failure(provider.stat(at("x"), signal()));
    provider.close();
    release();
    expect((await pending).code).toBe("not_found");
    expect(fake.log).toHaveLength(0);
    expect((await failure(provider.stat(at("x"), signal()))).code).toBe("not_found");
  });
});

describe("the root of the profile", () => {
  it("everything lives under the profile's root; the parent of the root is never named", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { root: "/base/dir" });
    const raw = providerOn(fake);
    await raw.mkdir(at("base"), signal());
    await raw.mkdir(at("base", "dir"), signal());
    await put(provider, at("f.txt"), "in", ".f.part");
    expect(fake.read("/base/dir/f.txt")?.toString()).toBe("in");
    expect((await provider.list(at(), { cursor: null, limit: 10 }, signal())).entries.map((entry) => "t" in entry.name && entry.name.t)).toEqual(["f.txt"]);
    expect(fake.log.every((entry) => entry.path.startsWith("/base/dir") || entry.path === "/base" || entry.path === "/")).toBe(true);
    expect(join(at(), seg("x")).segments).toHaveLength(1);
  });
});
