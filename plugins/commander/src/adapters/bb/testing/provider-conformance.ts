import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommanderError } from "../../../core/errors.ts";
import type { Capability, Entry } from "../../../core/model.ts";
import { join, type NameSegment, type ResourcePath } from "../../../core/path.ts";
import type { FileProvider } from "../../../core/provider.ts";
import { LIST_PAGE_MAX } from "../../../core/provider.ts";
import { fingerprint } from "../../../core/reconcile.ts";
import { startFakeTlsServer, type FakeTlsServer } from "./fake-tls-server.ts";

/**
 * The shared checks every FileProvider passes (S25, ADR 0003). `runProviderConformance` registers them as vitest
 * cases; each case gets a fresh provider from `make`. Network providers also run it against their own Docker stand
 * (`COMMANDER_STAND=<proto>`, tests/stands/README.md): "ready on a mock" does not count.
 */
export interface ConformanceOptions {
  /** The capabilities the provider must declare, exactly (a capability that is learned at runtime is not listed). */
  caps: readonly Capability[];
  caseSensitive: boolean;
  /** The provider speaks TLS with a pinned fingerprint: adds the wrong-pin check against a fake server. */
  tls: boolean;
  /** Which fake server speaks the provider's protocol: S3 and WebDAV "https" (default), FTPS "ftps". */
  tlsKind?: "https" | "ftps";
}

export interface ConformanceEnv {
  provider: FileProvider;
  /** An empty directory the case may fill. */
  root: ResourcePath;
  /** Requests the provider has sent so far, when it can count them (checks "0 new requests after cancel"). */
  requests?(): number;
  close?(): Promise<void>;
}

export interface ConformanceTls {
  server: FakeTlsServer;
  /** The pin the provider is configured with: it differs from the server's certificate. */
  wrongPin: string;
}

/** Without an argument: a normal provider on an empty root. With `tls`: a provider that talks to the fake server. */
export type MakeProvider = (tls?: ConformanceTls) => Promise<ConformanceEnv>;

export interface ConformanceCase {
  name: string;
  applies(options: ConformanceOptions): boolean;
  run(env: ConformanceEnv, options: ConformanceOptions): Promise<void>;
}

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const seg = (name: string): NameSegment => ({ t: name });
const at = (root: ResourcePath, ...names: string[]) => names.reduce((path, name) => join(path, seg(name)), root);
let tempCounter = 0;

async function put(env: ConformanceEnv, path: ResourcePath, content: string): Promise<void> {
  const tempName = seg(`.conformance-${++tempCounter}.part`);
  const session = await env.provider.openWrite(path, { tempName, size: String(bytes(content).length) }, signal());
  await session.write(0n, bytes(content), signal());
  await session.commit({ replace: false, expectTarget: null }, signal());
}

