// Task 12 (S30): the FTP/FTPS provider against an in-memory server with the knobs a real one may lack or get wrong.
// The same cases run against vsftpd in tests/stands/ftp (COMMANDER_STAND=ftp).
import { readFileSync } from "node:fs";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { buildSyncPlan } from "../../core/sync.ts";
import { join, parsePosix, type NameSegment } from "../../core/path.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { startFakeFtpServer, type FakeFtpOptions, type FakeFtpServer } from "./testing/fake-ftp-server.ts";
import { makeFtpProvider, READ_ONLY, type MakeOptions } from "./testing/ftp-kit.ts";
import type { FtpProvider } from "./ftp-provider.ts";

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const seg = (name: string): NameSegment => ({ t: name });
const NOW = () => new Date("2026-11-29T13:00:00Z");

const servers: FakeFtpServer[] = [];
const providers: FtpProvider[] = [];
afterEach(async () => {
  providers.splice(0).forEach((provider) => provider.close());
  await Promise.all(servers.splice(0).map((server) => server.close()));
  vi.restoreAllMocks();
});

async function setup(server: FakeFtpOptions = {}, client: MakeOptions = {}) {
  const fake = await startFakeFtpServer({ now: NOW, ...server });
  servers.push(fake);
  const provider = makeFtpProvider(fake, { now: NOW, tls: server.tls === "none" ? "none" : server.tls ?? "explicit", ...client });
  providers.push(provider);
  return { fake, provider };
}

async function failure(promise: Promise<unknown>): Promise<CommanderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CommanderError);
    return error as CommanderError;
  }
  throw new Error("expected the call to be refused");
}

async function copy(provider: FtpProvider, target: string, content: Uint8Array, mtimeNs: string | null, tempName = ".copy.part") {
  const path = parsePosix(target);
  const session = await provider.openWrite(path, { tempName: seg(tempName), size: String(content.length), mtimeNs }, signal());
  await session.write(0n, content, signal());
  return session.commit({ replace: false, expectTarget: null }, signal());
}

describe("listing and times", () => {
  it("no MDTM, minute LIST → the time is shown (UTC) with precision \"unknown\": a LIST time has no zone and proves no order", async () => {
    const { fake, provider } = await setup({ features: { mdtm: false }, files: { "/a.txt": { data: "abc", mtimeNs: 1795955696000000000n } } });
    const page = await provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal());
    expect(page.entries.map((entry) => [entry.name, entry.size, entry.mtimeNs, entry.mtimePrecision])).toEqual([
      [{ t: "a.txt" }, "3", "1795955640000000000", "unknown"],
    ]);
    const stat = await provider.stat(parsePosix("/a.txt"), signal());
    expect([stat?.mtimeNs, stat?.mtimePrecision]).toEqual(["1795955640000000000", "unknown"]);
    expect(fake.commands().some((command) => command.startsWith("MDTM"))).toBe(false);
  });

  it("with MDTM the seconds are exact: stat and list agree", async () => {
    const { provider } = await setup({ files: { "/a.txt": { data: "abc", mtimeNs: 1795955696000000000n } } });
    const stat = await provider.stat(parsePosix("/a.txt"), signal());
    const listed = (await provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal())).entries[0];
    expect([stat?.mtimeNs, stat?.mtimePrecision]).toEqual(["1795955696000000000", "s"]);
    expect([listed.mtimeNs, listed.mtimePrecision]).toEqual(["1795955696000000000", "s"]);
  });

  it("MLSD, when the server has it, gives the time and the kind straight", async () => {
    const { fake, provider } = await setup({ features: { mlsd: true }, files: { "/d/x.txt": { data: "12345", mtimeNs: 1795955696000000000n } } });
    const entries = (await provider.list(parsePosix("/d"), { cursor: null, limit: 10 }, signal())).entries;
    expect(entries.map((entry) => [entry.name, entry.kind, entry.size, entry.mtimeNs])).toEqual([[{ t: "x.txt" }, "file", "5", "1795955696000000000"]]);
    expect(fake.commands().some((command) => command.startsWith("MLSD"))).toBe(true);
  });

  it("a time carried by names: non-UTF-8 LIST name shown as bytes, the download keeps the bytes", async () => {
    // "é.txt" in Latin-1 is E9 2E 74 78 74, not UTF-8; the content has bytes FF 00 80 that no text decoding keeps.
    const { fake, provider } = await setup({ files: { "/é.txt": { data: Buffer.from([0xff, 0x00, 0x80]) } } });
    const entries = (await provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal())).entries;
    expect(entries.map((entry) => entry.name)).toEqual([{ b: "6S50eHQ=" }]);
    const path = { segments: [{ b: "6S50eHQ=" }] } as ReturnType<typeof parsePosix>;
    expect(await provider.read(path, 0n, 3, null, signal())).toEqual(Uint8Array.from([0xff, 0x00, 0x80]));
    // and a copy to a raw name arrives under exactly those bytes
    const session = await provider.openWrite({ segments: [{ b: "6SBpLnR4dA==" }] } as ReturnType<typeof parsePosix>, { tempName: seg(".raw.part"), size: "1" }, signal());
    await session.write(0n, bytes("z"), signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    expect(fake.exists("/é i.txt")).toBe(true);
  });

  it("pages resume after the last name: 5 entries in pages of 2, each exactly once", async () => {
    const files = Object.fromEntries(["a", "b", "c", "d", "e"].map((name) => [`/${name}`, { data: name }]));
    const { provider } = await setup({ files });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof provider.list>> = await provider.list(parsePosix("/"), { cursor, limit: 2 }, signal());
      seen.push(...page.entries.map((entry) => ("t" in entry.name ? entry.name.t : "?")));
      cursor = page.cursor;
    } while (cursor !== null);
    expect(seen).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("a name with a line break is refused before it can reach the wire", async () => {
    const { fake, provider } = await setup();
    const refused = await failure(provider.stat({ segments: [seg("a\r\nDELE b")] } as ReturnType<typeof parsePosix>, signal()));
    expect(refused.code).toBe("invalid_name");
    expect(fake.commands().some((command) => command.startsWith("SIZE"))).toBe(false);
  });
});

