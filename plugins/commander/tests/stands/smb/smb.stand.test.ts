import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runProviderConformance } from "../../../src/adapters/bb/testing/provider-conformance.ts";
import { standProvider } from "./harness.ts";
import { upSmbStand, type SmbStand } from "./stand.ts";

let stand: SmbStand;
beforeAll(async () => { stand = await upSmbStand(); }, 600_000);
afterAll(async () => { await stand?.down(); }, 120_000);

describe("SMB stand: the probe", () => {
  it("confirms an atomic create and an atomic replace on Samba", async () => {
    const { profile } = await standProvider(stand, stand.ports.main);
    expect(profile.probe?.atomicCreate).toBe(true);
    expect(profile.probe?.atomicReplace).toBe(true);
  });
});

runProviderConformance("SMB (Samba, signing mandatory, encryption required)", async () => {
  const made = await standProvider(stand, stand.ports.enc);
  const { provider, counting, root } = made;
  return {
    provider, root,
    requests: () => counting.count,
    gate: { hold() { let release!: () => void; counting.gates.push(new Promise<void>((resolve) => { release = resolve; })); return release; } },
    close: () => provider.close(),
  };
}, { caps: ["list", "stat", "read", "seek", "write", "mkdir", "rename", "remove", "atomicReplace"], caseSensitive: false, tls: false, preservesMtime: true, fullListing: true });

import { CommanderError } from "../../../src/core/errors.ts";
import { createSmbProvider } from "../../../src/adapters/bb/smb-provider.ts";
import { endpointFor, realHelper, smbProfile, countingHelper } from "./harness.ts";
import { SMB2, startSmbProxy } from "./smb-proxy.ts";

const signal = () => new AbortController().signal;
const secretOf = () => async () => new TextEncoder().encode(stand.password);
const refusal = async (promise: Promise<unknown>): Promise<CommanderError> => {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(CommanderError); return error as CommanderError; }
  throw new Error("expected a refusal");
};
async function providerVia(port: number, over: Parameters<typeof smbProfile>[2] = {}, password?: string) {
  const profile = await smbProfile(stand, port, over);
  const counting = { count: 0, gates: [] as Promise<void>[] };
  return createSmbProvider({ endpoint: endpointFor(profile), profile, secret: password === undefined ? secretOf() : async () => new TextEncoder().encode(password), helper: () => countingHelper(realHelper, counting) });
}

