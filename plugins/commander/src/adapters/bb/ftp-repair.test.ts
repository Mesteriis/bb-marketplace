// S30 review repairs: nothing is overwritten on a refusal, abort removes only its own temp, LIST times prove no order,
// a cut transfer is unknown, the read window is checked at the end, keepsCopyTime is a kept fact.
import { afterEach, describe, expect, it } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { parsePosix, type NameSegment } from "../../core/path.ts";
import { buildSyncPlan } from "../../core/sync.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { markStore, type MarkStorage } from "./ftp-endpoint.ts";
import { startFakeFtpServer, type FakeFtpOptions, type FakeFtpServer } from "./testing/fake-ftp-server.ts";
import { makeFtpProvider, WINDOW, type MakeOptions } from "./testing/ftp-kit.ts";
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
});
async function setup(server: FakeFtpOptions = {}, client: MakeOptions = {}) {
  const fake = await startFakeFtpServer({ now: NOW, ...server });
  servers.push(fake);
  const provider = makeFtpProvider(fake, { now: NOW, ...client });
  providers.push(provider);
  return { fake, provider };
}
async function failure(promise: Promise<unknown>): Promise<CommanderError> {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(CommanderError); return error as CommanderError; }
  throw new Error("expected a refusal");
}
async function copy(provider: FtpProvider, target: string, content: string, mtimeNs: string | null, tempName: string) {
  const session = await provider.openWrite(parsePosix(target), { tempName: seg(tempName), size: String(content.length), mtimeNs }, signal());
  await session.write(0n, bytes(content), signal());
  return session.commit({ replace: false, expectTarget: null }, signal());
}

describe("1. an entry is absent only when that is confirmed", () => {
  it("SIZE, CWD and the parent's LIST all refused with 550 permission: the publish is refused, the existing file's bytes are intact, no RNTO", async () => {
    const { fake, provider } = await setup({ files: { "/a.txt": { data: "theirs" } } });
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    fake.refuse("SIZE", "550 Permission denied.");
    fake.refuse("CWD", "550 Permission denied.");
    fake.refuse("LIST", "550 Permission denied.");
    const refused = await failure(session.commit({ replace: false, expectTarget: null }, signal()));
    expect(refused.code).not.toBe("outcome_unknown");
    expect(fake.read("/a.txt")?.toString()).toBe("theirs");
    expect(fake.commands().some((command) => command.startsWith("RNTO"))).toBe(false);
  });

  it("SIZE 550 and CWD 421: not now, connection_failed (retryable), the file intact, no RNTO", async () => {
    const { fake, provider } = await setup({ files: { "/a.txt": { data: "theirs" } } });
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    fake.refuse("SIZE", "550 Permission denied.");
    fake.refuse("CWD", "421 Service not available.");
    const refused = await failure(session.commit({ replace: false, expectTarget: null }, signal()));
    expect([refused.code, refused.retryable]).toEqual(["connection_failed", true]);
    expect(fake.read("/a.txt")?.toString()).toBe("theirs");
    expect(fake.commands().some((command) => command.startsWith("RNTO"))).toBe(false);
  });

  it("an entry that is truly absent (SIZE no, CWD no, the parent's listing without it) is null", async () => {
    const { provider } = await setup({ files: { "/b.txt": { data: "x" } } });
    expect(await provider.stat(parsePosix("/a.txt"), signal())).toBeNull();
  });
});

describe("2. abort removes only its own temp and confirms it", () => {
  it("a temp that was replaced by a file of another size is left, and abort says outcome_unknown", async () => {
    const { fake, provider } = await setup();
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    fake.put("/.t.part", "somebody else's much longer content");
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(fake.read("/.t.part")?.toString()).toBe("somebody else's much longer content");
  });

  it("a DELE the server refuses: the temp is seen to stay, abort says outcome_unknown (and can be repeated later)", async () => {
    const { fake, provider } = await setup();
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    fake.refuse("DELE", "550 Permission denied.");
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(fake.exists("/.t.part")).toBe(true);
    fake.refuse("DELE", null);
    await session.abort();
    expect(fake.exists("/.t.part")).toBe(false);
  });

  it("an abort when the temp is already gone succeeds", async () => {
    const { fake, provider } = await setup();
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "0" }, signal());
    await session.abort();
    expect(fake.list()).toEqual([]);
    await session.abort();
  });
});

