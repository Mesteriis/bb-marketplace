// The owner's decision B for WebDAV: where the probe did not prove every guarantee a write is refused, and only the owner's
// checkWindowConsent allows it (a documented window, no conditions sent). With the proof, conditions are sent and no window exists.
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";
import { parsePosix, type NameSegment } from "../../core/path.ts";
import { fingerprint } from "../../core/reconcile.ts";
import { startFakeDav, type FakeDav, type FakeDavOptions } from "./testing/fake-webdav-server.ts";
import { ATOMIC, WINDOW, davProfile, makeDavProvider } from "./testing/webdav-kit.ts";
import { createWebdavEndpointProvider } from "./webdav-endpoint.ts";

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const seg = (name: string): NameSegment => ({ t: name });
const at = (...names: string[]) => parsePosix("/" + names.join("/"));
const UUID = "5b568675-f842-4a96-83e0-78ae53d96024";
const open: { close(): Promise<void> }[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((item) => item.close())); });

async function dav(options: FakeDavOptions = {}): Promise<FakeDav> {
  const fake = await startFakeDav({ deadProperties: true, ocMtime: true, ...options });
  open.push(fake);
  return fake;
}
async function failure(promise: Promise<unknown>): Promise<CommanderError> {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(CommanderError); return error as CommanderError; }
  throw new Error("expected a refusal");
}
/** The provider of a stored profile: what the profile's probe and consent allow, exactly as the server builds it. */
async function endpointFor(fake: FakeDav, over: { probe?: Record<string, unknown> | null; consent?: boolean }) {
  const base = await davProfile(fake.port, { probe: over.probe === undefined ? null : over.probe as never, consent: over.consent ?? false });
  const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as Extract<ConnectionProfile, { protocol: "webdav" }>;
  const provider = createWebdavEndpointProvider({
    id: "webdav:" + UUID, uuid: UUID, profile, profiles: { profile: () => profile, secret: async () => ({ password: fake.password }) },
  });
  open.push({ close: async () => provider.close() });
  return provider;
}
const GO_PROBE = { atomicCreate: false, atomicReplace: false };
const FULL_PROBE = { atomicCreate: true, atomicReplace: true, atomicDelete: true };