describe("SMB stand: protocol refusals", () => {
  it("a server that offers only SMB 1 → unsupported/smb1, and the client sends nothing but the negotiate (no authentication)", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.smb1 });
    const provider = await providerVia(proxy.port);
    try {
      const error = await refusal(provider.stat({ segments: [] }, signal()));
      expect([error.code, error.reason]).toEqual(["unsupported", "smb1"]);
      // Samba may answer the multi-protocol negotiate with an SMB1 reply; session setup (1) must never follow.
      expect(proxy.clientCommands().filter((command) => command === SMB2.SESSION_SETUP)).toEqual([]);
      expect(proxy.clientCommands().length).toBeLessThanOrEqual(2);
    } finally { await provider.close(); await proxy.close(); }
  });

  it("a server that offers only SMB 2.1 is refused at the negotiation: SMB 3.0 is the floor", async () => {
    const provider = await providerVia(stand.ports.smb21, { encryption: "preferred", encryptionConsent: true });
    try {
      expect((await refusal(provider.stat({ segments: [] }, signal()))).code).toBe("unsupported");
    } finally { await provider.close(); }
  });

  for (const mode of ["all", "after-session"] as const) {
    it(`a proxy that strips the signature (${mode}) → connection_failed/signature_required before any file operation`, async () => {
      const proxy = await startSmbProxy({ target: stand.ports.plain, stripSignatures: mode });
      const provider = await providerVia(proxy.port, { encryption: "preferred", encryptionConsent: true });
      try {
        const error = await refusal(provider.stat({ segments: [] }, signal()));
        expect([error.code, error.reason]).toEqual(["connection_failed", "signature_required"]);
        expect(proxy.stripped()).toBeGreaterThan(0);
        // No CREATE, no IOCTL, no WRITE ever left for the server.
        expect(proxy.clientCommands().filter((command) => command === SMB2.CREATE || command === SMB2.WRITE || command === SMB2.IOCTL)).toEqual([]);
      } finally { await provider.close(); await proxy.close(); }
    });
  }

  const confirmedProbe = async (port: number) => ({
    at: new Date().toISOString(), target: (await smbProfile(stand, port)).target, server: null, etag: null, atomicCreate: true, atomicReplace: true, versioning: null,
  });

  for (const [name, options] of [
    ["the signature removed only from the answers to file operations", { stripSignatures: "late" }],
    ["the signed flag kept but the signature bytes spoiled", { corruptSignatures: true }],
  ] as const) {
    it(`${name}, after a working exchange → signature_required, and nothing follows: no WRITE and no further change`, async () => {
      const proxy = await startSmbProxy({ target: stand.ports.plain, ...options });
      const plain = await providerVia(proxy.port, { encryption: "preferred", encryptionConsent: true, probe: await confirmedProbe(proxy.port) });
      try {
        // The connection itself is fine (negotiate, session and tree connect are intact); the first file operation is not.
        const error = await refusal(plain.stat({ segments: [] }, signal()));
        expect([error.code, error.reason]).toEqual(["connection_failed", "signature_required"]);
        const write = await refusal(plain.openWrite({ segments: [{ t: "w.bin" }] }, { tempName: { t: ".w.part" }, size: "3" }, signal()));
        expect([write.code, write.reason]).toEqual(["connection_failed", "signature_required"]);
        expect(proxy.clientCommands()).not.toContain(SMB2.WRITE);
        expect(proxy.clientCommands()).not.toContain(SMB2.SET_INFO);
        expect(proxy.stripped()).toBeGreaterThan(0);
      } finally { await plain.close(); await proxy.close(); }
    });
  }

  it("the same proxy without stripping works: the refusal above is the missing signature, nothing else", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const provider = await providerVia(proxy.port, { encryption: "preferred", encryptionConsent: true });
    try {
      expect((await provider.stat({ segments: [] }, signal()))?.kind).toBe("dir");
    } finally { await provider.close(); await proxy.close(); }
  });

  it("the DFS link points at an address where a test listens: following it would connect there; it never does (0 connections, 0 bytes)", async (context) => {
    if (!stand.dfsTarget) return context.skip();
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    let connections = 0;
    let bytes = 0;
    const listener = net.createServer((socket) => { connections++; socket.on("data", (chunk) => { bytes += chunk.length; }); socket.on("error", () => undefined); });
    await new Promise<void>((resolve, reject) => { listener.once("error", reject); listener.listen(proxy.port, stand.dfsTarget!, resolve); });
    const provider = await providerVia(proxy.port, { share: "dfs", encryption: "preferred", encryptionConsent: true });
    try {
      await refusal(provider.stat({ segments: [{ t: "link" }] }, signal()));
      await refusal(provider.list({ segments: [{ t: "link" }] }, { cursor: null, limit: 10 }, signal()));
      expect(proxy.clientCommands()).not.toContain(SMB2.IOCTL);
      expect([connections, bytes]).toEqual([0, 0]);
    } finally { await provider.close(); await proxy.close(); await new Promise<void>((resolve) => listener.close(() => resolve())); }
  });

  it("encryption \"preferred\" without the owner's consent is refused before the helper is even started", async () => {
    const profile = await smbProfile(stand, stand.ports.plain, { encryption: "preferred", encryptionConsent: false });
    let spawned = 0;
    const provider = createSmbProvider({ endpoint: endpointFor(profile), profile, secret: secretOf(), helper: () => { spawned++; return realHelper(); } });
    const error = await refusal(provider.stat({ segments: [] }, signal()));
    expect([error.code, error.reason]).toEqual(["consent_required", "encryption_consent"]);
    expect(spawned).toBe(0);
  });

  it("a DFS link is not followed: refused, one TCP connection, and no referral request on the wire", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const provider = await providerVia(proxy.port, { share: "dfs", encryption: "preferred", encryptionConsent: true });
    try {
      const error = await refusal(provider.stat({ segments: [{ t: "link" }] }, signal()));
      expect(error.code).toBe("unsupported");
      expect(proxy.connections()).toBe(1);
      expect(proxy.clientCommands()).not.toContain(SMB2.IOCTL);
    } finally { await provider.close(); await proxy.close(); }
  });
});

