// Review repairs of S28 (items 1–10): races that must not lose a foreign file, versions that prove identity, hostile answers.
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";
import { identityProven } from "../../core/proof.ts";
import { fingerprint } from "../../core/reconcile.ts";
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
/** A session whose bytes the server has really taken (the PUT is applied some moments after the client's write returns). */
async function ready(provider: ReturnType<typeof providerOn>, fake: FakeDav, target: string, text: string, tempName: string) {
  const session = await provider.openWrite(at(target), { tempName: seg(tempName), size: String(bytes(text).length) }, signal());
  await session.write(0n, bytes(text), signal());
  for (let attempt = 0; attempt < 100 && fake.read("/" + tempName)?.toString() !== text; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fake.read("/" + tempName)?.toString()).toBe(text);
  return session;
}

describe("1: a temp name is reserved atomically; a file that appears between the look and the create is never overwritten", () => {
  it("the foreign file at the temp name survives: already_exists, bytes intact, no staging file left", async () => {
    const fake = await dav();
    let armed = true;
    const provider = providerOn(fake, { access: ATOMIC, hooks: { beforeRequest: ({ method }) => { if (armed && method === "MOVE") { armed = false; fake.write("/.t.part", "FOREIGN-BYTES"); } } } });
    expect((await failure(provider.openWrite(at("x.bin"), { tempName: seg(".t.part"), size: "3" }, signal()))).code).toBe("already_exists");
    expect(fake.read("/.t.part")?.toString()).toBe("FOREIGN-BYTES");
    expect(fake.list()).toEqual(["/.t.part"]);
  });

  it("a PUT that goes out carries If-None-Match: *, and a server that honours it keeps a foreign file", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    const session = await provider.openWrite(at("y.bin"), { tempName: seg(".y.part"), size: "3" }, signal());
    await session.abort();
    const puts = fake.log.filter((entry) => entry.method === "PUT");
    expect(puts.length).toBeGreaterThan(0);
    expect(puts.every((entry) => entry.headers.ifNoneMatch === "*")).toBe(true);
  });

  it("the probe's first PUT is conditional too: a file that takes the probe's name after the look is not overwritten and not removed", async () => {
    const fake = await dav();
    const base = await davProfile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    let armed = true;
    const checker = createWebdavChecker({ hooks: { beforeRequest: ({ method }) => { if (armed && method === "PUT") { armed = false; fake.write("/" + KEY, "FOREIGN-BYTES"); } } } });
    await expect(checker.probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "already_exists" });
    expect(fake.read("/" + KEY)?.toString()).toBe("FOREIGN-BYTES");
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toHaveLength(0);
  });
});

describe("2: abort removes only the proven version of its own write", () => {
  it("a temp replaced by another writer is left and the abort says it could not prove the file its own", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    const session = await ready(provider, fake, "a.bin", "abc", ".a.part");
    fake.write("/.a.part", "FOREIGN");
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(fake.read("/.a.part")?.toString()).toBe("FOREIGN");
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toHaveLength(0);
  });

  it("a look that fails is not an empty answer: nothing is deleted and the abort is outcome_unknown", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    const session = await ready(provider, fake, "b.bin", "abc", ".b.part");
    // The proof of the temp is a GET: its answer is lost, so nothing is known and nothing is deleted.
    fake.loseNextAnswer("GET");
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toHaveLength(0);
    expect(fake.exists("/.b.part")).toBe(true);
  });

  it("its own untouched temp is removed, and a second abort is quiet", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    const session = await ready(provider, fake, "c.bin", "abc", ".c.part");
    await session.abort();
    await session.abort();
    expect(fake.list()).toEqual([]);
  });
});

