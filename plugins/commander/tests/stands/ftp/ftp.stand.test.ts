// Task 12 (S30) on real servers: the shared provider suite on vsftpd 3.0.3 (explicit TLS), implicit TLS, a plain server with
// the owner's consent, a server without MDTM, a foreign PASV address, a pin that differs, a copy and its time, raw names.
// Runs only with COMMANDER_STAND=ftp (tests/stands/README.md); Docker needs to be reachable.
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CommanderError } from "../../../src/core/errors.ts";
import { parsePosix, type NameSegment } from "../../../src/core/path.ts";
import { buildSyncPlan } from "../../../src/core/sync.ts";
import { FakeProvider } from "../../../src/core/testing/fake-provider.ts";
import { createFtpProvider, type FtpProvider } from "../../../src/adapters/bb/ftp-provider.ts";
import { FTP_ENDPOINT, WINDOW } from "../../../src/adapters/bb/testing/ftp-kit.ts";
import { runProviderConformance, type ConformanceEnv, type MakeProvider } from "../../../src/adapters/bb/testing/provider-conformance.ts";
import { upStand, type Stand, type StandName } from "./stand.ts";

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const seg = (name: string): NameSegment => ({ t: name });
let stand: Stand;
const opened: FtpProvider[] = [];

function providerOn(name: StandName, over: { pin?: string | null; tls?: "explicit" | "implicit" | "none"; consent?: boolean } = {}): FtpProvider {
  const server = stand.servers[name];
  const pin = over.pin === undefined ? server.pin : over.pin;
  const provider = createFtpProvider({
    endpoint: FTP_ENDPOINT,
    config: {
      host: "127.0.0.1", port: server.port, root: "/data", username: stand.username,
      tls: over.tls ?? (name === "implicit" ? "implicit" : name === "plain" || name === "foreign" ? "none" : "explicit"),
      tlsPin: pin === null || server.certPem === null ? null : { sha256: pin, certPem: server.certPem }, plaintextConsent: over.consent ?? (name === "plain" || name === "foreign"),
    },
    secret: async () => ({ password: stand.password }),
    access: () => WINDOW,
  });
  opened.push(provider);
  return provider;
}

beforeAll(async () => { stand = await upStand(); }, 300_000);
afterAll(async () => {
  opened.forEach((provider) => provider.close());
  await stand?.down();
}, 120_000);

let counter = 0;
const make: MakeProvider = async (tls) => {
  let held: Promise<void> | null = null;
  const hooks = { beforeRequest: async () => { const waiting = held; held = null; await waiting; } };
  const gate = { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } };
  const server = stand.servers.explicit;
  const provider = createFtpProvider({
    endpoint: FTP_ENDPOINT,
    config: {
      host: "127.0.0.1", port: tls ? tls.server.port : server.port, root: "/data", username: stand.username, tls: "explicit",
      tlsPin: tls ? { sha256: tls.wrongPin, certPem: tls.server.certPem } : { sha256: server.pin!, certPem: server.certPem! }, plaintextConsent: false,
    },
    secret: async () => ({ password: stand.password }),
    access: () => WINDOW,
    hooks,
  });
  opened.push(provider);
  const root = parsePosix(`/conformance-${++counter}`);
  if (!tls) await provider.mkdir(root, signal());
  return { provider, root: tls ? parsePosix("/tls") : root, requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
};

describe("vsftpd explicit TLS", () => {
  // The suite is registered inside a describe, but its stand starts in the outer beforeAll.
  runProviderConformance("FtpProvider (vsftpd 3.0.3, explicit TLS)", make, {
    caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "seek"],
    caseSensitive: true, tls: true, tlsKind: "ftps", preservesMtime: true, fullListing: true,
  });
});

async function failure(promise: Promise<unknown>): Promise<CommanderError> {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(CommanderError); return error as CommanderError; }
  throw new Error("expected a refusal");
}