describe("time of a copy and what sync says", () => {
  const SOURCE_TIME = "1700000000500000000";
  const content = bytes("same bytes");

  async function syncAfterCopy(server: FakeFtpOptions) {
    const { provider } = await setup(server);
    await copy(provider, "/f.txt", content, SOURCE_TIME);
    const local = new FakeProvider("host:left");
    (local as { keepsCopyTime?: boolean }).keepsCopyTime = true;
    local.put(parsePosix("/f.txt"), content, SOURCE_TIME);
    return buildSyncPlan({
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:left", path: parsePosix("/") },
      direction: "left-to-right", by: "size+mtime", includeDeletes: false,
    }, {
      provider: (id) => (id === "host:left" ? local : provider), now: NOW, uuid: () => crypto.randomUUID(),
      protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
    }, signal()).then((plan) => ({ plan, provider }));
  }

  // The sync is built between a local fake and the FTP provider: both sides are named by the same fake endpoint id,
  // so the request names the FTP side through a second id.
  async function sync(server: FakeFtpOptions) {
    const { provider } = await setup(server);
    await copy(provider, "/f.txt", content, SOURCE_TIME);
    const local = new FakeProvider("host:left");
    (local as { keepsCopyTime?: boolean }).keepsCopyTime = true;
    local.put(parsePosix("/f.txt"), content, SOURCE_TIME);
    const plan = await buildSyncPlan({
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
      direction: "left-to-right", by: "size+mtime", includeDeletes: false,
    }, {
      provider: (id) => (id === "host:left" ? local : provider), now: NOW, uuid: () => crypto.randomUUID(),
      protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
    }, signal());
    return { plan, provider };
  }
  void syncAfterCopy;

  it("copy, then the target time confirmed by an MDTM set and a control read → sync gives equal", async () => {
    const { plan, provider } = await sync({});
    expect(provider.keepsCopyTime).toBe(true);
    expect((await provider.stat(parsePosix("/f.txt"), signal()))?.mtimeNs).toBe("1700000000000000000");
    expect(plan.copies).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("copy, then the time confirmed by MFMT where the server has it → equal", async () => {
    const { plan, provider } = await sync({ features: { mfmt: true } });
    expect(provider.keepsCopyTime).toBe(true);
    expect(plan.copies).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("no way confirmed the target time: the MDTM set is refused → unknown, never newer, never an overwrite", async () => {
    const { plan, provider } = await sync({ mdtmSet: "refuse" });
    expect(provider.keepsCopyTime).toBe(false);
    expect(plan.copies).toEqual([]);
    expect(plan.conflicts.map((conflict) => conflict.reason)).toEqual(["unknown"]);
  });

  it("no way confirmed the target time: the set is answered 213 but reads back differently → unknown", async () => {
    const { plan, provider } = await sync({ mdtmSet: "ignore" });
    expect(provider.keepsCopyTime).toBe(false);
    expect(plan.copies).toEqual([]);
    expect(plan.conflicts.map((conflict) => conflict.reason)).toEqual(["unknown"]);
  });

  it("a server without MDTM and without MFMT cannot keep the time: unknown", async () => {
    const { plan, provider } = await setup({ features: { mdtm: false } }).then(async ({ provider }) => {
      await copy(provider, "/f.txt", content, SOURCE_TIME);
      expect(provider.keepsCopyTime).toBe(false);
      const local = new FakeProvider("host:left");
      (local as { keepsCopyTime?: boolean }).keepsCopyTime = true;
      local.put(parsePosix("/f.txt"), content, SOURCE_TIME);
      const plan = await buildSyncPlan({
        left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
        direction: "left-to-right", by: "size+mtime", includeDeletes: false,
      }, {
        provider: (id) => (id === "host:left" ? local : provider), now: NOW, uuid: () => crypto.randomUUID(),
        protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
      }, signal());
      return { plan, provider };
    });
    expect(provider.keepsCopyTime).toBe(false);
    expect(plan.copies).toEqual([]);
    expect(plan.conflicts.map((conflict) => conflict.reason)).toEqual(["unknown"]);
  });
});

describe("what is refused before a connection", () => {
  it("a plaintext profile without the owner's consent is refused before connect: 0 connections", async () => {
    const { fake, provider } = await setup({ tls: "none" }, { tls: "none", plaintextConsent: false });
    const refused = await failure(provider.stat(parsePosix("/"), signal()));
    expect(refused.code).toBe("consent_required");
    expect(fake.connections()).toBe(0);
  });

  it("a plaintext profile with the consent works, and shows its warning only as a profile matter", async () => {
    const { fake, provider } = await setup({ tls: "none", files: { "/a.txt": { data: "abc" } } }, { tls: "none", plaintextConsent: true });
    expect((await provider.stat(parsePosix("/a.txt"), signal()))?.size).toBe("3");
    expect(fake.logins()).toBeGreaterThan(0);
  });

  it("a write without checkWindowConsent → unsupported/capability_write, nothing is connected", async () => {
    const { fake, provider } = await setup({}, { access: READ_ONLY });
    expect([...provider.capabilities].sort()).toEqual(["list", "mkdir", "read", "seek", "stat"]);
    const refused = await failure(provider.openWrite(parsePosix("/x.txt"), { tempName: seg(".x.part"), size: "1" }, signal()));
    expect([refused.code, refused.reason]).toEqual(["unsupported", "capability_write"]);
    expect((await failure(provider.rename(parsePosix("/a"), parsePosix("/b"), { replace: false }, signal()))).reason).toBe("capability_rename");
    expect((await failure(provider.remove(parsePosix("/a"), { kind: "file" }, signal()))).reason).toBe("capability_remove");
    expect(fake.connections()).toBe(0);
  });

  it("with the consent the provider declares write, remove and rename and never atomicReplace", async () => {
    const { provider } = await setup();
    expect([...provider.capabilities].sort()).toEqual(["list", "mkdir", "read", "remove", "rename", "seek", "stat", "write"]);
  });
});

describe("TLS", () => {
  it("a pinned fingerprint that differs → tls_rejected before USER/PASS: the server saw no credentials", async () => {
    const { fake, provider } = await setup({}, { pin: "11".repeat(32) });
    const refused = await failure(provider.stat(parsePosix("/"), signal()));
    expect([refused.code, refused.reason, refused.retryable]).toEqual(["connection_failed", "tls_rejected", false]);
    expect(fake.credentials()).toBe(0);
    expect(fake.logins()).toBe(0);
    expect(fake.commands().filter((command) => /^(USER|PASS)/.test(command))).toEqual([]);
  });

  it("a certificate that is not the pinned one even with a matching chain is rejected the same way (the other leaf)", async () => {
    const { fake, provider } = await setup();
    const wrong = makeFtpProvider({ ...fake, pin: fake.otherPin }, { now: NOW });
    providers.push(wrong);
    expect((await failure(wrong.stat(parsePosix("/"), signal()))).reason).toBe("tls_rejected");
    expect(fake.credentials()).toBe(0);
    void provider;
  });

  it("the FTPS data channel without PROT P is refused before login", async () => {
    const { fake, provider } = await setup({ protP: "refuse" });
    const refused = await failure(provider.stat(parsePosix("/"), signal()));
    expect(refused.code).toBe("connection_failed");
    expect(refused.message).toBe("The server does not protect the data channel");
    expect(fake.logins()).toBe(0);
    expect(fake.commands().filter((command) => /^(USER|PASS)/.test(command))).toEqual([]);
  });

  it("the data channel presents another leaf (correct control certificate, full handshake) → tls_rejected, 0 file bytes accepted", async () => {
    const { fake, provider } = await setup({ dataCertificate: "other", files: { "/a.txt": { data: "abc" } } });
    // the control channel is fine: stat needs no data channel
    expect((await provider.stat(parsePosix("/a.txt"), signal()))?.size).toBe("3");
    const listing = await failure(provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal()));
    expect([listing.code, listing.reason, listing.retryable]).toEqual(["connection_failed", "tls_rejected", false]);
    const writing = await failure(copy(provider, "/b.txt", bytes("secret content"), null));
    expect([writing.code, writing.reason]).toEqual(["connection_failed", "tls_rejected"]);
    expect(fake.contentBytes()).toBe(0);
    expect(fake.exists("/b.txt")).toBe(false);
  });

  it("the data channel resumes the control session of this connection: no full handshake on it", async () => {
    const { fake, provider } = await setup({ files: { "/a.txt": { data: "abc" } } });
    await provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal());
    await provider.read(parsePosix("/a.txt"), 0n, 3, null, signal());
    expect(fake.dataConnections()).toBe(2);
    expect(fake.resumed()).toBe(2);
    expect(fake.fullHandshakes()).toBe(0);
  });

  it("a second profile with another pin on the same server gets no resumed session and no data channel", async () => {
    const { fake, provider } = await setup({ files: { "/a.txt": { data: "abc" } } });
    await provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal());
    const before = fake.dataConnections();
    const other = makeFtpProvider({ ...fake, pin: fake.otherPin }, { now: NOW });
    providers.push(other);
    expect((await failure(other.list(parsePosix("/"), { cursor: null, limit: 10 }, signal()))).reason).toBe("tls_rejected");
    expect(fake.dataConnections()).toBe(before);
  });

  it("implicit TLS works with the same pin", async () => {
    const { provider } = await setup({ tls: "implicit", files: { "/a.txt": { data: "abc" } } }, { tls: "implicit" });
    expect((await provider.stat(parsePosix("/a.txt"), signal()))?.size).toBe("3");
    expect((await provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal())).entries).toHaveLength(1);
  });
});