describe("3: a file is removed only where the probe proved a conditional DELETE", () => {
  it("without it the capability is absent and the call is refused before any request", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: WINDOW });
    expect(provider.capabilities.has("remove")).toBe(false);
    fake.write("/f.txt", "x");
    const before = fake.log.length;
    const refused = await failure(provider.remove(at("f.txt"), { kind: "file" }, signal()));
    expect([refused.code, refused.reason]).toEqual(["unsupported", "capability_remove"]);
    expect(fake.log.length).toBe(before);
    expect(fake.exists("/f.txt")).toBe(true);
  });

  it("with it the DELETE carries the version: a file swapped for a directory after the look is not removed with its tree", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: { ...ATOMIC, conditionalDelete: true }, hooks: { beforeRequest: ({ method }) => { if (method === "DELETE") fake.swapForDirectory("/g.txt", "inner.txt"); } } });
    expect(provider.capabilities.has("remove")).toBe(true);
    fake.write("/g.txt", "x");
    const planned = fingerprint(await provider.stat(at("g.txt"), signal()))!;
    expect((await failure(provider.remove(at("g.txt"), { kind: "file", expect: planned }, signal()))).code).toBe("changed_since_plan");
    expect(fake.read("/g.txt/inner.txt")?.toString()).toBe("precious");
  });
});

