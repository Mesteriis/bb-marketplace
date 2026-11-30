import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommanderError } from "../../../core/errors.ts";
import type { Capability, Entry } from "../../../core/model.ts";
import { join, type NameSegment, type ResourcePath } from "../../../core/path.ts";
import type { ProbeResult } from "../../../core/connection-profile.ts";
import type { FileProvider, WriteSession } from "../../../core/provider.ts";
import { LIST_PAGE_MAX } from "../../../core/provider.ts";
import { timeVerdict } from "../../../core/proof.ts";
import { fingerprint } from "../../../core/reconcile.ts";
import { startFakeTlsServer, type FakeTlsServer } from "./fake-tls-server.ts";

/**
 * The shared checks every FileProvider passes (S25, ADR 0003). `runProviderConformance` registers them as vitest
 * cases; each case gets a fresh provider from `make`. Network providers also run it against their own Docker stand
 * (`COMMANDER_STAND=<proto>`, tests/stands/README.md): "ready on a mock" does not count.
 */
type ProbeCapabilities = NonNullable<ProbeResult["extensionCapabilities"]>;
export interface ReadOnlyFixture {
  capabilities: ProbeCapabilities;
  directories: readonly { path: ResourcePath; entries: readonly Pick<Entry, "name" | "kind" | "size">[] }[];
  missing: ResourcePath;
  reads: readonly { path: ResourcePath; offset: string; length: number; base64: string }[];
}

export interface ConformanceOptions {
  /** Prepared data, with the same probe, paging, stat and range cases as commander-ext conformance. */
  readOnlyFixture?: ReadOnlyFixture;
  /** The capabilities the provider must declare, exactly (a capability that is learned at runtime is not listed). */
  caps: readonly Capability[];
  caseSensitive: boolean;
  /** The provider speaks TLS with a pinned fingerprint: adds the wrong-pin check against a fake server. */
  tls: boolean;
  /** Which fake server speaks the provider's protocol: S3 and WebDAV "https" (default), FTPS "ftps". */
  tlsKind?: "https" | "ftps";
  /**
   * Cases (by exact name) that the way this run reaches the provider cannot express, each with the reason, e.g. a run
   * through the owner RPC of a live stand, where a plan decides conflicts and removes children first. They are listed
   * as skipped with the reason, covered by the provider's own run on real files, and a name that matches no case is refused.
   */
  unreachable?: Readonly<Record<string, string>>;
  /** The provider declares that a copy keeps the source's time: openWrite's `mtimeNs` shows on the published file. */
  preservesMtime?: boolean;
  /**
   * The provider cannot remove a temporary file safely (WebDAV without a proven conditional DELETE): `abort` leaves it and says so
   * with outcome_unknown. The cases then expect exactly that, and that the temp is still there, instead of a clean removal.
   */
  leavesTemp?: boolean;
  /**
   * A file changed a moment ago has no proven version (Apache serves a weak ETag for a second): a replacement planned from its
   * fingerprint is refused as changed_since_plan, which is the safe answer, instead of replacing it.
   */
  freshVersionUnproven?: boolean;
  /**
   * Also run the full page case: 1005 entries, at most LIST_PAGE_MAX a page. It costs about 1.4 s of CPU alone on the
   * in-memory S3 server (measured 2026-11-29), so the ordinary suite pages with a small limit and the full case runs in
   * the heavy project (provider-listing-full.test.ts) and on the Docker stands.
   */
  fullListing?: boolean;
  /**
   * False for a provider that never removes a directory (WebDAV: DELETE of a collection is recursive, so it refuses before
   * any request). The cases that remove an emptied directory then do not apply.
   */
  removesDirectories?: boolean;
}