import { FakeProvider } from "../../../src/core/testing/fake-provider.ts";
import { parsePosix, join as joinPath } from "../../../src/core/path.ts";
import { buildSyncPlan } from "../../../src/core/sync.ts";

const names = async (provider: { list: Function }, root: unknown) =>
  ((await provider.list(root, { cursor: null, limit: 1000 }, signal())).entries as { name: { t: string } }[]).map((entry) => entry.name.t).sort();

describe("SMB stand: interrupted writes", () => {
  it("a write cut in flight → outcome_unknown; the retry makes exactly one file; the unproven temp is left for the owner", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const { provider, root } = await standProvider(stand, proxy.port, { encryption: "preferred", encryptionConsent: true });
    try {
      const target = joinPath(root, { t: "big.bin" });
      const first = await provider.openWrite(target, { tempName: { t: ".big.part" }, size: "8388608" }, signal());
      await first.write(0n, new Uint8Array(1 << 20).fill(7), signal());
      proxy.cut();
      const lostWrite = await refusal(first.write(1n << 20n, new Uint8Array(1 << 20).fill(7), signal()));
      expect(lostWrite.code).toBe("outcome_unknown");
      // After the loss nothing proves the temp file is ours: it is left in place and the abort says so (the queue shows its path).
      expect((await refusal(first.abort())).code).toBe("outcome_unknown");
      const again = await provider.openWrite(target, { tempName: { t: ".big.part2" }, size: "2097152" }, signal());
      await again.write(0n, new Uint8Array(2 << 20).fill(9), signal());
      await again.commit({ replace: false, expectTarget: null }, signal());
      expect(await names(provider, root)).toEqual([".big.part", "big.bin"]);
      expect((await provider.stat(target, signal()))?.size).toBe("2097152");
    } finally { await provider.close(); await proxy.close(); }
  });

  it("the answer to the commit is lost after the server applied it → outcome_unknown; the target is there once, a second publish is already_exists", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const { provider, root } = await standProvider(stand, proxy.port, { encryption: "preferred", encryptionConsent: true });
    try {
      const target = joinPath(root, { t: "once.txt" });
      const session = await provider.openWrite(target, { tempName: { t: ".once.part" }, size: "5" }, signal());
      await session.write(0n, new TextEncoder().encode("hello"), signal());
      proxy.loseAnswerOf(SMB2.SET_INFO);
      expect((await refusal(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
      await session.abort();
      expect(await names(provider, root)).toEqual(["once.txt"]);
      expect(new TextDecoder().decode(await provider.read(target, 0n, 5, null, signal()))).toBe("hello");
      const retry = await provider.openWrite(target, { tempName: { t: ".once.part" }, size: "5" }, signal());
      await retry.write(0n, new TextEncoder().encode("hello"), signal());
      expect((await refusal(retry.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("already_exists");
      await retry.abort();
      expect(await names(provider, root)).toEqual(["once.txt"]);
    } finally { await provider.close(); await proxy.close(); }
  });
});

describe("SMB stand: sync reads nothing it does not have to", () => {
  it("a copy that keeps the source time, then a sync by size and time → equal pair: 0 reads, 0 copies, 0 conflicts", async () => {
    const { provider, root } = await standProvider(stand, stand.ports.main);
    const sourceTime = "1732665600400000000";
    const target = joinPath(root, { t: "a.txt" });
    const session = await provider.openWrite(target, { tempName: { t: ".a.part" }, size: "4", mtimeNs: sourceTime }, signal());
    await session.write(0n, Uint8Array.of(1, 2, 3, 4), signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    expect((await provider.stat(target, signal()))?.mtimeNs).toBe(sourceTime);
    const reads: string[] = [];
    const watched = new Proxy(provider, { get: (to, key) => (key === "read" || key === "sha256" ? (...args: unknown[]) => { reads.push(String(key)); return (to as any)[key](...args); } : (to as any)[key]) });
    const left = new FakeProvider("host:left");
    left.put(parsePosix("/a.txt"), Uint8Array.of(1, 2, 3, 4), sourceTime);
    const sync = await buildSyncPlan({
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: root }, direction: "both", by: "size+mtime", includeDeletes: false,
    }, {
      provider: (id: string) => (id === "host:left" ? left : watched), now: () => new Date("2026-11-28T00:00:00Z"), uuid: () => crypto.randomUUID(),
      protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
    } as never, signal());
    expect(sync.copies).toEqual([]);
    expect(sync.conflicts).toEqual([]);
    expect(reads).toEqual([]);
    expect(left.calls.filter((call) => call.op === "read" || call.op === "sha256")).toEqual([]);
  });
});

describe("SMB stand: forged error answers are refused (crate patch, smb-helper/vendor/PATCHES.md)", () => {
  const NOT_FOUND = 0xc0000034;
  const NO_MORE_FILES = 0x80000006;

  it("a forged unsigned NOT_FOUND on an unencrypted link is refused as signature_required, not taken for \"no such entry\"", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const plain = await providerVia(proxy.port, { encryption: "preferred", encryptionConsent: true });
    try {
      proxy.forgeAnswerOf(SMB2.CREATE, NOT_FOUND);
      // The root exists: a forged "not found" taken for the truth would come back as null.
      const error = await refusal(plain.stat({ segments: [] }, signal()));
      expect(proxy.forged()).toBe(1);
      expect([error.code, error.reason]).toEqual(["connection_failed", "signature_required"]);
    } finally { await plain.close(); await proxy.close(); }
  });

  it("a forged end of a directory listing is refused: a truncated listing is never shown", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const plain = await providerVia(proxy.port, { encryption: "preferred", encryptionConsent: true });
    try {
      proxy.forgeAnswerOf(SMB2.QUERY_DIRECTORY, NO_MORE_FILES);
      const error = await refusal(plain.list({ segments: [] }, { cursor: null, limit: 10 }, signal()));
      expect(proxy.forged()).toBe(1);
      expect([error.code, error.reason]).toEqual(["connection_failed", "signature_required"]);
    } finally { await plain.close(); await proxy.close(); }
  });

  it("with encryption required a forged plain error answer is refused too", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.enc });
    const secure = await providerVia(proxy.port);
    try {
      // The first encrypted exchange (the tree connect) is answered with a plain error.
      proxy.forgeNextEncrypted(NOT_FOUND);
      const error = await refusal(secure.stat({ segments: [] }, signal()));
      expect(proxy.forged()).toBe(1);
      expect([error.code, error.reason]).toEqual(["connection_failed", "signature_required"]);
    } finally { await secure.close(); await proxy.close(); }
  });

  it("sync with deletes on a link where the SMB listing is forged to be empty: refused, 0 removals, the other side's file is still there", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const made = await standProvider(stand, proxy.port, { encryption: "preferred", encryptionConsent: true });
    try {
      const keep = joinPath(made.root, { t: "keep.txt" });
      const session = await made.provider.openWrite(keep, { tempName: { t: ".keep.part" }, size: "1", mtimeNs: "1732665600400000000" }, signal());
      await session.write(0n, Uint8Array.of(1), signal());
      await session.commit({ replace: false, expectTarget: null }, signal());
      const other = new FakeProvider("host:right");
      other.put(parsePosix("/keep.txt"), Uint8Array.of(1), "1732665600400000000");
      other.put(parsePosix("/only-here.txt"), Uint8Array.of(2), "1732665600400000000");
      proxy.forgeAnswerOf(SMB2.QUERY_DIRECTORY, NO_MORE_FILES);
      const outcome = await buildSyncPlan({
        left: { endpoint: "host:left", path: made.root }, right: { endpoint: "host:right", path: parsePosix("/") },
        direction: "left-to-right", by: "size+mtime", includeDeletes: true,
      }, {
        provider: (id: string) => (id === "host:left" ? made.provider : other), now: () => new Date("2026-11-28T00:00:00Z"), uuid: () => crypto.randomUUID(),
        protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
      } as never, signal()).then(() => "planned", (error: CommanderError) => `${error.code}/${error.reason}`);
      expect(proxy.forged()).toBe(1);
      expect(outcome).toBe("connection_failed/signature_required");
      expect(other.calls.filter((call) => call.op === "remove")).toEqual([]);
    } finally { await made.provider.close(); await proxy.close(); }
  });
});