describe("4: the temp is published only if it is the version this write produced", () => {
  it("another writer's temp of the same size is not published, and not removed", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    const session = await ready(provider, fake, "t.bin", "abc", ".t.part");
    fake.write("/.t.part", "xyz");
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
    expect(fake.exists("/t.bin")).toBe(false);
    expect(fake.read("/.t.part")?.toString()).toBe("xyz");
  });

  it("a server without ETags is checked by the SHA-256 of the temp's content", async () => {
    const fake = await dav({ etag: "none" });
    const provider = providerOn(fake, { access: WINDOW });
    const good = await ready(provider, fake, "ok.bin", "abc", ".ok.part");
    await good.commit({ replace: false, expectTarget: null }, signal());
    expect(fake.read("/ok.bin")?.toString()).toBe("abc");
    const bad = await ready(provider, fake, "no.bin", "abc", ".no.part");
    fake.write("/.no.part", "xyz");
    expect((await failure(bad.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
    expect(fake.exists("/no.bin")).toBe(false);
  });
});

describe("5: the time of a copy is bound only to a version that was proven to be ours", () => {
  it("the PROPPATCH carries the version: a temp swapped before it gets no time, and is not published", async () => {
    const fake = await dav();
    let armed = true;
    const provider = providerOn(fake, { access: { ...ATOMIC, keepsTime: true }, hooks: { beforeRequest: ({ method, path }) => { if (armed && method === "PROPPATCH" && path === "/.p.part") { armed = false; fake.write("/.p.part", "FOREIGN"); } } } });
    const session = await provider.openWrite(at("p.bin"), { tempName: seg(".p.part"), size: "3", mtimeNs: "1700000000500000000" }, signal());
    await session.write(0n, bytes("abc"), signal());
    // The temp changed after its proof: the MOVE is conditional on the proven tag, so nothing foreign is published.
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("changed_since_plan");
    expect(fake.read("/.p.part")?.toString()).toBe("FOREIGN");
    expect(fake.exists("/p.bin")).toBe(false);
    const patch = fake.log.find((entry) => entry.method === "PROPPATCH" && entry.path === "/.p.part")!;
    expect(patch.headers.if).toMatch(/^<https:\/\/127\.0\.0\.1:\d+\/\.p\.part> \(\[.+\]\)$/);
  });

  it("a MOVE that gives the file another ETag is not followed by a second PROPPATCH: the time is not re-bound to bytes nobody proved", async () => {
    const fake = await dav({ moveChangesEtag: true });
    const provider = providerOn(fake, { access: { ...ATOMIC, keepsTime: true } });
    const session = await provider.openWrite(at("q.bin"), { tempName: seg(".q.part"), size: "3", mtimeNs: "1700000000500000000" }, signal());
    await session.write(0n, bytes("abc"), signal());
    await session.commit({ replace: false, expectTarget: null }, signal());
    expect(fake.log.filter((entry) => entry.method === "PROPPATCH" && entry.path === "/.q.part").map((entry) => entry.path)).toEqual(["/.q.part"]);
    const entry = (await provider.stat(at("q.bin"), signal()))!;
    expect(entry.mtimePrecision).not.toBe("ns");
  });
});

describe("6: an answer must describe the entry that was asked for", () => {
  it("a stat whose only answer names another host, another name or a normalized name is refused, never taken for the entry", async () => {
    for (const href of ["https://evil.example:8443/a", "/%2E%2E", "/other", "https://127.0.0.1:1/a"]) {
      const fake = await dav({ hrefMap: () => href });
      fake.write("/a", "x");
      const provider = providerOn(fake);
      expect((await failure(provider.stat(at("a"), signal()))).code).toBe("internal");
    }
  });

  it("an NFC name is not answered by its NFD spelling", async () => {
    const nfc = "é.txt";
    const fake = await dav({ hrefMap: (href) => href.replace(encodeURIComponent(nfc), encodeURIComponent("é.txt")) });
    fake.write("/" + nfc, "x");
    const provider = providerOn(fake);
    expect((await failure(provider.stat(at(nfc), signal()))).code).toBe("internal");
  });

  it("a listing with an entry of another host is refused; an entry named .. is not listed", async () => {
    const hostile = await dav({ hrefMap: (href) => href === "/a" ? "https://evil.example:8443/a" : href });
    hostile.write("/a", "x");
    expect((await failure(providerOn(hostile).list(at(), { cursor: null, limit: 10 }, signal()))).code).toBe("internal");
    const dots = await dav({ hrefMap: (href) => href === "/a" ? "/%2E%2E" : href });
    dots.write("/a", "x");
    dots.write("/b", "y");
    const names = (await providerOn(dots).list(at(), { cursor: null, limit: 10 }, signal())).entries.map((entry) => ("t" in entry.name ? entry.name.t : "?"));
    expect(names).toEqual(["b"]);
  });
});

describe("7 and 8: bytes of a name are kept, and the answer is bounded", () => {
  it("'a' and a name that starts with a byte order mark are two names", async () => {
    const fake = await dav();
    fake.write("/a", "1");
    fake.write("/﻿a", "2");
    const names = (await providerOn(fake).list(at(), { cursor: null, limit: 10 }, signal())).entries.map((entry) => ("t" in entry.name ? [...entry.name.t].map((char) => char.codePointAt(0)!.toString(16)).join(" ") : "?"));
    expect(names).toEqual(["61", "feff 61"]);
  });

  it("a PROPFIND answer above 16 MiB is refused as limit_exceeded", async () => {
    const fake = await dav({ padPropfind: 17 * 1024 * 1024 });
    expect((await failure(providerOn(fake).list(at(), { cursor: null, limit: 10 }, signal()))).code).toBe("limit_exceeded");
  });
});

describe("9: a weak ETag is not a proof of identity", () => {
  it("files of a server with weak tags carry no version and no trusted time; a same-size rewrite is not proven the same file", async () => {
    const fake = await dav({ weakEtag: true, deadProperties: false });
    const provider = providerOn(fake, { access: WINDOW });
    fake.write("/w.txt", "aaaa");
    const before = (await provider.stat(at("w.txt"), signal()))!;
    expect(before.version).toBeUndefined();
    expect(before.mtimePrecision).toBe("unknown");
    fake.write("/w.txt", "bbbb");
    const after = (await provider.stat(at("w.txt"), signal()))!;
    expect(identityProven(after, fingerprint(before)!)).toBe(false);
  });

  it("the probe does not offer atomicReplace on weak tags, however the conditions answer", async () => {
    const fake = await dav({ weakEtag: true });
    const base = await davProfile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    const outcome = await createWebdavChecker().probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() });
    expect(outcome.observed).toMatchObject({ atomicCreate: false, atomicReplace: false });
  }, 120_000);

});

describe("10: a cancel reaches a body that stalls after its headers", () => {
  it("the read ends as cancelled soon after the signal, it does not hang", async () => {
    const fake = await dav({ stallGetBody: true });
    fake.write("/s.bin", "0123456789");
    const provider = providerOn(fake);
    const stop = new AbortController();
    const pending = provider.read(at("s.bin"), 0n, 10, null, stop.signal);
    setTimeout(() => stop.abort(), 150);
    const started = Date.now();
    expect((await failure(pending)).code).toBe("cancelled");
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