export interface ConformanceEnv {
  provider: FileProvider;
  probe?(signal: AbortSignal): Promise<ProbeCapabilities>;
  /** An empty directory the case may fill. */
  root: ResourcePath;
  /** Requests the provider has started so far, counted when a call begins (before any gate). */
  requests(): number;
  /**
   * Holds the next request at the transport until the returned function releases it, so a case can cancel while a
   * request is really in flight. The held request counts as started.
   */
  gate: { hold(): () => void };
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

/** Ends a session: a clean removal, or for a provider that leaves its temp, the refusal that says so. Returns whether the temp is gone. */
async function endSession(env: ConformanceEnv, session: WriteSession, options: ConformanceOptions): Promise<boolean> {
  if (options.leavesTemp !== true) {
    await session.abort();
    return true;
  }
  expect((await failure(session.abort())).code).toBe("outcome_unknown");
  // "Left" means left: the temp is still on the server (a provider that claims to leave it but removes it is not the one declared).
  if (session.kind === "temp") expect(await env.provider.stat(session.tempPath, signal())).not.toBeNull();
  return false;
}

/** Fills the root with `total` directories, then pages through it with `limit`: each page within the limit, every entry once. */
async function pagesExactlyOnce(env: ConformanceEnv, total: number, limit: number, minPages: number): Promise<void> {
  for (let index = 0; index < total; index++) await env.provider.mkdir(at(env.root, `d${String(index).padStart(4, "0")}`), signal());
  const names: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page: { entries: Entry[]; cursor: string | null } = await env.provider.list(env.root, { cursor, limit }, signal());
    expect(page.entries.length).toBeLessThanOrEqual(limit);
    for (const entry of page.entries) names.push("t" in entry.name ? entry.name.t : entry.name.b);
    cursor = page.cursor;
    pages++;
    expect(pages).toBeLessThan(Math.ceil(total / limit) + 5);
  } while (cursor !== null);
  expect(pages).toBeGreaterThanOrEqual(minPages);
  expect(names).toHaveLength(total);
  expect(new Set(names).size).toBe(total);
}