describe("passive mode", () => {
  it("a PASV reply with a foreign address → refused, 0 connections to the foreign address", async () => {
    const foreign: string[] = [];
    const original = net.Socket.prototype.connect;
    vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (this: net.Socket, ...args: unknown[]) {
      const first = args[0] as { host?: string; port?: number } | number | string;
      const host = typeof first === "object" && first !== null ? first.host : args[1];
      if (typeof host === "string" && host !== "127.0.0.1" && host !== "localhost" && host !== "::1") foreign.push(host);
      return (original as (...rest: unknown[]) => net.Socket).apply(this, args);
    } as never);
    const { fake, provider } = await setup({ pasvAddress: "203.0.113.9", files: { "/a.txt": { data: "abc" } } });
    const refused = await failure(provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal()));
    expect([refused.code, refused.retryable]).toEqual(["connection_failed", false]);
    expect(foreign).toEqual([]);
    expect(fake.commands()).toContain("EPSV");
    expect(fake.commands()).toContain("PASV");
    expect(fake.dataConnections()).toBe(0);
  });

  it("the provider's sources never force a passive mode, replace prepareTransfer or allow a separate transfer host", () => {
    for (const file of ["ftp-provider.ts", "ftp-session.ts", "ftp-wire.ts"]) {
      const code = readFileSync(new URL(`./${file}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(code).not.toMatch(/enterPassiveMode|prepareTransfer|allowSeparateTransferHost|tlsSessionStore|getSession/);
    }
  });
});

describe("writes", () => {
  it("a copy lands under its name with its bytes, the temp is gone, and the fingerprint is the published file's", async () => {
    const { fake, provider } = await setup();
    const fingerprint = await copy(provider, "/a.txt", bytes("hello"), "1700000000000000000");
    expect(fake.read("/a.txt")?.toString()).toBe("hello");
    expect(fake.list()).toEqual(["/a.txt"]);
    expect(fingerprint).toEqual({ size: "5", mtimeNs: "1700000000000000000" });
  });

  it("STOR interrupted → outcome_unknown, the partial temp is NOT removed (no proof it is ours), abort says so, the retry gives one file", async () => {
    const { fake, provider } = await setup({ dropUploadAfter: 3 });
    const first = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".try1.part"), size: "10" }, signal());
    const interrupted = await failure(first.write(0n, bytes("0123456789"), signal()));
    expect(interrupted.code).toBe("outcome_unknown");
    expect(fake.exists("/a.txt")).toBe(false);
    expect((await failure(first.abort())).code).toBe("outcome_unknown");
    expect(fake.list()).toEqual(["/.try1.part"]);
    // the retry, as the queue makes it: a new temp name, the whole content
    await copy(provider, "/a.txt", bytes("0123456789"), null, ".try2.part");
    expect(fake.list()).toEqual(["/.try1.part", "/a.txt"]);
    expect(fake.read("/a.txt")?.toString()).toBe("0123456789");
  });

  it("a replacement is refused as unsupported/capability_atomicReplace, the target untouched", async () => {
    const { fake, provider } = await setup({ files: { "/a.txt": { data: "old" } } });
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".r.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    const refused = await failure(session.commit({ replace: true, expectTarget: null }, signal()));
    expect([refused.code, refused.reason]).toEqual(["unsupported", "capability_atomicReplace"]);
    expect(fake.read("/a.txt")?.toString()).toBe("old");
    await session.abort();
    expect(fake.list()).toEqual(["/a.txt"]);
  });

  it("a target that appeared before the publish is not replaced: already_exists, its content stays", async () => {
    const { fake, provider } = await setup();
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".w.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    fake.put("/a.txt", "theirs");
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("already_exists");
    expect(fake.read("/a.txt")?.toString()).toBe("theirs");
    await session.abort();
  });

  it("read with a stale expect is changed_since_plan; the current version reads", async () => {
    const { provider } = await setup({ files: { "/a.txt": { data: "abc", mtimeNs: 1700000000000000000n } } });
    const path = parsePosix("/a.txt");
    expect((await failure(provider.read(path, 0n, 3, { size: "3", mtimeNs: "1700000001000000000" }, signal()))).code).toBe("changed_since_plan");
    expect(await provider.read(path, 0n, 3, { size: "3", mtimeNs: "1700000000000000000" }, signal())).toEqual(bytes("abc"));
  });

  it("a read from the middle: REST gives the bytes from the offset, and the connection is usable afterwards", async () => {
    const { provider } = await setup({ files: { "/a.txt": { data: "0123456789" } } });
    const path = parsePosix("/a.txt");
    expect(await provider.read(path, 4n, 3, null, signal())).toEqual(bytes("456"));
    expect(await provider.read(path, 7n, 10, null, signal())).toEqual(bytes("789"));
    expect(await provider.read(path, 10n, 4, null, signal())).toEqual(new Uint8Array(0));
  });

  it("remove of a non-empty directory is refused and removes nothing", async () => {
    const { fake, provider } = await setup({ files: { "/d/x.txt": { data: "x" } } });
    expect(await failure(provider.remove(parsePosix("/d"), { kind: "dir" }, signal()))).toMatchObject({ code: "is_a_directory", reason: "not_empty" });
    expect(fake.exists("/d/x.txt")).toBe(true);
  });

  it.each([
    ["550 Permission denied.", "permission_denied"],
    ["550 Operation not permitted.", "permission_denied"],
    ["550 /d: Operation not permitted", "permission_denied"], // proftpd
    ["550 /d: Permission denied", "permission_denied"], // proftpd
    ["550 Can't remove directory: Permission denied", "permission_denied"], // pure-ftpd
    ["550 Access denied.", "permission_denied"],
    ["550 RMD not allowed.", "permission_denied"],
    ["553 Requested action not taken.", "permission_denied"],
    ["530 Not logged in.", "auth_failed"],
  ])("RMD refused with %s on a non-empty directory stays that refusal, not not_empty (task 3c)", async (reply, code) => {
    const { fake, provider } = await setup({ files: { "/d/x.txt": { data: "x" } } });
    fake.refuse("RMD", reply);
    const error = await failure(provider.remove(parsePosix("/d"), { kind: "dir" }, signal()));
    expect({ code: error.code, reason: error.reason }).toEqual({ code, reason: undefined });
    expect(fake.exists("/d/x.txt")).toBe(true);
  });

  it.each([
    "550 /d: Directory not empty", // proftpd
    "550 Can't remove directory: Directory not empty", // pure-ftpd
    "550 Remove directory operation failed.", // vsftpd: no reason in the text, the directory read again holds a file
  ])("RMD refused with %s on a non-empty directory is not_empty (task 3c)", async (reply) => {
    const { fake, provider } = await setup({ files: { "/d/x.txt": { data: "x" } } });
    fake.refuse("RMD", reply);
    expect(await failure(provider.remove(parsePosix("/d"), { kind: "dir" }, signal()))).toMatchObject({ code: "is_a_directory", reason: "not_empty" });
    expect(fake.exists("/d/x.txt")).toBe(true);
  });

  it.each([
    ["/access", "550 /access: Directory not empty", "is_a_directory", "not_empty"],
    ["/access", "550 access: Directory not empty", "is_a_directory", "not_empty"],
    ["/permitted", "550 \"/permitted\": Directory not empty", "is_a_directory", "not_empty"],
    ["/denied/x", "550 /denied/x: Permission denied", "permission_denied", undefined],
    ["/access", "550 /access: Operation not permitted", "permission_denied", undefined],
  ])("the path we sent is not read as a reason: RMD %s answered %s (task 3c)", async (dir, reply, code, reason) => {
    const { fake, provider } = await setup({ files: { [`${dir}/x.txt`]: { data: "x" } } });
    await provider.remove(parsePosix(`${dir}/x.txt`), { kind: "file" }, signal());
    fake.refuse("RMD", reply);
    const error = await failure(provider.remove(parsePosix(dir), { kind: "dir" }, signal()));
    expect({ code: error.code, reason: error.reason }).toEqual({ code, reason });
  });

  it.each([
    // vsftpd gives no reason; the name "access" must not turn a non-empty directory into permission_denied.
    ["/access", "550 /access: Remove directory operation failed.", true, "is_a_directory", "not_empty"],
    // A name that says "not empty" must not turn a forbidding answer into not_empty.
    ["/not empty", "550 /not empty: Permission denied", false, "permission_denied", undefined],
    ["/not empty", "550 \"not empty\": Permission denied", true, "permission_denied", undefined],
    // Only the echo of the path at the head of the text is cut; the server's reason after it stays whole.
    ["/empty", "550 /empty: Directory not empty", false, "is_a_directory", "not_empty"],
    ["/not/empty", "550 /not/empty: Permission denied", true, "permission_denied", undefined],
    ["/a b", "550 \"/a b\": Directory not empty", false, "is_a_directory", "not_empty"],
    ["/mit", "550 /mit: Operation not permitted", true, "permission_denied", undefined],
    // Both kinds of words: "not empty" is checked first (the directory may be empty again by the next look).
    ["/d", "550 Directory not empty, access refused", false, "is_a_directory", "not_empty"],
  ])("only the server's own words decide: RMD %s answered %s (task 3c)", async (dir, reply, full, code, reason) => {
    const { fake, provider } = await setup({ files: { [`${dir}/x.txt`]: { data: "x" } } });
    if (!full) await provider.remove(parsePosix(`${dir}/x.txt`), { kind: "file" }, signal());
    fake.refuse("RMD", reply);
    const error = await failure(provider.remove(parsePosix(dir), { kind: "dir" }, signal()));
    expect({ code: error.code, reason: error.reason }).toEqual({ code, reason });
  });

  it("a 550 that says the directory is not empty is not_empty even when it is empty again by the next look (task 3c)", async () => {
    const { fake, provider } = await setup({ files: { "/d/x.txt": { data: "x" } } });
    fake.refuse("RMD", "550 /d: Directory not empty");
    await provider.remove(parsePosix("/d/x.txt"), { kind: "file" }, signal());
    expect(await failure(provider.remove(parsePosix("/d"), { kind: "dir" }, signal()))).toMatchObject({ code: "is_a_directory", reason: "not_empty" });
  });

  it("a plain 550 on an empty directory stays a refusal, not not_empty (task 3c)", async () => {
    const { fake, provider } = await setup({ files: { "/d/x.txt": { data: "x" } } });
    fake.refuse("RMD", "550 Remove directory operation failed.");
    await provider.remove(parsePosix("/d/x.txt"), { kind: "file" }, signal());
    const error = await failure(provider.remove(parsePosix("/d"), { kind: "dir" }, signal()));
    expect({ code: error.code, reason: error.reason }).toEqual({ code: "permission_denied", reason: undefined });
  });

  it("rename onto an existing name is refused and both stay", async () => {
    const { fake, provider } = await setup({ files: { "/a": { data: "A" }, "/b": { data: "B" } } });
    const refused = await failure(provider.rename(parsePosix("/a"), parsePosix("/b"), { replace: false, expectTarget: "absent" }, signal()));
    expect(refused.code).toBe("changed_since_plan");
    expect([fake.read("/a")?.toString(), fake.read("/b")?.toString()]).toEqual(["A", "B"]);
  });

  it("mkdir twice: already_exists the second time", async () => {
    const { provider } = await setup();
    await provider.mkdir(parsePosix("/d"), signal());
    expect((await failure(provider.mkdir(parsePosix("/d"), signal()))).code).toBe("already_exists");
    expect(join(parsePosix("/d"), seg("x")).segments).toHaveLength(2);
  });
});

describe("cancel and the secret", () => {
  it("a cancelled call sends nothing and counts no request", async () => {
    const { fake, provider } = await setup();
    await provider.stat(parsePosix("/"), signal());
    const stop = new AbortController();
    stop.abort();
    const before = [provider.requests(), fake.commands().length];
    expect((await failure(provider.stat(parsePosix("/a"), stop.signal))).code).toBe("cancelled");
    expect([provider.requests(), fake.commands().length]).toEqual(before);
  });

  it("the password never appears in an error, in the recorded commands or in a thrown message", async () => {
    const { fake, provider } = await setup({}, { password: "wrong-s3cr3t-fixture" });
    const refused = await failure(provider.stat(parsePosix("/"), signal()));
    expect(refused.code).toBe("auth_failed");
    expect(JSON.stringify(refused.toShape())).not.toContain("s3cr3t-fixture");
    expect(fake.commands().join("\n")).not.toContain("s3cr3t-fixture");
  });

  it("a provider closed while the secret is awaited opens no connection", async () => {
    const fake = await startFakeFtpServer({ now: NOW });
    servers.push(fake);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const provider = makeFtpProvider(fake, { now: NOW });
    // the same provider with a secret that waits
    const slow = (await import("./ftp-provider.ts")).createFtpProvider({
      endpoint: (await import("./testing/ftp-kit.ts")).FTP_ENDPOINT,
      config: { host: "127.0.0.1", port: fake.port, root: "/", username: "u", tls: "explicit", tlsPin: { sha256: fake.pin, certPem: fake.certPem }, plaintextConsent: false },
      secret: async () => { await held; return { password: "fixture-password" }; },
      access: () => ({ state: "window", write: true, window: true, atomicReplace: false }),
    });
    providers.push(provider, slow);
    const pending = slow.stat(parsePosix("/"), signal());
    slow.close();
    release();
    expect((await failure(pending)).code).toBe("not_found");
    expect(fake.connections()).toBe(0);
  });
});