describe("what the real server shows", () => {
  it("a pinned fingerprint that differs → tls_rejected before USER: vsftpd logged no new USER", async () => {
    const before = stand.userCommands("explicit");
    const provider = providerOn("explicit", { pin: "11".repeat(32) });
    const refused = await failure(provider.stat(parsePosix("/"), signal()));
    expect([refused.code, refused.reason, refused.retryable]).toEqual(["connection_failed", "tls_rejected", false]);
    expect(stand.userCommands("explicit")).toBe(before);
  });

  it("implicit TLS works with the same kind of pin", async () => {
    const provider = providerOn("implicit");
    await provider.mkdir(parsePosix("/implicit-dir"), signal());
    expect((await provider.stat(parsePosix("/implicit-dir"), signal()))?.kind).toBe("dir");
  });

  it("a plain server with the owner's consent works; without it the provider refuses before any connection", async () => {
    const provider = providerOn("plain");
    await provider.mkdir(parsePosix("/plain-dir"), signal());
    expect((await provider.list(parsePosix("/"), { cursor: null, limit: 100 }, signal())).entries.map((entry) => entry.name)).toContainEqual({ t: "plain-dir" });
    const refused = await failure(providerOn("plain", { consent: false }).stat(parsePosix("/"), signal()));
    expect(refused.code).toBe("consent_required");
  });

  it("a server without MDTM: the listing has minutes only, with no zone → mtimePrecision \"unknown\"", async () => {
    const provider = providerOn("nomdtm");
    const session = await provider.openWrite(parsePosix("/min.txt"), { tempName: seg(".min.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    const listed = (await provider.list(parsePosix("/"), { cursor: null, limit: 100 }, signal())).entries.find((entry) => "t" in entry.name && entry.name.t === "min.txt");
    expect(listed?.mtimePrecision).toBe("unknown");
    expect(listed?.mtimeNs).not.toBeNull();
    expect((await provider.stat(parsePosix("/min.txt"), signal()))?.mtimePrecision).toBe("unknown");
    expect(provider.keepsCopyTime).toBe(false);
  });

  it("a foreign PASV address: nothing connects to it (the client asks EPSV first, which needs no address)", async () => {
    const foreign: string[] = [];
    const original = net.Socket.prototype.connect;
    vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (this: net.Socket, ...args: unknown[]) {
      const first = args[0] as { host?: string } | number | string;
      const host = typeof first === "object" && first !== null ? first.host : args[1];
      if (typeof host === "string" && host !== "127.0.0.1" && host !== "localhost" && host !== "::1") foreign.push(host);
      return (original as (...rest: unknown[]) => net.Socket).apply(this, args);
    } as never);
    try {
      const provider = providerOn("foreign");
      await provider.mkdir(parsePosix("/foreign-dir"), signal()).catch(() => undefined);
      await provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal());
    } finally {
      vi.restoreAllMocks();
    }
    expect(foreign).toEqual([]);
  });

  it("a copy keeps its time where vsftpd's MDTM set is read back, and sync then says equal; otherwise it says unknown", async () => {
    const provider = providerOn("explicit");
    const time = "1700000000500000000";
    const session = await provider.openWrite(parsePosix("/timed.txt"), { tempName: seg(".timed.part"), size: "5", mtimeNs: time }, signal());
    await session.write(0n, bytes("hello"), signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    const local = new FakeProvider("host:left");
    (local as { keepsCopyTime?: boolean }).keepsCopyTime = true;
    local.put(parsePosix("/timed.txt"), bytes("hello"), time);
    const plan = await buildSyncPlan({
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
      direction: "left-to-right", by: "size+mtime", includeDeletes: false, filters: { exclude: ["conformance-1"] },
    }, {
      provider: (id) => (id === "host:left" ? local : provider), now: () => new Date(), uuid: () => crypto.randomUUID(),
      protectedPathsFor: () => [], limits: { maxItems: 1000, maxDepth: 5 }, initiator: { kind: "owner" },
    }, signal());
    const stat = await provider.stat(parsePosix("/timed.txt"), signal());
    if (provider.keepsCopyTime) {
      expect(stat?.mtimeNs).toBe("1700000000000000000");
      expect(plan.copies).toEqual([]);
      expect(plan.conflicts).toEqual([]);
    } else {
      expect(plan.copies).toEqual([]);
      expect(plan.conflicts.map((conflict) => conflict.reason)).toEqual(["unknown"]);
    }
  });

  it("a name that is not UTF-8 is listed as bytes, and the content comes back byte for byte", async () => {
    const provider = providerOn("explicit");
    // E9 20 69 2E 74 78 74: "é i.txt" in Latin-1. The content has bytes no text decoding keeps.
    const raw = { segments: [{ b: "6SBpLnR4dA==" }] } as ReturnType<typeof parsePosix>;
    const content = Uint8Array.from([0xff, 0x00, 0x80, 0x0a]);
    const session = await provider.openWrite(raw, { tempName: seg(".raw.part"), size: "4" }, signal());
    await session.write(0n, content, signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    const entries = (await provider.list(parsePosix("/"), { cursor: null, limit: 100 }, signal())).entries;
    expect(entries.map((entry) => entry.name)).toContainEqual({ b: "6SBpLnR4dA==" });
    expect(await provider.read(raw, 0n, 4, null, signal())).toEqual(content);
    expect(stand.files("explicit").some((file) => file.startsWith("./") && file.length === 9)).toBe(true);
  });

  it("the stand left no temporary file behind", async () => {
    expect(stand.files("explicit").filter((file) => /\.part$/.test(file))).toEqual([]);
  });
});