describe("SMB stand: sign-in and session", () => {
  it("a wrong password is auth_failed, with signing and encryption required and with them optional (the failed setup answer has no signature)", async () => {
    for (const [port, over] of [[stand.ports.main, {}], [stand.ports.enc, {}], [stand.ports.plain, { encryption: "preferred", encryptionConsent: true }]] as const) {
      const provider = await providerVia(port, over, "not-the-password");
      try {
        const error = await refusal(provider.stat({ segments: [] }, signal()));
        expect([error.code, error.reason]).toEqual(["auth_failed", undefined]);
      } finally { await provider.close(); }
    }
  });

  const SESSION_EXPIRED = 0xc000035c;
  const USER_SESSION_DELETED = 0xc0000203;
  for (const status of [SESSION_EXPIRED, USER_SESSION_DELETED]) {
    it(`an unsigned "session lost" answer (${status.toString(16)}) is a lost connection, not data: a read reconnects once, a mutation is outcome_unknown and nothing is repeated`, async () => {
      const proxy = await startSmbProxy({ target: stand.ports.plain });
      const profile = { encryption: "preferred", encryptionConsent: true, probe: await confirmedProbeFor(proxy.port) } as const;
      const provider = await providerVia(proxy.port, profile);
      try {
        proxy.forgeAnswerOf(SMB2.CREATE, status);
        expect((await provider.stat({ segments: [] }, signal()))?.kind).toBe("dir");
        expect(proxy.connections()).toBe(2);
        const creates = () => proxy.clientCommands().filter((command) => command === SMB2.CREATE).length;
        const before = creates();
        proxy.forgeAnswerOf(SMB2.CREATE, status);
        expect((await refusal(provider.mkdir({ segments: [{ t: "lost-dir-" + status }] }, signal()))).code).toBe("outcome_unknown");
        expect(creates()).toBe(before + 1);
      } finally { await provider.close(); await proxy.close(); }
    });
  }
});