describe("without a proven guarantee a write is refused until the owner consents", () => {
  it("no consent, a probe that did not prove the create: write, mkdir and rename are unsupported/capability_write before the first request", async () => {
    const fake = await dav();
    const provider = await endpointFor(fake, { probe: GO_PROBE });
    expect([...provider.capabilities].sort()).toEqual(["list", "read", "seek", "stat"]);
    for (const call of [
      () => provider.openWrite(at("a.bin"), { tempName: seg(".a.part"), size: "1" }, signal()),
      () => provider.mkdir(at("d"), signal()),
      () => provider.rename(at("a"), at("b"), { replace: false }, signal()),
    ]) {
      const refused = await failure(call());
      expect([refused.code, refused.reason?.startsWith("capability_")]).toEqual(["unsupported", true]);
    }
    expect(fake.log).toHaveLength(0);
    expect(fake.credentials()).toBe(0);
  });

  it("no probe at all is the same: nothing is written", async () => {
    const fake = await dav();
    const provider = await endpointFor(fake, { probe: null });
    expect((await failure(provider.openWrite(at("a.bin"), { tempName: seg(".a.part"), size: "1" }, signal()))).reason).toBe("capability_write");
    expect(fake.log).toHaveLength(0);
  });

  it("with the owner's consent the write is allowed, and it sends no condition at all: the window is documented, not hidden", async () => {
    const fake = await dav({ conditions: "always412", ifNoneMatch: "ignore" });
    const provider = await endpointFor(fake, { probe: GO_PROBE, consent: true });
    expect(provider.capabilities.has("write")).toBe(true);
    expect(provider.capabilities.has("atomicReplace")).toBe(false);
    const session = await provider.openWrite(at("w.bin"), { tempName: seg(".w.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    expect(fake.read("/w.bin")?.toString()).toBe("abc");
    const writes = fake.log.filter((entry) => ["PUT", "MOVE"].includes(entry.method) && !entry.path.startsWith("/.commander-stage-") && !(entry.method === "MOVE" && entry.headers.destination?.endsWith("/.w.part")));
    expect(writes.map((entry) => entry.method)).toEqual(["PUT", "MOVE"]);
    expect(writes.every((entry) => entry.headers.if === undefined)).toBe(true);
  });

  it("with the full proof the content PUT and the MOVE carry the versions: the PUT the temp's reservation, the MOVE the temp's own", async () => {
    const fake = await dav();
    const provider = await endpointFor(fake, { probe: FULL_PROBE });
    const session = await provider.openWrite(at("p.bin"), { tempName: seg(".p.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    const put = fake.log.filter((entry) => entry.method === "PUT" && entry.path === "/.p.part").at(-1)!;
    expect(put.headers.if).toMatch(/^<https:\/\/127\.0\.0\.1:\d+\/\.p\.part> \(\[".+"\]\)$/);
    const move = fake.log.filter((entry) => entry.method === "MOVE" && entry.headers.destination?.endsWith("/p.bin")).at(-1)!;
    expect(move.headers.if).toMatch(/^<https:\/\/127\.0\.0\.1:\d+\/\.p\.part> \(\[".+"\]\)$/);
  });

  it("the content PUT of the atomic mode does not replace a reservation another writer took over: nothing of ours is written over it", async () => {
    const fake = await dav();
    let armed = true;
    const provider = makeDavProvider(fake, { access: ATOMIC, hooks: { beforeRequest: ({ method, path }) => { if (armed && method === "PUT" && path === "/.q.part") { armed = false; fake.write("/.q.part", "FOREIGN"); } } } });
    open.push({ close: async () => provider.close() });
    const session = await provider.openWrite(at("q.bin"), { tempName: seg(".q.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("changed_since_plan");
    expect(fake.read("/.q.part")?.toString()).toBe("FOREIGN");
    expect(fake.exists("/q.bin")).toBe(false);
  });

  it("a MOVE of the atomic mode is conditional on the source: a temp replaced after the last look is not published", async () => {
    const fake = await dav();
    const provider = makeDavProvider(fake, {
      access: ATOMIC, hooks: { beforeRequest: ({ method, path }) => { if (method === "MOVE" && path === "/.r.part") fake.write("/.r.part", "FOREIGN"); } },
    });
    open.push({ close: async () => provider.close() });
    const session = await provider.openWrite(at("r.bin"), { tempName: seg(".r.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    const refused = await failure(session.commit({ replace: false, expectTarget: null }, signal()));
    expect(["already_exists", "changed_since_plan", "outcome_unknown"]).toContain(refused.code);
    expect(fake.exists("/r.bin")).toBe(false);
    expect(fake.read("/.r.part")?.toString()).toBe("FOREIGN");
  });

  it("a rename in the atomic mode carries the source's version; in the window mode it carries none", async () => {
    const fake = await dav();
    fake.write("/a.txt", "A");
    const atomic = makeDavProvider(fake, { access: ATOMIC });
    open.push({ close: async () => atomic.close() });
    await atomic.rename(at("a.txt"), at("b.txt"), { replace: false, expectTarget: "absent" }, signal());
    expect(fake.log.filter((entry) => entry.method === "MOVE").at(-1)!.headers.if).toMatch(/^<https:\/\/127\.0\.0\.1:\d+\/a\.txt> \(\[".+"\]\)$/);
    const windowed = makeDavProvider(fake, { access: WINDOW });
    open.push({ close: async () => windowed.close() });
    await windowed.rename(at("b.txt"), at("c.txt"), { replace: false, expectTarget: "absent" }, signal());
    expect(fake.log.filter((entry) => entry.method === "MOVE").at(-1)!.headers.if).toBeUndefined();
  });
});

describe("a file is never removed without a proven conditional DELETE, whatever its name", () => {
  it("a temporary file of this plugin is refused too, before any request", async () => {
    const fake = await dav();
    const provider = makeDavProvider(fake, { access: WINDOW });
    fake.write("/.commander-123e4567-e89b-42d3-a456-426614174000-0.part", "x");
    const refused = await failure(provider.remove(at(".commander-123e4567-e89b-42d3-a456-426614174000-0.part"), { kind: "file" }, signal()));
    expect([refused.code, refused.reason]).toEqual(["unsupported", "capability_remove"]);
    expect(fake.log).toHaveLength(0);
  });
});

describe("a weak ETag proves no bytes", () => {
  it("a temp on a server with weak tags is proven by its content: another writer's file of the same size is not published", async () => {
    const fake = await dav({ weakEtag: true });
    const provider = makeDavProvider(fake, { access: WINDOW });
    const session = await provider.openWrite(at("w.bin"), { tempName: seg(".w.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    for (let attempt = 0; attempt < 100 && fake.read("/.w.part")?.toString() !== "abc"; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
    fake.write("/.w.part", "xyz");
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
    expect(fake.exists("/w.bin")).toBe(false);
  });

  it("the same weak tag twice is not proof (weak equals nothing): the content is read back and compared", async () => {
    const fake = await dav({ weakEtag: true });
    const provider = makeDavProvider(fake, { access: WINDOW });
    const session = await provider.openWrite(at("v.bin"), { tempName: seg(".v.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    expect(fake.log.filter((entry) => entry.method === "GET" && entry.path === "/.v.part").length).toBeGreaterThan(0);
    expect(fake.read("/v.bin")?.toString()).toBe("abc");
  });

  it("an answer to a ranged read that carries a weak spelling of the planned strong tag is not the planned version", async () => {
    const fake = await dav({ weakEtag: true });
    fake.write("/s.txt", "abcdef");
    const provider = makeDavProvider(fake, { access: WINDOW });
    const entry = (await provider.stat(at("s.txt"), signal()))!;
    // The strong spelling of the very tag the server serves (weak): the same opaque value, but a weak answer proves nothing.
    const planned = { ...fingerprint(entry)!, version: fake.etag("/s.txt")!.replace(/^W\//, "") };
    expect(planned.version.startsWith("W/")).toBe(false);
    expect((await failure(provider.read(at("s.txt"), 0n, 3, planned, signal()))).code).toBe("changed_since_plan");
  });
});
