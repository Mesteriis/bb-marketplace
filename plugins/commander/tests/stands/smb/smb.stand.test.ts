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
}, { caps: ["list", "stat", "read", "seek", "write", "mkdir", "rename", "remove", "atomicReplace"], caseSensitive: false, tls: false, preservesMtime: true });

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
async function providerVia(port: number, over: Parameters<typeof smbProfile>[2] = {}) {
  const profile = await smbProfile(stand, port, over);
  const counting = { count: 0, gates: [] as Promise<void>[] };
  return createSmbProvider({ endpoint: endpointFor(profile), profile, secret: secretOf(), helper: () => countingHelper(realHelper, counting) });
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

  it("the same proxy without stripping works: the refusal above is the missing signature, nothing else", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const provider = await providerVia(proxy.port, { encryption: "preferred", encryptionConsent: true });
    try {
      expect((await provider.stat({ segments: [] }, signal()))?.kind).toBe("dir");
    } finally { await provider.close(); await proxy.close(); }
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
  it("a write cut in flight → outcome_unknown; the retry makes exactly one file and no temp is left", async () => {
    const proxy = await startSmbProxy({ target: stand.ports.plain });
    const { provider, root } = await standProvider(stand, proxy.port, { encryption: "preferred", encryptionConsent: true });
    try {
      const target = joinPath(root, { t: "big.bin" });
      const first = await provider.openWrite(target, { tempName: { t: ".big.part" }, size: "8388608" }, signal());
      await first.write(0n, new Uint8Array(1 << 20).fill(7), signal());
      proxy.cut();
      const lostWrite = await refusal(first.write(1n << 20n, new Uint8Array(1 << 20).fill(7), signal()));
      expect(lostWrite.code).toBe("outcome_unknown");
      await first.abort();
      const again = await provider.openWrite(target, { tempName: { t: ".big.part" }, size: "2097152" }, signal());
      await again.write(0n, new Uint8Array(2 << 20).fill(9), signal());
      await again.commit({ replace: false, expectTarget: null }, signal());
      expect(await names(provider, root)).toEqual(["big.bin"]);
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