async function confirmedProbeFor(port: number) {
  return { at: new Date().toISOString(), target: (await smbProfile(stand, port)).target, server: null, etag: null, atomicCreate: true, atomicReplace: true, versioning: null };
}

describe("SMB stand: the probe's claim excludes other writers", () => {
  it("while a file is claimed (read + delete on one handle) another client can neither delete nor write it; after the release it can", async () => {
    const connect = async () => {
      const helper = realHelper();
      await helper.start();
      await helper.request({ t: "connect", host: "127.0.0.1", port: stand.ports.main, share: stand.share, username: stand.username, domain: null, encryption: "required", timeoutMs: 10000 }, { secret: async () => new TextEncoder().encode(stand.password) });
      return helper;
    };
    const a = await connect();
    const b = await connect();
    try {
      const path = [{ s: `claimed-${Date.now()}.txt` }];
      const opened = await a.request({ t: "open_write", path: [{ s: `.${(path[0] as { s: string }).s}.part` }] });
      await a.request({ t: "write", wid: (opened.json as unknown as { wid: number }).wid, offset: "0" }, { data: new TextEncoder().encode("token") });
      await a.request({ t: "commit", wid: (opened.json as unknown as { wid: number }).wid, to: path, replace: false });
      const claimed = (await a.request({ t: "claim", path })).json as unknown as { cid: number; size: string; contentHex: string };
      expect([claimed.size, claimed.contentHex]).toEqual(["5", "746f6b656e"]);
      const refused = async (body: Record<string, unknown> & { t: string }) => b.request(body).then(() => "allowed", (error: CommanderError) => error.code);
      expect(await refused({ t: "remove", path, kind: "file" })).toBe("permission_denied");
      expect(await refused({ t: "rename", from: path, to: [{ s: "stolen.txt" }], replace: false })).toBe("permission_denied");
      await a.request({ t: "release", cid: claimed.cid, delete: false });
      expect(await refused({ t: "remove", path, kind: "file" })).toBe("allowed");
    } finally { await a.close(); await b.close(); }
  });
});