describe("3. a time that only LIST gives proves no order", () => {
  it("no MDTM, the source is 2 hours newer: sync says unknown, nothing is copied over the file", async () => {
    const { provider } = await setup({ features: { mdtm: false }, files: { "/f.txt": { data: "old1", mtimeNs: 1795955696000000000n } } });
    const local = new FakeProvider("host:left");
    local.put(parsePosix("/f.txt"), bytes("newer text"), "1795962896000000000");
    const plan = await buildSyncPlan({
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
      direction: "left-to-right", by: "size+mtime", includeDeletes: false,
    }, {
      provider: (id) => (id === "host:left" ? local : provider), now: NOW, uuid: () => crypto.randomUUID(),
      protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
    }, signal());
    expect(plan.copies).toEqual([]);
    expect(plan.conflicts.map((conflict) => conflict.reason)).toEqual(["unknown"]);
  });
});

describe("4. a transfer cut part-way is unknown", () => {
  it("426 after bytes were accepted: outcome_unknown, not a permission error", async () => {
    const { provider } = await setup({ uploadFails426After: 3 });
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "10" }, signal());
    expect((await failure(session.write(0n, bytes("0123456789"), signal()))).code).toBe("outcome_unknown");
  });
});

describe("5. the read window is checked at the end", () => {
  it("a file changed (same size, other time) while a middle window was read: changed_since_plan, on the fresh connection", async () => {
    const { fake, provider } = await setup({ files: { "/a.txt": { data: "0123456789", mtimeNs: 1700000000000000000n } } });
    fake.onRetr = () => { fake.onRetr = null; fake.put("/a.txt", "0123456789", 1700003600000000000n); };
    const refused = await failure(provider.read(parsePosix("/a.txt"), 2n, 3, { size: "10", mtimeNs: "1700000000000000000" }, signal()));
    expect(refused.code).toBe("changed_since_plan");
  });

  it("the same read without a change returns the window", async () => {
    const { provider } = await setup({ files: { "/a.txt": { data: "0123456789", mtimeNs: 1700000000000000000n } } });
    expect(await provider.read(parsePosix("/a.txt"), 2n, 3, { size: "10", mtimeNs: "1700000000000000000" }, signal())).toEqual(bytes("234"));
  });
});

describe("6. keepsCopyTime is a fact of the server, kept", () => {
  const T = "1700000000500000000";
  it("a refused publish does not make it true", async () => {
    const { fake, provider } = await setup();
    fake.refuse("RNTO", "550 Permission denied.");
    await failure(copy(provider, "/a.txt", "abc", T, ".r.part"));
    expect(provider.keepsCopyTime).toBe(false);
  });

  it("one confirmed copy makes it true, and a later copy whose time could not be set does not take it back", async () => {
    const { fake, provider } = await setup();
    await copy(provider, "/a.txt", "abc", T, ".one.part");
    expect(provider.keepsCopyTime).toBe(true);
    fake.setMdtmSet("refuse");
    await copy(provider, "/b.txt", "abc", T, ".two.part");
    expect(provider.keepsCopyTime).toBe(true);
    // that copy keeps the server's write time (the fake's clock, 2026-11-29T13:00:00Z), not the source's
    expect((await provider.stat(parsePosix("/b.txt"), signal()))?.mtimeNs).toBe("1795957200000000000");
  });

  it("a profile whose check showed MFMT says true before any write; one without says false", async () => {
    const yes = await setup({}, { access: { ...WINDOW, keepsTime: true } });
    expect(yes.provider.keepsCopyTime).toBe(true);
    const no = await setup();
    expect(no.provider.keepsCopyTime).toBe(false);
  });
});

