// Round 2 of the S28 review: a condition goes only by a STRONG ETag taken from the very answer that proved the object ours.
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";
import { parsePosix, type NameSegment } from "../../core/path.ts";
import { startFakeDav, type FakeDav, type FakeDavOptions } from "./testing/fake-webdav-server.ts";
import { ATOMIC, WINDOW, davProfile, makeDavProvider } from "./testing/webdav-kit.ts";
import { createWebdavChecker } from "./webdav-probe.ts";

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const seg = (name: string): NameSegment => ({ t: name });
const at = (...names: string[]) => parsePosix("/" + names.join("/"));
const KEY = ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c";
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
async function settled(fake: FakeDav, path: string, text: string) {
  for (let attempt = 0; attempt < 100 && fake.read(path)?.toString() !== text; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fake.read(path)?.toString()).toBe(text);
}

describe("1: the version of the reservation comes only from the answer that shows the session's secret", () => {
  it("a reservation another writer replaced before the proof: no PUT is sent over it, whatever its tag", async () => {
    const fake = await dav();
    let armed = true;
    const provider = providerOn(fake, { access: ATOMIC, hooks: { beforeRequest: ({ method, path }) => { if (armed && method === "PROPFIND" && path === "/.a.part") { armed = false; fake.write("/.a.part", "FOREIGN"); } } } });
    const session = await provider.openWrite(at("a.bin"), { tempName: seg(".a.part"), size: "3" }, signal());
    expect((await failure(session.write(0n, bytes("abc"), signal()))).code).toBe("changed_since_plan");
    expect(fake.read("/.a.part")?.toString()).toBe("FOREIGN");
    expect(fake.log.filter((entry) => entry.method === "PUT" && entry.path === "/.a.part")).toHaveLength(0);
  });

  it("a server that keeps no dead property cannot prove a reservation: the atomic mode sends no reservation MOVE and names the staging file", async () => {
    const fake = await dav({ deadProperties: false });
    const provider = providerOn(fake, { access: ATOMIC });
    const refused = await failure(provider.openWrite(at("b.bin"), { tempName: seg(".b.part"), size: "3" }, signal()));
    expect(refused.code).toBe("outcome_unknown");
    expect(refused.message).toMatch(/^The staging file \/\.commander-stage-[0-9a-f-]{36} was left/);
    expect(fake.log.filter((entry) => entry.method === "MOVE")).toHaveLength(0);
    expect(fake.list().filter((path) => path.startsWith("/.commander-stage-"))).toHaveLength(1);
    expect(fake.exists("/.b.part")).toBe(false);
  });
});

describe("2: an empty file is no proof", () => {
  it("an empty file of another writer at the temp name, without the secret, is left by the abort", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    const session = await provider.openWrite(at("c.bin"), { tempName: seg(".c.part"), size: "3" }, signal());
    fake.replaceWithEmpty("/.c.part");
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(fake.exists("/.c.part")).toBe(true);
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toHaveLength(0);
  });

  it("the reservation itself (empty, with the secret) is removed by the abort, by its strong tag", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    const session = await provider.openWrite(at("d.bin"), { tempName: seg(".d.part"), size: "3" }, signal());
    await session.abort();
    expect(fake.exists("/.d.part")).toBe(false);
    expect(fake.log.filter((entry) => entry.method === "DELETE").every((entry) => /\(\[".+"\]\)/.test(entry.headers.if ?? ""))).toBe(true);
  });

  it("an empty file is copied in the atomic mode, and one swapped for another writer's empty file is not published", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    const good = await provider.openWrite(at("e.bin"), { tempName: seg(".e.part"), size: "0" }, signal());
    await good.commit({ replace: false, expectTarget: null }, signal());
    expect(fake.read("/e.bin")?.length).toBe(0);
    let armed = true;
    const swapping = providerOn(fake, { access: ATOMIC, hooks: { beforeRequest: ({ method, path }) => { if (armed && method === "MOVE" && path === "/.f.part") { armed = false; fake.replaceWithEmpty("/.f.part"); } } } });
    const bad = await swapping.openWrite(at("f.bin"), { tempName: seg(".f.part"), size: "0" }, signal());
    expect(["changed_since_plan", "already_exists"]).toContain((await failure(bad.commit({ replace: false, expectTarget: null }, signal()))).code);
    expect(fake.exists("/f.bin")).toBe(false);
  });
});