/** The full page case (option fullListing): heavy, see ConformanceOptions.fullListing. */
const fullListingCase: ConformanceCase = {
  name: "lists page by page: at most 1000 entries a page, a cursor, every entry exactly once",
  applies: (options) => has(options, "list") && has(options, "mkdir") && options.fullListing === true,
  async run(env) {
    await pagesExactlyOnce(env, LIST_PAGE_MAX + 5, LIST_PAGE_MAX, 2);
  },
};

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
    name: "lists page by page with a small limit: at most the limit a page, a cursor, every entry exactly once",
    applies: (options) => has(options, "list") && has(options, "mkdir"),
    async run(env) {
      await pagesExactlyOnce(env, 11, 4, 3);
    },
  },
  fullListingCase,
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
    async run(env, options) {
      const target = at(env.root, "x.bin");
      const tempName = seg(".conformance-exclusive.part");
      const first = await env.provider.openWrite(target, { tempName, size: "3" }, signal());
      if (first.kind === "direct") {
        await first.abort();
        return;
      }
      let gone = true;
      try {
        expect((await failure(env.provider.openWrite(target, { tempName, size: "3" }, signal()))).code).toBe("already_exists");
      } finally {
        gone = await endSession(env, first, options);
      }
      if (gone) expect(await env.provider.stat(first.tempPath, signal())).toBeNull();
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
    async run(env, options) {
      const dir = at(env.root, "full");
      await env.provider.mkdir(dir, signal());
      await put(env, at(dir, "inner.txt"), "x");
      const refused = await failure(env.provider.remove(dir, { kind: "dir" }, signal()));
      // Task 3c: a provider that removes directories says why with the one reason the runner turns into a conflict.
      if (options.removesDirectories !== false) {
        expect({ code: refused.code, reason: refused.reason }).toEqual({ code: "is_a_directory", reason: "not_empty" });
      }
      expect((await env.provider.stat(dir, signal()))?.kind).toBe("dir");
      expect(await read(env, at(dir, "inner.txt"))).toEqual(bytes("x"));
    },
  },
  {
    // Task 3c: the runner removes a directory after its planned children, with the fingerprint it sees right then.
    name: "a directory emptied by removing its child is removed with its current fingerprint",
    applies: (options) => has(options, "remove") && has(options, "mkdir") && has(options, "write") && has(options, "stat")
      && options.removesDirectories !== false,
    async run(env) {
      const dir = at(env.root, "emptied");
      await env.provider.mkdir(dir, signal());
      await put(env, at(dir, "child.txt"), "x");
      await env.provider.remove(at(dir, "child.txt"), { kind: "file" }, signal());
      const now = await env.provider.stat(dir, signal());
      expect(now?.kind).toBe("dir");
      await env.provider.remove(dir, { kind: "dir", expect: { size: now!.size, mtimeNs: now!.mtimeNs } }, signal());
      expect(await env.provider.stat(dir, signal())).toBeNull();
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
    name: "after a cancel every further call is refused as cancelled and no request is sent",
    applies: (options) => has(options, "list") && has(options, "stat") && has(options, "read") && has(options, "write"),
    async run(env) {
      const path = at(env.root, "c.bin");
      await put(env, path, "abc");
      const stop = new AbortController();
      // The signal is live: the call goes through.
      expect((await env.provider.list(env.root, { cursor: null, limit: 10 }, stop.signal)).entries).toHaveLength(1);
      stop.abort();
      const frozen = env.requests();
      for (const call of [
        () => env.provider.list(env.root, { cursor: null, limit: 10 }, stop.signal),
        () => env.provider.stat(path, stop.signal),
        () => env.provider.read(path, 0n, 3, null, stop.signal),
      ]) {
        expect((await failure(call())).code).toBe("cancelled");
      }
      expect(env.requests()).toBe(frozen);
    },
  },
  {
    name: "a read cancelled while its request is held in flight sends no further request: the count is exactly the same after it settles",
    applies: (options) => has(options, "read") && has(options, "write"),
    async run(env) {
      const path = at(env.root, "slow.bin");
      await put(env, path, "abcdef");
      const stop = new AbortController();
      const release = env.gate.hold();
      const pending = env.provider.read(path, 0n, 6, null, stop.signal);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const atCancel = env.requests();
      expect(atCancel).toBeGreaterThan(0);
      stop.abort();
      release();
      // Exactly one of two outcomes is acceptable, and neither is swallowed: the read had finished anyway (the right
      // bytes) or it was cancelled (cancelled). Any other error fails the case.
      const outcome = await pending.then((value) => ({ value }), (error: unknown) => ({ error }));
      if ("error" in outcome) {
        expect(outcome.error).toBeInstanceOf(CommanderError);
        expect((outcome.error as CommanderError).code).toBe("cancelled");
      } else {
        expect(outcome.value).toEqual(bytes("abcdef"));
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(env.requests()).toBe(atCancel);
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
      const session = await env.provider.openWrite(target, { tempName: seg(".conformance-replace.part"), size: "3" }, signal());
      await session.write(0n, bytes("new"), signal());
      const mayReplace = has(options, "atomicReplace") || (env.provider.capabilitiesPending?.has("atomicReplace") ?? false);
      let gone = true;
      try {
        // The plan here is the observation itself, so its version (when the provider has one) is the proof against the plan.
        await session.commit({ replace: true, expectTarget: fingerprint(before), expectTargetProof: before?.version === undefined ? "none" : "version" }, signal());
        // A provider that certainly lacks atomicReplace must not replace at all.
        expect(mayReplace).toBe(true);
        expect(await read(env, target)).toEqual(bytes("new"));
      } catch (error) {
        if (!(error instanceof CommanderError)) throw error;
        if (options.freshVersionUnproven === true && error.code === "changed_since_plan") {
          expect(await read(env, target)).toEqual(bytes("old"));
          gone = await endSession(env, session, options);
          if (session.kind === "temp" && gone) expect(await env.provider.stat(session.tempPath, signal())).toBeNull();
          return;
        }
        expect(error.code).toBe("unsupported");
        expect(error.reason).toBe("capability_atomicReplace");
        expect(await read(env, target)).toEqual(bytes("old"));
        gone = await endSession(env, session, options);
      }
      if (session.kind === "temp" && gone) expect(await env.provider.stat(session.tempPath, signal())).toBeNull();
    },
  },
  {
    name: "a provider that keeps the time publishes the source's time, within its own precision",
    applies: (options) => options.preservesMtime === true && has(options, "write"),
    async run(env) {
      // 1700000000.5 s is exact in a double: a provider that sets times through a floating-point API loses nothing here.
      const sourceTime = "1700000000500000000";
      const path = at(env.root, "kept-time.txt");
      const session = await env.provider.openWrite(path, { tempName: seg(".conformance-time.part"), size: "3", mtimeNs: sourceTime }, signal());
      await session.write(0n, bytes("abc"), signal());
      await session.commit({ replace: false, expectTarget: null }, signal());
      const entry = await env.provider.stat(path, signal());
      expect(entry?.mtimeNs).not.toBeNull();
      expect(timeVerdict(entry!, { mtimeNs: sourceTime, mtimePrecision: entry!.mtimePrecision })).toBe("equal");
    },
  },
  {
    name: "a changed target is never overwritten silently: commit with a stale expectTarget is refused and the target stays",
    applies: (options) => has(options, "write") && has(options, "atomicReplace"),
    async run(env, options) {
      const target = at(env.root, "stale.txt");
      await put(env, target, "old");
      const stale = { size: "99", mtimeNs: "1" };
      const session = await env.provider.openWrite(target, { tempName: seg(".conformance-stale.part"), size: "3" }, signal());
      await session.write(0n, bytes("new"), signal());
      const refused = await failure(session.commit({ replace: true, expectTarget: stale }, signal()));
      expect(["changed_since_plan", "unsupported"]).toContain(refused.code);
      expect(await read(env, target)).toEqual(bytes("old"));
      const gone = await endSession(env, session, options);
      if (session.kind === "temp" && gone) expect(await env.provider.stat(session.tempPath, signal())).toBeNull();
    },
  },
];

const identity = ({ name, kind, size }: Entry) => ({ name, kind, size });

function readOnlyCases(fixture: ReadOnlyFixture): ConformanceCase[] {
  const tests: [string, ConformanceCase["run"]][] = [
    ["probe capabilities", async ({ probe }) => {
      if (!probe) throw new Error("A read-only run needs the provider's probe");
      expect(await probe(signal())).toEqual(fixture.capabilities);
    }],
    ["lists fixture pages and advances the cursor", async ({ provider }) => {
      for (const directory of fixture.directories) {
        const remaining = new Map(directory.entries.map((entry) => [JSON.stringify(entry.name), entry]));
        expect(remaining.size).toBe(directory.entries.length);
        const cursors = new Set<string>();
        let cursor: string | null = null;
        do {
          const page = await provider.list(directory.path, { cursor, limit: 1 }, signal());
          expect(page.entries.length).toBeLessThanOrEqual(1);
          for (const entry of page.entries) {
            const key = JSON.stringify(entry.name);
            expect(identity(entry)).toEqual(remaining.get(key));
            remaining.delete(key);
          }
          cursor = page.cursor;
          if (cursor !== null) {
            expect(page.entries.length).toBe(1);
            expect(cursors.has(cursor)).toBe(false);
            cursors.add(cursor);
          }
        } while (cursor !== null);
        expect(remaining.size).toBe(0);
      }
    }],
    ["stats fixture entries and missing paths", async ({ provider }) => {
      for (const { path, entries } of fixture.directories) {
        for (const expected of entries) {
          const entry = await provider.stat(join(path, expected.name), signal());
          expect(entry && identity(entry)).toEqual(expected);
        }
      }
      expect(await provider.stat(fixture.missing, signal())).toBeNull();
    }],
    ["reads fixture byte ranges", async ({ provider }) => {
      for (const { path, offset, length, base64 } of fixture.reads) {
        const result = await provider.read(path, BigInt(offset), length, null, signal());
        expect(Buffer.from(result).toString("base64")).toBe(base64);
      }
    }],
  ];
  return tests.map(([name, run]) => ({ name, run, applies: () => true }));
}

/** The cases that apply, split into those that run and those the options declare unreachable. */
export function planConformance(options: ConformanceOptions): { run: ConformanceCase[]; unreachable: { name: string; reason: string }[] } {
  const cases = options.readOnlyFixture ? readOnlyCases(options.readOnlyFixture) : conformanceCases;
  const known = new Set(cases.map(({ name }) => name));
  for (const name of Object.keys(options.unreachable ?? {})) {
    if (!known.has(name)) throw new Error(`unreachable names no conformance case: ${name}`);
  }
  const run: ConformanceCase[] = [];
  const unreachable: { name: string; reason: string }[] = [];
  for (const conformance of cases) {
    if (!conformance.applies(options)) continue;
    const reason = options.unreachable?.[conformance.name];
    if (reason === undefined) run.push(conformance);
    else unreachable.push({ name: conformance.name, reason });
  }
  return { run, unreachable };
}

export function runProviderConformance(name: string, make: MakeProvider, options: ConformanceOptions): void {
  const plan = planConformance(options);
  describe(`provider conformance: ${name}`, () => {
    let env: ConformanceEnv | null = null;
    beforeEach(async () => {
      env = null;
    });
    afterEach(async () => {
      await env?.close?.();
      env = null;
    });
    for (const { name: skipped, reason } of plan.unreachable) it.skip(`${skipped} [MOCK-ONLY: ${reason}]`, () => {});
    for (const conformance of plan.run) {
      it(conformance.name, async () => {
        env = await make();
        await conformance.run(env, options);
      });
    }
    if (options.tls && !options.readOnlyFixture) {
      it("a pinned fingerprint that differs → tls_rejected before any credentials or content", async () => {
        {
          const server = await startFakeTlsServer(options.tlsKind ?? "https");
          try {
            const tlsEnv = await make({ server, wrongPin: server.otherPin });
            env = tlsEnv;
            const refusals = [
              () => tlsEnv.provider.stat(tlsEnv.root, signal()),
              () => tlsEnv.provider.list(tlsEnv.root, { cursor: null, limit: 10 }, signal()),
              () => tlsEnv.provider.mkdir(at(tlsEnv.root, "tls-dir"), signal()),
              async () => {
                // The write path: nothing is opened, written or committed before the pin is verified.
                const session = await tlsEnv.provider.openWrite(at(tlsEnv.root, "tls.bin"), { tempName: seg(".tls.part"), size: "3" }, signal());
                await session.write(0n, bytes("abc"), signal());
                return session.commit({ replace: false, expectTarget: null }, signal());
              },
            ];
            for (const call of refusals) {
              const refused = await failure(call());
              expect(refused.code).toBe("connection_failed");
              expect(refused.reason).toBe("tls_rejected");
              expect(refused.retryable).toBe(false);
            }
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

/**
 * Only the full 1005-entry paging case, for the heavy project (provider-listing-full.test.ts): the ordinary suite pages
 * with a small limit, so the costly case runs once a provider, one file at a time.
 */
export function runFullListing(name: string, make: MakeProvider): void {
  describe(`provider conformance, full paging: ${name}`, () => {
    let env: ConformanceEnv | null = null;
    afterEach(async () => {
      await env?.close?.();
      env = null;
    });
    it(fullListingCase.name, async () => {
      env = await make();
      await fullListingCase.run(env, { caps: ["list", "mkdir"], caseSensitive: true, tls: false, fullListing: true });
    });
  });
}