describe("round 2", () => {
  it("1. a temp of the same size but another time is somebody else's: abort leaves it and says outcome_unknown", async () => {
    const { fake, provider } = await setup();
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    // the same 3 bytes' size, written an hour ago by somebody else
    fake.put("/.t.part", "xyz", 1795953600000000000n);
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(fake.read("/.t.part")?.toString()).toBe("xyz");
  });

  it("1c. after a cut write, nothing proves the temp is ours: it stays, even the partial one", async () => {
    const { fake, provider } = await setup({ dropUploadAfter: 3 });
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "10" }, signal());
    expect((await failure(session.write(0n, bytes("0123456789"), signal()))).code).toBe("outcome_unknown");
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(fake.exists("/.t.part")).toBe(true);
  });

  it("2. after a cut write another writer's .part of the same size and NEWER time is not removed either", async () => {
    const { fake, provider } = await setup({ dropUploadAfter: 3 });
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "10" }, signal());
    await failure(session.write(0n, bytes("0123456789"), signal()));
    fake.put("/.t.part", "abcdefghij", 1795960000000000000n);
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(fake.read("/.t.part")?.toString()).toBe("abcdefghij");
  });

  it("1b. the temp as this write left it (same size, same time) is removed", async () => {
    const { fake, provider } = await setup();
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    await session.abort();
    expect(fake.exists("/.t.part")).toBe(false);
  });

  it("3. the rename went through but the check after it answered 450: outcome_unknown, the file is published, nothing is published twice", async () => {
    const { fake, provider } = await setup();
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    fake.refuseAfterRename("SIZE", "450 File unavailable.");
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
    expect(fake.read("/a.txt")?.toString()).toBe("abc");
    expect(fake.commands().filter((command) => command.startsWith("RNTO"))).toHaveLength(1);
  });

  it("4. A's time was set, B's was refused: a sync with a local copy of both plans no copy of B in either direction, and B is unknown", async () => {
    const T = "1700000000500000000";
    const { fake, provider } = await setup();
    await copy(provider, "/a.txt", "same", T, ".a.part");
    fake.setMdtmSet("refuse");
    await copy(provider, "/b.txt", "same", T, ".b.part");
    expect(provider.keepsCopyTime).toBe(true);
    const local = new FakeProvider("host:left");
    (local as { keepsCopyTime?: boolean }).keepsCopyTime = true;
    local.put(parsePosix("/a.txt"), bytes("same"), T);
    local.put(parsePosix("/b.txt"), bytes("same"), T);
    for (const direction of ["left-to-right", "right-to-left", "both"] as const) {
      const plan = await buildSyncPlan({
        left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
        direction, by: "size+mtime", includeDeletes: false,
      }, {
        provider: (id) => (id === "host:left" ? local : provider), now: NOW, uuid: () => crypto.randomUUID(),
        protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
      }, signal());
      expect(plan.copies, direction).toEqual([]);
      expect(plan.conflicts.map((conflict) => [conflict.left.name, conflict.reason]), direction).toEqual([[{ t: "b.txt" }, direction === "both" ? "differs" : "unknown"]]);
    }
  });

  it("5. no MDTM: a read with expect is refused with a text that says why", async () => {
    const { provider } = await setup({ features: { mdtm: false }, files: { "/a.txt": { data: "abc", mtimeNs: 1795955696000000000n } } });
    const listed = (await provider.list(parsePosix("/"), { cursor: null, limit: 5 }, signal())).entries[0];
    const refused = await failure(provider.read(parsePosix("/a.txt"), 0n, 3, { size: "3", mtimeNs: listed.mtimeNs }, signal()));
    expect([refused.code, refused.message]).toEqual(["changed_since_plan", "The server gives no exact time for this file (no MDTM), so it cannot be proven unchanged"]);
  });
});

/** The plugin's key-value storage as rows by key (what bb.storage.kv is), shared by every provider of the run. */
function rows(): MarkStorage & { size(): number } {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => map.get(key), set: async (key, value) => { map.set(key, value); },
    list: async (prefix = "") => [...map.keys()].filter((key) => key.startsWith(prefix)), size: () => map.size,
  };
}
const TARGET = "a".repeat(64);