describe("3: a tag is taken from the same answer as the proof, and only a strong one", () => {
  it("a server whose PUT answer has no ETag: the proof is a GET whose body hashes right, and another writer's same-size file is not published", async () => {
    const fake = await dav({ putEtag: false });
    const provider = providerOn(fake, { access: ATOMIC });
    const good = await provider.openWrite(at("g.bin"), { tempName: seg(".g.part"), size: "3" }, signal());
    await good.write(0n, bytes("abc"), signal());
    await good.commit({ replace: false, expectTarget: null }, signal());
    expect(fake.read("/g.bin")?.toString()).toBe("abc");
    const bad = await provider.openWrite(at("h.bin"), { tempName: seg(".h.part"), size: "3" }, signal());
    await bad.write(0n, bytes("abc"), signal());
    await settled(fake, "/.h.part", "abc");
    fake.write("/.h.part", "xyz");
    expect((await failure(bad.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
    expect(fake.exists("/h.bin")).toBe(false);
  });

  it("a file swapped between the proof and the MOVE is not published: the MOVE names the tag of the answer that proved it", async () => {
    const fake = await dav({ putEtag: false });
    let armed = true;
    const provider = providerOn(fake, { access: ATOMIC, hooks: { beforeRequest: ({ method, path }) => { if (armed && method === "MOVE" && path === "/.i.part") { armed = false; fake.write("/.i.part", "xyz"); } } } });
    const session = await provider.openWrite(at("i.bin"), { tempName: seg(".i.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("changed_since_plan");
    expect(fake.exists("/i.bin")).toBe(false);
    expect(fake.read("/.i.part")?.toString()).toBe("xyz");
    const move = fake.log.filter((entry) => entry.method === "MOVE" && entry.path === "/.i.part").at(-1)!;
    expect(move.headers.if).toMatch(/\(\[".+"\]\)/);
  });

  it("a weak tag never authorizes a DELETE: the temp is proven by its content, the tag is weak, so it stays", async () => {
    const fake = await dav({ weakEtag: true, putEtag: false });
    const provider = providerOn(fake, { access: { ...WINDOW, conditionalDelete: true } });
    const session = await provider.openWrite(at("j.bin"), { tempName: seg(".j.part"), size: "3" }, signal());
    await session.write(0n, bytes("abc"), signal());
    await settled(fake, "/.j.part", "abc");
    const left = await failure(session.abort());
    expect(left.code).toBe("outcome_unknown");
    expect(fake.exists("/.j.part")).toBe(true);
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toHaveLength(0);
  });
});

describe("4: the probe deletes a file only if it is still the one it read", () => {
  it("a file that takes the probe's name after the stale DELETE was refused is not deleted", async () => {
    const fake = await startFakeDav({ deadProperties: true, ocMtime: true });
    open.push(fake);
    const base = await davProfile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    let staleDone = false;
    let swapped = false;
    const checker = createWebdavChecker({ hooks: {
      afterResponse: ({ method, path }) => { if (method === "DELETE" && path === "/" + KEY) staleDone = true; },
      beforeRequest: ({ method, path }) => { if (staleDone && !swapped && method === "GET" && path === "/" + KEY) { swapped = true; fake.write("/" + KEY, "FOREIGN-BYTES"); } },
    } });
    const outcome = await checker.probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() });
    expect(outcome.observed).toMatchObject({ atomicDelete: false });
    expect(fake.read("/" + KEY)?.toString()).toBe("FOREIGN-BYTES");
    // One DELETE of the probe's name only: the stale one.
    expect(fake.log.filter((entry) => entry.method === "DELETE" && entry.path === "/" + KEY)).toHaveLength(1);
  });

  it("no atomic create without a dead property that round-trips: a server that refuses PROPPATCH is a check-window server", async () => {
    const fake = await dav({ deadProperties: false });
    const base = await davProfile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    const outcome = await createWebdavChecker().probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() });
    expect(outcome.steps.find((step) => step.id === "property_secret")?.ok).toBe(false);
    expect(outcome.observed).toMatchObject({ atomicCreate: false });
  });
});

describe("5: an atomic rename of a file needs its strong tag", () => {
  it("a file with a weak tag is refused before any MOVE; a collection is renamed without a condition", async () => {
    const fake = await dav({ weakEtag: true });
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/f.txt", "x");
    const refused = await failure(provider.rename(at("f.txt"), at("g.txt"), { replace: false, expectTarget: "absent" }, signal()));
    expect([refused.code, refused.reason]).toEqual(["unsupported", "capability_write"]);
    expect(fake.log.filter((entry) => entry.method === "MOVE")).toHaveLength(0);
    await provider.mkdir(at("dir"), signal());
    await provider.rename(at("dir"), at("dir2"), { replace: false, expectTarget: "absent" }, signal());
    expect(fake.exists("/dir2")).toBe(true);
    expect(fake.log.filter((entry) => entry.method === "MOVE").at(-1)!.headers.if).toBeUndefined();
  });
});