async function read(env: ConformanceEnv, path: ResourcePath): Promise<Uint8Array> {
  const entry = await env.provider.stat(path, signal());
  if (!entry) throw new Error("expected an entry");
  return env.provider.read(path, 0n, Number(entry.size), null, signal());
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

const has = (options: ConformanceOptions, capability: Capability) => options.caps.includes(capability);

export const conformanceCases: ConformanceCase[] = [
  {
    name: "declares exactly the expected capabilities",
    applies: () => true,
    async run({ provider }, options) {
      expect([...provider.capabilities].sort()).toEqual([...options.caps].sort());
      expect(typeof provider.copyWithin === "function").toBe(has(options, "serverSideCopy"));
      expect(typeof provider.sha256 === "function").toBe(has(options, "checksum"));
    },
  },
  {
    name: "lists page by page: at most 1000 entries a page, a cursor, every entry exactly once",
    applies: (options) => has(options, "list") && has(options, "mkdir"),
    async run(env) {
      const total = LIST_PAGE_MAX + 5;
      for (let index = 0; index < total; index++) await env.provider.mkdir(at(env.root, `d${String(index).padStart(4, "0")}`), signal());
      const names: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: { entries: Entry[]; cursor: string | null } = await env.provider.list(env.root, { cursor, limit: LIST_PAGE_MAX }, signal());
        expect(page.entries.length).toBeLessThanOrEqual(LIST_PAGE_MAX);
        for (const entry of page.entries) names.push("t" in entry.name ? entry.name.t : entry.name.b);
        cursor = page.cursor;
        pages++;
        expect(pages).toBeLessThan(10);
      } while (cursor !== null);
      expect(pages).toBeGreaterThanOrEqual(2);
      expect(names).toHaveLength(total);
      expect(new Set(names).size).toBe(total);
    },
  },
  {
    name: "stat of an entry that does not exist is null",
    applies: (options) => has(options, "stat"),
    async run(env) {
      expect(await env.provider.stat(at(env.root, "missing"), signal())).toBeNull();
    },
  },
  {
    name: "read with a stale expect is changed_since_plan; with the current version it reads",
    applies: (options) => has(options, "read") && has(options, "write"),
    async run(env) {
      const path = at(env.root, "f.txt");
      await put(env, path, "abc");
      const current = fingerprint(await env.provider.stat(path, signal()))!;
      const stale = { size: "4", mtimeNs: current.mtimeNs };
      expect((await failure(env.provider.read(path, 0n, 3, stale, signal()))).code).toBe("changed_since_plan");
      expect(await env.provider.read(path, 0n, 3, current, signal())).toEqual(bytes("abc"));
    },
  },
  {
    name: "openWrite is exclusive: a second open of the same temp name is already_exists",
    applies: (options) => has(options, "write"),
    async run(env) {
      const target = at(env.root, "x.bin");
      const tempName = seg(".conformance-exclusive.part");
      const first = await env.provider.openWrite(target, { tempName, size: "3" }, signal());
      if (first.kind === "direct") {
        await first.abort();
        return;
      }
      try {
        expect((await failure(env.provider.openWrite(target, { tempName, size: "3" }, signal()))).code).toBe("already_exists");
      } finally {
        await first.abort();
      }
      expect(await env.provider.stat(first.tempPath, signal())).toBeNull();
    },
  },
  {
    name: "rename checks expectTarget (absent and a fingerprint) before it renames",
    applies: (options) => has(options, "rename") && has(options, "write"),
    async run(env, options) {
      const a = at(env.root, "a.txt");
      const b = at(env.root, "b.txt");
      const c = at(env.root, "c.txt");
      await put(env, a, "A");
      await put(env, b, "B");
      const clash = await failure(env.provider.rename(a, b, { replace: false, expectTarget: "absent" }, signal()));
      expect(["changed_since_plan", "already_exists"]).toContain(clash.code);
      expect(await read(env, b)).toEqual(bytes("B"));
      await env.provider.rename(a, c, { replace: false, expectTarget: "absent" }, signal());
      expect(await env.provider.stat(a, signal())).toBeNull();
      expect(await read(env, c)).toEqual(bytes("A"));
      const stale = { size: "9", mtimeNs: "1" };
      if (has(options, "atomicReplace")) {
        expect((await failure(env.provider.rename(c, b, { replace: true, expectTarget: stale }, signal()))).code).toBe("changed_since_plan");
        expect(await read(env, b)).toEqual(bytes("B"));
      }
    },
  },
  {
    name: "removing a non-empty directory is refused and removes nothing",
    applies: (options) => has(options, "remove") && has(options, "mkdir") && has(options, "write"),
    async run(env) {
      const dir = at(env.root, "full");
      await env.provider.mkdir(dir, signal());
      await put(env, at(dir, "inner.txt"), "x");
      await failure(env.provider.remove(dir, { kind: "dir" }, signal()));
      expect((await env.provider.stat(dir, signal()))?.kind).toBe("dir");
      expect(await read(env, at(dir, "inner.txt"))).toEqual(bytes("x"));
    },
  },
  {
    name: "keeps Unicode in NFD form and a 255-byte name exactly",
    applies: (options) => has(options, "write") && has(options, "list"),
    async run(env) {
      const nfd = "é.txt";
      const long = "я".repeat(127) + "a";
      expect(new TextEncoder().encode(long)).toHaveLength(255);
      await put(env, at(env.root, nfd), "1");
      await put(env, at(env.root, long), "2");
      const listed = (await env.provider.list(env.root, { cursor: null, limit: LIST_PAGE_MAX }, signal())).entries
        .map((entry) => ("t" in entry.name ? entry.name.t : ""));
      expect(listed).toContain(nfd);
      expect(listed).toContain(long);
      expect(await read(env, at(env.root, long))).toEqual(bytes("2"));
    },
  },
  {
    name: "a call that is already cancelled is refused as cancelled and sends no new request",
    applies: (options) => has(options, "list"),
    async run(env) {
      const stop = new AbortController();
      stop.abort();
      const before = env.requests?.();
      expect((await failure(env.provider.list(env.root, { cursor: null, limit: 10 }, stop.signal))).code).toBe("cancelled");
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (before !== undefined) expect(env.requests!()).toBe(before);
    },
  },
  {
    name: "a read cancelled in flight sends no further request",
    applies: (options) => has(options, "read") && has(options, "write"),
    async run(env) {
      const path = at(env.root, "slow.bin");
      await put(env, path, "abcdef");
      const stop = new AbortController();
      const pending = env.provider.read(path, 0n, 6, null, stop.signal);
      stop.abort();
      await failure(pending).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const settled = env.requests?.();
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (settled !== undefined) expect(env.requests!()).toBe(settled);
    },
  },
  ...(["write", "mkdir", "rename", "remove"] as const).map((capability): ConformanceCase => ({
    name: `a missing "${capability}" capability is refused as unsupported`,
    applies: (options) => !has(options, capability),
    async run(env) {
      const path = at(env.root, "n");
      const call = capability === "write" ? env.provider.openWrite(path, { tempName: seg(".n.part"), size: "1" }, signal())
        : capability === "mkdir" ? env.provider.mkdir(path, signal())
        : capability === "rename" ? env.provider.rename(path, at(env.root, "m"), { replace: false }, signal())
        : env.provider.remove(path, { kind: "file" }, signal());
      expect((await failure(call)).code).toBe("unsupported");
    },
  })),
  {
    name: "a replacement is atomic, or refused as unsupported/capability_atomicReplace with the target untouched and no temp",
    applies: (options) => has(options, "write"),
    async run(env, options) {
      const target = at(env.root, "replace.txt");
      await put(env, target, "old");
      const before = await env.provider.stat(target, signal());
      const tempName = seg(".conformance-replace.part");
      const session = await env.provider.openWrite(target, { tempName, size: "3" }, signal());
      await session.write(0n, bytes("new"), signal());
      const learned = env.provider.capabilitiesPending?.has("atomicReplace") ?? false;
      if (!has(options, "atomicReplace") && !learned) {
        // Certainly absent: the core refuses before any write. A provider still must not replace silently.
        await session.abort();
        expect(await read(env, target)).toEqual(bytes("old"));
        return;
      }
      try {
        await session.commit({ replace: true, expectTarget: fingerprint(before) }, signal());
        expect(await read(env, target)).toEqual(bytes("new"));
      } catch (error) {
        expect(error).toBeInstanceOf(CommanderError);
        expect((error as CommanderError).code).toBe("unsupported");
        expect((error as CommanderError).reason).toBe("capability_atomicReplace");
        expect(await read(env, target)).toEqual(bytes("old"));
        await session.abort();
      }
      if (session.kind === "temp") expect(await env.provider.stat(session.tempPath, signal())).toBeNull();
    },
  },
];

export function runProviderConformance(name: string, make: MakeProvider, options: ConformanceOptions): void {
  describe(`provider conformance: ${name}`, () => {
    let env: ConformanceEnv | null = null;
    beforeEach(async () => {
      env = null;
    });
    afterEach(async () => {
      await env?.close?.();
      env = null;
    });
    for (const conformance of conformanceCases) {
      if (!conformance.applies(options)) continue;
      it(conformance.name, async () => {
        env = await make();
        await conformance.run(env, options);
      });
    }
    if (options.tls) {
      it("a pinned fingerprint that differs → tls_rejected before any credentials or content", async () => {
        {
          const server = await startFakeTlsServer(options.tlsKind ?? "https");
          try {
            env = await make({ server, wrongPin: server.otherPin });
            const refused = await failure(env.provider.stat(env.root, signal()));
            expect(refused.code).toBe("connection_failed");
            expect(refused.reason).toBe("tls_rejected");
            expect(refused.retryable).toBe(false);
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(server.credentials()).toBe(0);
            expect(server.contentBytes()).toBe(0);
          } finally {
            await env?.close?.();
            env = null;
            await server.close();
          }
        }
      });
    }
  });
}