describe("round 3 and 4", () => {
  it("3.1 OLD written to FTP without a confirmed time, NEW newer locally: after the provider is recreated (a restart) sync still says unknown and copies nothing", async () => {
    const storage = rows();
    const { fake, provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    await copy(provider, "/f.txt", "old content", "1700000000000000000", ".o.part");
    provider.close();
    const restarted = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(restarted);
    const local = new FakeProvider("host:left");
    local.put(parsePosix("/f.txt"), bytes("newer"), "1700003600000000000");
    const plan = await buildSyncPlan({
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
      direction: "right-to-left", by: "size+mtime", includeDeletes: false,
    }, {
      provider: (id) => (id === "host:left" ? local : restarted), now: NOW, uuid: () => crypto.randomUUID(),
      protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
    }, signal());
    expect(plan.copies).toEqual([]);
    expect(plan.conflicts.map((conflict) => conflict.reason)).toEqual(["unknown"]);
  });

  it("3.1b without the stored marks the restart would let the server's write time pass (the reason for storing them)", async () => {
    const { fake, provider } = await setup({ mdtmSet: "refuse" });
    await copy(provider, "/f.txt", "old content", "1700000000000000000", ".o.part");
    provider.close();
    const restarted = makeFtpProvider(fake, { now: NOW });
    providers.push(restarted);
    expect((await restarted.stat(parsePosix("/f.txt"), signal()))?.mtimePrecision).toBe("s");
  });

  it("4.1 there is no limit: with 10 001 other files marked, a new mark is kept and the old ones stay; after a recreation both are unknown", async () => {
    const storage = rows();
    const { fake, provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    await copy(provider, "/first.txt", "old content", "1700000000000000000", ".f.part");
    const store = markStore(storage, TARGET);
    for (let n = 0; n < 10_001; n++) await store.add("filler-" + n, "f", "1:1");
    await copy(provider, "/last.txt", "old content", "1700000000000000000", ".l.part");
    expect(storage.size()).toBe(10_003);
    provider.close();
    const restarted = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(restarted);
    expect((await restarted.stat(parsePosix("/first.txt"), signal()))?.mtimePrecision).toBe("unknown");
    const listed = (await restarted.list(parsePosix("/"), { cursor: null, limit: 10 }, signal())).entries;
    expect(listed.map((entry) => [entry.name, entry.mtimePrecision])).toEqual([[{ t: "first.txt" }, "unknown"], [{ t: "last.txt" }, "unknown"]]);
  }, 30_000);

  it("4.2 two providers of one target write different paths: after a recreation both marks are there and both files are unknown", async () => {
    const storage = rows();
    const { fake, provider: one } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    const two = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(two);
    await Promise.all([
      copy(one, "/a.txt", "aaaa", "1700000000000000000", ".a.part"),
      copy(two, "/b.txt", "bbbb", "1700000000000000000", ".b.part"),
    ]);
    one.close();
    two.close();
    const fresh = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(fresh);
    expect((await fresh.stat(parsePosix("/a.txt"), signal()))?.mtimePrecision).toBe("unknown");
    expect((await fresh.stat(parsePosix("/b.txt"), signal()))?.mtimePrecision).toBe("unknown");
    expect(storage.size()).toBe(2);
  });

  it("4.3 a renamed file takes its mark to the new path before the rename; nothing is ever deleted", async () => {
    const storage = rows();
    const { provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    await copy(provider, "/a.txt", "aaaa", "1700000000000000000", ".a.part");
    await provider.rename(parsePosix("/a.txt"), parsePosix("/b.txt"), { replace: false, expectTarget: "absent" }, signal());
    expect(storage.size()).toBe(2);
    expect((await provider.stat(parsePosix("/b.txt"), signal()))?.mtimePrecision).toBe("unknown");
    await provider.remove(parsePosix("/b.txt"), { kind: "file" }, signal());
    expect(storage.size()).toBe(2);
  });

  it("5.1 the store refuses the mark: RNTO is not sent, the temp stays, the target does not appear", async () => {
    const storage = rows();
    const failing: MarkStorage = { ...storage, set: async () => { throw new Error("kv down"); } };
    const { fake, provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(failing, TARGET) });
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "3", mtimeNs: "1700000000000000000" }, signal());
    await session.write(0n, bytes("abc"), signal());
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("connection_failed");
    expect(fake.commands().some((command) => command.startsWith("RNTO"))).toBe(false);
    expect(fake.exists("/.t.part")).toBe(true);
    expect(fake.exists("/a.txt")).toBe(false);
  });

  it("5.2 the store refuses the mark of a rename: RNTO is not sent, the file does not move", async () => {
    const good = rows();
    const { fake, provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(good, TARGET) });
    await copy(provider, "/a.txt", "aaaa", "1700000000000000000", ".a.part");
    const broken = makeFtpProvider(fake, { now: NOW, unproven: markStore({ ...good, set: async () => { throw new Error("kv down"); } }, TARGET) });
    providers.push(broken);
    const before = fake.commands().filter((command) => command.startsWith("RNTO")).length;
    expect((await failure(broken.rename(parsePosix("/a.txt"), parsePosix("/b.txt"), { replace: false, expectTarget: "absent" }, signal()))).code).toBe("connection_failed");
    expect(fake.commands().filter((command) => command.startsWith("RNTO")).length).toBe(before);
    expect(fake.exists("/a.txt")).toBe(true);
  });

  it("5.3 RNTO whose outcome is unknown (the connection dies after it): after a recreation the new path is unknown", async () => {
    const storage = rows();
    const { fake, provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    const session = await provider.openWrite(parsePosix("/a.txt"), { tempName: seg(".t.part"), size: "4", mtimeNs: "1700000000000000000" }, signal());
    await session.write(0n, bytes("aaaa"), signal());
    fake.dropAfterRename();
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
    provider.close();
    const fresh = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(fresh);
    expect((await fresh.stat(parsePosix("/a.txt"), signal()))?.mtimePrecision).toBe("unknown");
  });

  it("5.4 a directory rename carries the marks of the marked files below it: after a recreation the file is unknown under the new path", async () => {
    const storage = rows();
    const { fake, provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    await provider.mkdir(parsePosix("/d"), signal());
    await copy(provider, "/d/f.txt", "aaaa", "1700000000000000000", ".f.part");
    await provider.rename(parsePosix("/d"), parsePosix("/e"), { replace: false, expectTarget: "absent" }, signal());
    provider.close();
    const fresh = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(fresh);
    expect((await fresh.stat(parsePosix("/e/f.txt"), signal()))?.mtimePrecision).toBe("unknown");
  });

  it("5.5 a removed file's old mark does not act on a new file at the same path with another fingerprint, and the new file's own mark is intact", async () => {
    const storage = rows();
    const { fake, provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    await copy(provider, "/a.txt", "old content", "1700000000000000000", ".a.part");
    await provider.remove(parsePosix("/a.txt"), { kind: "file" }, signal());
    // another provider of the same target writes a new file there, its time confirmed
    fake.setMdtmSet("ok");
    const second = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(second);
    await copy(second, "/a.txt", "new", "1700000000000000000", ".b.part");
    expect((await second.stat(parsePosix("/a.txt"), signal()))?.mtimePrecision).toBe("s");
    // and one whose time was not confirmed has its own, intact, mark
    fake.setMdtmSet("refuse");
    await copy(second, "/c.txt", "ccc", "1700000000000000000", ".c.part");
    expect((await second.stat(parsePosix("/c.txt"), signal()))?.mtimePrecision).toBe("unknown");
    expect((await second.stat(parsePosix("/a.txt"), signal()))?.mtimePrecision).toBe("s");
  });

  it("6.2 a file another provider publishes BETWEEN two pages shows an unknown time on the second page (marks are read after each page's listing)", async () => {
    const storage = rows();
    const files = { "/a.txt": { data: "a" }, "/b.txt": { data: "b" } };
    const { fake, provider } = await setup({ files, mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    const first = await provider.list(parsePosix("/"), { cursor: null, limit: 1 }, signal());
    expect(first.entries.map((entry) => entry.name)).toEqual([{ t: "a.txt" }]);
    const other = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(other);
    await copy(other, "/c.txt", "ccc", "1700000000000000000", ".c.part");
    const second = await provider.list(parsePosix("/"), { cursor: first.cursor, limit: 5 }, signal());
    expect(second.entries.map((entry) => [entry.name, entry.mtimePrecision])).toEqual([[{ t: "b.txt" }, "s"], [{ t: "c.txt" }, "unknown"]]);
  });

  /** A hook that holds the first RNFR of a provider until `open()` is called. */
  function barrier() {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let held = false;
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => { reached = resolve; });
    return { open, arrived, hooks: { beforeRequest: async ({ command }: { command: string }) => { if (command === "RNFR" && !held) { held = true; reached(); await gate; } } } };
  }
  const settled = (promise: Promise<unknown>) => Promise.race([promise.then(() => true, () => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300))]);

  it("6.1 two providers of one target: A has written its mark and is held before RNFR; B cannot get through until A is done (serialised), and the winner's file is unknown after a recreation", async () => {
    const storage = rows();
    const gate = barrier();
    const { fake, provider: one } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET), hooks: gate.hooks });
    const two = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(two);
    const stage = async (provider: FtpProvider, temp: string, content: string) => {
      const session = await provider.openWrite(parsePosix("/f.txt"), { tempName: seg(temp), size: String(content.length), mtimeNs: "1700000000000000000" }, signal());
      await session.write(0n, bytes(content), signal());
      return session;
    };
    const first = await stage(one, ".one.part", "aaaa");
    const second = await stage(two, ".two.part", "bbbbbbbb");
    const a = first.commit({ replace: false, expectTarget: null }, signal());
    await gate.arrived;
    expect(storage.size()).toBe(1);
    const b = second.commit({ replace: false, expectTarget: null }, signal());
    // B is stuck behind A's lock: it has not written its mark and has not renamed
    expect(await settled(b)).toBe(false);
    expect(storage.size()).toBe(1);
    expect(fake.commands().filter((command) => command.startsWith("RNFR")).length).toBe(0);
    gate.open();
    await a;
    await b.catch(() => undefined);
    const fresh = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(fresh);
    expect((await fresh.stat(parsePosix("/f.txt"), signal()))?.mtimePrecision).toBe("unknown");
    expect(storage.size()).toBe(2);
  });

  it("6.3 a directory renamed while another provider publishes into it: no file ends up under the new path with an exact time", async () => {
    const storage = rows();
    const gate = barrier();
    const { fake, provider: renamer } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET), hooks: gate.hooks });
    const publisher = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(publisher);
    await renamer.mkdir(parsePosix("/d"), signal());
    const session = await publisher.openWrite(parsePosix("/d/f.txt"), { tempName: seg(".t.part"), size: "4", mtimeNs: "1700000000000000000" }, signal());
    await session.write(0n, bytes("aaaa"), signal());
    // the rename has listed the marks below /d (none yet) and is held before RNFR
    const renaming = renamer.rename(parsePosix("/d"), parsePosix("/e"), { replace: false, expectTarget: "absent" }, signal());
    await gate.arrived;
    // the publication into /d starts now: it must wait for the rename, not slip between its listing and its RNTO
    const publishing = session.commit({ replace: false, expectTarget: null }, signal());
    expect(await settled(publishing)).toBe(false);
    gate.open();
    await renaming;
    await publishing.catch(() => undefined);
    const fresh = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET) });
    providers.push(fresh);
    for (const path of fake.list().filter((entry) => /^\/e\/[^.]/.test(entry) && !entry.endsWith(".part"))) {
      const wire = path.split("/").slice(1).map((name) => ({ t: name }));
      expect((await fresh.stat({ segments: wire }, signal()))?.mtimePrecision, path).toBe("unknown");
    }
  });

  it("6.4 a wait for the target lock that runs out is a refusal before RNTO, retryable, nothing changed", async () => {
    const storage = rows();
    const gate = barrier();
    const { fake, provider: one } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET), hooks: gate.hooks });
    const two = makeFtpProvider(fake, { now: NOW, unproven: markStore(storage, TARGET), lockTimeoutMs: 100 });
    providers.push(two);
    const a = await one.openWrite(parsePosix("/a.txt"), { tempName: seg(".a.part"), size: "1", mtimeNs: "1700000000000000000" }, signal());
    await a.write(0n, bytes("a"), signal());
    const b = await two.openWrite(parsePosix("/b.txt"), { tempName: seg(".b.part"), size: "1", mtimeNs: "1700000000000000000" }, signal());
    await b.write(0n, bytes("b"), signal());
    const holding = a.commit({ replace: false, expectTarget: null }, signal());
    await gate.arrived;
    const refused = await failure(b.commit({ replace: false, expectTarget: null }, signal()));
    expect([refused.code, refused.retryable]).toEqual(["connection_failed", true]);
    expect(fake.exists("/b.txt")).toBe(false);
    gate.open();
    await holding;
  });

  it("7. a time confirmed by MFMT that lands on the very size and second of an old mark is still shown unknown (conservative, by design)", async () => {
    const storage = rows();
    const { fake, provider } = await setup({ mdtmSet: "refuse" }, { unproven: markStore(storage, TARGET) });
    // unconfirmed copy: the server's write time is the fake clock, 2026-11-29T13:00:00Z; 4 bytes
    await copy(provider, "/a.txt", "aaaa", "1700000000000000000", ".a.part");
    await provider.remove(parsePosix("/a.txt"), { kind: "file" }, signal());
    // a later copy of 4 bytes whose SOURCE time is that very second, and whose time the server confirms
    fake.setMdtmSet("ok");
    await copy(provider, "/a.txt", "zzzz", "1795957200000000000", ".z.part");
    expect((await provider.stat(parsePosix("/a.txt"), signal()))?.mtimePrecision).toBe("unknown");
  });
});
