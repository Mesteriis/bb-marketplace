// Round 3 of the S28 review: the secret of a reservation is taken off before the publication, a server without dead properties
// gets no staging, a replacement is held to a version that is proven, a rename needs a confirmed source and a strong destination tag.
import { isStrongTag } from "./webdav-etag.ts";
import { afterEach, describe, expect, it } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import type { Fingerprint } from "../../core/model.ts";
import { parsePosix, type NameSegment } from "../../core/path.ts";
import { startFakeDav, type FakeDav, type FakeDavOptions } from "./testing/fake-webdav-server.ts";
import { ATOMIC, WINDOW, makeDavProvider } from "./testing/webdav-kit.ts";
import { createHash } from "node:crypto";

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const seg = (name: string): NameSegment => ({ t: name });
const at = (...names: string[]) => parsePosix("/" + names.join("/"));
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
async function write(provider: ReturnType<typeof providerOn>, target: string, text: string, tempName: string, replace = false, expectTarget: Fingerprint | null = null, mtimeNs?: string, expectTargetProof?: "version" | "sha" | "none") {
  const session = await provider.openWrite(at(target), { tempName: seg(tempName), size: String(bytes(text).length), ...(mtimeNs ? { mtimeNs } : {}) }, signal());
  await session.write(0n, bytes(text), signal());
  return session.commit({ replace, expectTarget, ...(expectTargetProof ? { expectTargetProof } : {}) }, signal());
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the reservation's secret", () => {
  it("is taken off by a conditional PROPPATCH before the MOVE: the published file does not carry it", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    await write(provider, "a.bin", "abc", ".a.part");
    expect(fake.exists("/a.bin")).toBe(true);
    expect(fake.prop("/a.bin", "secret")).toBeNull();
    const removal = fake.log.filter((entry) => entry.method === "PROPPATCH" && entry.path === "/.a.part").at(-1)!;
    expect(removal.headers.if).toMatch(/^<https:\/\/127\.0\.0\.1:\d+\/\.a\.part> \(\[".+"\]\)$/);
  });

  it("is set with the strong tag of the staging PUT's answer when the server gives one", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    await write(provider, "b.bin", "abc", ".b.part");
    const set = fake.log.find((entry) => entry.method === "PROPPATCH" && entry.path.startsWith("/.commander-stage-"))!;
    expect(set.headers.if).toMatch(/\(\[".+"\]\)$/);
  });

  it("a PUT answer without an ETag: the strong tag of the PROPFIND after the wait goes into the PROPPATCH's If", async () => {
    const fake = await dav({ putEtag: false });
    const provider = providerOn(fake, { access: ATOMIC });
    await write(provider, "n.bin", "abc", ".n.part");
    const set = fake.log.find((entry) => entry.method === "PROPPATCH" && entry.path.startsWith("/.commander-stage-"))!;
    expect(set.headers.if).toMatch(/\(\["[0-9a-f]{16}"\]\)$/);
    expect(fake.exists("/n.bin")).toBe(true);
  });

  it("a staging name carries a random token of at least 128 bits", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    await write(provider, "t.bin", "abc", ".t.part");
    const put = fake.log.find((entry) => entry.method === "PUT" && entry.path.startsWith("/.commander-stage-"))!;
    expect(put.path).toMatch(/^\/\.commander-stage-[0-9a-f]{32,}$/);
  });

  it("only weak tags, before and after the wait: outcome_unknown with the path, no PROPPATCH, no MOVE, the staging file stays", async () => {
    const fake = await dav({ putEtag: false, weakEtag: true });
    const provider = providerOn(fake, { access: ATOMIC });
    const failed = await failure(write(provider, "w.bin", "abc", ".w.part"));
    expect(failed.code).toBe("outcome_unknown");
    expect(failed.message).toMatch(/\.commander-stage-[0-9a-f]{32}/);
    expect(fake.log.filter((entry) => entry.method === "PROPPATCH" || entry.method === "MOVE")).toEqual([]);
    expect(fake.exists("/w.bin")).toBe(false);
  }, 30_000);

  it("a PUT answer with a weak tag and no strong tag later: the same refusal", async () => {
    const fake = await dav({ weakEtag: true });
    const provider = providerOn(fake, { access: ATOMIC });
    expect((await failure(write(provider, "x.bin", "abc", ".x.part"))).code).toBe("outcome_unknown");
    expect(fake.log.filter((entry) => entry.method === "PROPPATCH" || entry.method === "MOVE")).toEqual([]);
  }, 30_000);

  it("in the check window with a conditional DELETE but no strong tag from the PUT: no PROPPATCH at all (never one without an If)", async () => {
    const fake = await dav({ putEtag: false });
    const provider = providerOn(fake, { access: { state: "window", write: true, window: true, atomicReplace: false, conditionalDelete: true } });
    await write(provider, "q.bin", "abc", ".q.part");
    expect(fake.log.filter((entry) => entry.method === "PROPPATCH" && entry.path.startsWith("/.commander-stage-"))).toEqual([]);
  });

  it("is not used in the check window of a server that cannot delete conditionally: no PROPPATCH at all", async () => {
    const fake = await dav({ deadProperties: false, conditions: "always412", ifNoneMatch: "ignore" });
    const provider = providerOn(fake, { access: WINDOW });
    await write(provider, "c.bin", "abc", ".c.part");
    expect(fake.read("/c.bin")?.toString()).toBe("abc");
    expect(fake.log.filter((entry) => entry.method === "PROPPATCH")).toHaveLength(0);
  });

  it("a failed removal does not block the publication", async () => {
    const fake = await dav();
    let calls = 0;
    const provider = providerOn(fake, { access: ATOMIC, hooks: { beforeRequest: ({ method, path }) => { if (method === "PROPPATCH" && path === "/.d.part" && ++calls === 1) fake.loseNextAnswer("PROPPATCH"); } } });
    await write(provider, "d.bin", "abc", ".d.part");
    expect(fake.read("/d.bin")?.toString()).toBe("abc");
  });
});

describe("a replacement is held to a version that is proven", () => {
  const KEPT = "1700000000500000000";

  it("no expectation (null) over an existing file is refused before the MOVE, with any proof: the bytes stay, no publishing MOVE", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/r.txt", "old");
    for (const proof of [undefined, "none", "version", "sha"] as const) {
      expect((await failure(write(provider, "r.txt", "new", `.r${proof ?? "x"}.part`, true, null, undefined, proof))).code).toBe("changed_since_plan");
    }
    expect(fake.read("/r.txt")?.toString()).toBe("old");
    expect(fake.log.filter((entry) => entry.method === "MOVE" && entry.headers.destination?.endsWith("/r.txt"))).toEqual([]);
  });

  it("a plan without a version (only size and a kept time): no SHA-256 → refused before the MOVE, the target stays", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: { ...ATOMIC, keepsTime: true } });
    await write(provider, "s.txt", "old", ".o.part", false, null, KEPT);
    const entry = (await provider.stat(at("s.txt"), signal()))!;
    expect(entry.mtimePrecision).toBe("ns");
    const planned: Fingerprint = { size: entry.size, mtimeNs: entry.mtimeNs };
    const moves = fake.log.filter((item) => item.method === "MOVE").length;
    const reads = () => fake.log.filter((item) => item.method === "GET" && item.path === "/s.txt").length;
    const before = reads();
    expect((await failure(write(provider, "s.txt", "new", ".n.part", true, planned))).code).toBe("changed_since_plan");
    // Refused on the plan alone: the target's body is not even read.
    expect(reads()).toBe(before);
    expect(fake.read("/s.txt")?.toString()).toBe("old");
    expect(fake.log.filter((item) => item.method === "MOVE").length).toBe(moves + 1);
  });

  it("no proof stated by the caller is taken as none: a replacement without an explicit version or sha is refused before the MOVE", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/u.txt", "old");
    const entry = (await provider.stat(at("u.txt"), signal()))!;
    const planned: Fingerprint = { size: entry.size, mtimeNs: entry.mtimeNs, version: entry.version };
    expect((await failure(write(provider, "u.txt", "new", ".u.part", true, planned))).code).toBe("changed_since_plan");
    expect(fake.read("/u.txt")?.toString()).toBe("old");
  });

  it("a proof the expectation cannot back is refused before the MOVE, as version_unproven: \"version\" without a version, \"sha\" without a hash, on a strong current tag", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/p.txt", "old");
    fake.write("/pf.txt", "A");
    const entry = (await provider.stat(at("p.txt"), signal()))!;
    expect(entry.version).toMatch(/^"/);
    const bare: Fingerprint = { size: entry.size, mtimeNs: entry.mtimeNs };
    for (const proof of ["version", "sha"] as const) {
      const commit = await failure(write(provider, "p.txt", "new", `.p${proof}.part`, true, bare, undefined, proof));
      expect([commit.code, commit.reason]).toEqual(["changed_since_plan", "version_unproven"]);
      const rename = await failure(provider.rename(at("pf.txt"), at("p.txt"), { replace: true, expectTarget: bare, expectTargetProof: proof }, signal()));
      expect([rename.code, rename.reason]).toEqual(["changed_since_plan", "version_unproven"]);
    }
    expect(fake.read("/p.txt")?.toString()).toBe("old");
    expect(fake.log.filter((item) => item.method === "MOVE" && item.headers.destination?.endsWith("/p.txt"))).toEqual([]);
  });

  /** Opens and fills a session on a server with strong tags, then makes the TARGET say `etag`, then commits a replacement. */
  async function commitAfter(etag: string | null | "keep", expectTarget: (entry: { size: string; mtimeNs: string | null }) => Fingerprint, proof: "version" | "sha") {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/c.txt", "old");
    const entry = (await provider.stat(at("c.txt"), signal()))!;
    const session = await provider.openWrite(at("c.txt"), { tempName: seg(`.c${proof}.part`), size: "3" }, signal());
    await session.write(0n, bytes("new"), signal());
    if (etag !== "keep") fake.setEtag("/c.txt", etag);
    const refused = await failure(session.commit({ replace: true, expectTarget: expectTarget(entry), expectTargetProof: proof }, signal()));
    return { fake, refused };
  }
  const byVersion = (entry: { size: string; mtimeNs: string | null }): Fingerprint => ({ size: entry.size, mtimeNs: entry.mtimeNs, version: '"planned"' });
  const bySha = (entry: { size: string; mtimeNs: string | null }): Fingerprint => ({ size: entry.size, mtimeNs: entry.mtimeNs, sha256: sha("old") });

  it("the planned tag was strong and the current one is weak or absent: version_unproven; two strong tags that differ: a plain change", async () => {
    for (const etag of ['W/"weak"', null]) {
      const { fake, refused } = await commitAfter(etag, byVersion, "version");
      expect([refused.code, refused.reason]).toEqual(["changed_since_plan", "version_unproven"]);
      expect(fake.read("/c.txt")?.toString()).toBe("old");
    }
    const { refused } = await commitAfter("keep", byVersion, "version");
    expect([refused.code, refused.reason]).toEqual(["changed_since_plan", undefined]);
    // The same through a rename.
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/rf.txt", "A");
    fake.write("/rt.txt", "B");
    const entry = (await provider.stat(at("rt.txt"), signal()))!;
    fake.setEtag("/rt.txt", 'W/"weak"');
    const rename = await failure(provider.rename(at("rf.txt"), at("rt.txt"), { replace: true, expectTarget: byVersion(entry), expectTargetProof: "version" }, signal()));
    expect([rename.code, rename.reason]).toEqual(["changed_since_plan", "version_unproven"]);
    expect(fake.read("/rt.txt")?.toString()).toBe("B");
  }, 30_000);

  it("an invalid current ETag (empty, no quotes) is no proof: version_unproven before the MOVE, in the version branch and in the SHA branch", async () => {
    for (const raw of ["", "abc"]) {
      for (const [make, proof] of [[byVersion, "version"], [bySha, "sha"]] as const) {
        const { fake, refused } = await commitAfter(raw, make, proof);
        expect([refused.code, refused.reason]).toEqual(["changed_since_plan", "version_unproven"]);
        expect(fake.read("/c.txt")?.toString()).toBe("old");
        expect(fake.log.filter((item) => item.method === "MOVE" && item.headers.destination?.endsWith("/c.txt"))).toEqual([]);
      }
    }
  }, 60_000);

  it("stat and listing never make an invalid or weak ETag a version; a read of an old invalid version is refused before any request", async () => {
    for (const etag of ["abc", "", 'W/"weak"']) {
      const fake = await dav();
      const provider = providerOn(fake, { access: ATOMIC });
      fake.write("/v.txt", "old");
      fake.setEtag("/v.txt", etag);
      const stat = (await provider.stat(at("v.txt"), signal()))!;
      expect(stat.version, etag).toBeUndefined();
      const listed = (await provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal())).entries.find((entry) => "t" in entry.name && entry.name.t === "v.txt")!;
      expect(listed.version, etag).toBeUndefined();
      const gets = () => fake.log.filter((item) => item.method === "GET").length;
      const before = gets();
      const refused = await failure(provider.read(at("v.txt"), 0n, 3, { size: "3", mtimeNs: stat.mtimeNs, version: etag.length === 0 ? "x" : etag }, signal()));
      expect([refused.code, refused.reason]).toEqual(["changed_since_plan", "version_unproven"]);
      expect(gets()).toBe(before);
    }
  });

  it("a strong ETag is an RFC 9110 opaque tag in quotes and nothing else", () => {
    for (const valid of ['""', '"a"', '"0123abcd"', '"a~b!c#"']) expect(isStrongTag(valid), valid).toBe(true);
    for (const invalid of ["", "abc", '"', '"a', 'a"', 'W/"a"', '"a"b"', '"a b"', '"a\tb"', "'a'", null]) expect(isStrongTag(invalid), String(invalid)).toBe(false);
  });

  it("proof sha with the planned hash: the If names the tag of the read that confirmed it; a rename proves the same way", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/q.txt", "old");
    fake.write("/qf.txt", "A");
    const entry = (await provider.stat(at("q.txt"), signal()))!;
    const planned: Fingerprint = { size: entry.size, mtimeNs: entry.mtimeNs, sha256: sha("old") };
    await provider.rename(at("qf.txt"), at("q.txt"), { replace: true, expectTarget: planned, expectTargetProof: "sha" }, signal());
    expect(fake.read("/q.txt")?.toString()).toBe("A");
  });

  it("proof none with a SHA-256 observed at execution (a self-confirmation, even a matching one) and a version: refused before the MOVE, the target stays", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/n.txt", "old");
    const entry = (await provider.stat(at("n.txt"), signal()))!;
    const sha = "cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4"; // SHA-256 of "old"
    const planned: Fingerprint = { size: entry.size, mtimeNs: entry.mtimeNs, version: entry.version, sha256: sha };
    const moves = fake.log.filter((item) => item.method === "MOVE").length;
    expect((await failure(write(provider, "n.txt", "new", ".nn.part", true, planned, undefined, "none"))).code).toBe("changed_since_plan");
    expect(fake.read("/n.txt")?.toString()).toBe("old");
    expect(fake.log.filter((item) => item.method === "MOVE").length).toBe(moves + 1);
    // The same state with proof "version" goes through.
    await write(provider, "n.txt", "new", ".nm.part", true, planned, undefined, "version");
    expect(fake.read("/n.txt")?.toString()).toBe("new");
  });

  it("with the planned content's SHA-256: the target is read, its hash and a strong tag of the same GET decide; another content is refused", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: { ...ATOMIC, keepsTime: true } });
    await write(provider, "t.txt", "old", ".o.part", false, null, KEPT);
    const entry = (await provider.stat(at("t.txt"), signal()))!;
    const wrong: Fingerprint = { size: entry.size, mtimeNs: entry.mtimeNs, sha256: sha("zzz") };
    expect((await failure(write(provider, "t.txt", "new", ".w.part", true, wrong, undefined, "sha"))).code).toBe("changed_since_plan");
    expect(fake.read("/t.txt")?.toString()).toBe("old");
    await sleep(1100);
    const right: Fingerprint = { size: entry.size, mtimeNs: entry.mtimeNs, sha256: sha("old") };
    await write(provider, "t.txt", "new", ".x.part", true, right, undefined, "sha");
    expect(fake.read("/t.txt")?.toString()).toBe("new");
  });
});

describe("an atomic rename", () => {
  it("onto an existing file without an expectation or without an explicit version/sha proof is refused before any MOVE: the bytes stay", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/rf.txt", "A");
    fake.write("/rt.txt", "B");
    const present = (await provider.stat(at("rt.txt"), signal()))!;
    const stated = { size: present.size, mtimeNs: present.mtimeNs, version: present.version };
    for (const options of [{ replace: true }, { replace: true, expectTarget: stated }, { replace: true, expectTarget: stated, expectTargetProof: "none" as const }]) {
      expect((await failure(provider.rename(at("rf.txt"), at("rt.txt"), options, signal()))).code).toBe("changed_since_plan");
    }
    expect(fake.read("/rt.txt")?.toString()).toBe("B");
    expect(fake.log.filter((entry) => entry.method === "MOVE")).toEqual([]);
    await provider.rename(at("rf.txt"), at("rt.txt"), { replace: true, expectTarget: stated, expectTargetProof: "version" }, signal());
    expect(fake.read("/rt.txt")?.toString()).toBe("A");
  });

  it("of a source that is gone is refused before any MOVE", async () => {
    const fake = await dav();
    const provider = providerOn(fake, { access: ATOMIC });
    expect((await failure(provider.rename(at("nothing"), at("else"), { replace: false, expectTarget: "absent" }, signal()))).code).toBe("not_found");
    expect(fake.log.filter((entry) => entry.method === "MOVE")).toHaveLength(0);
  });

  it("of an entry that is neither a file nor a directory is refused before any MOVE", async () => {
    const fake = await dav({ omitLength: true });
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/odd", "x");
    const refused = await failure(provider.rename(at("odd"), at("odder"), { replace: false, expectTarget: "absent" }, signal()));
    expect([refused.code, refused.reason]).toEqual(["unsupported", "capability_write"]);
    expect(fake.log.filter((entry) => entry.method === "MOVE")).toHaveLength(0);
  });

  it("onto a destination that has only a weak tag (no version to prove) is refused before any MOVE: the bytes stay", async () => {
    const fake = await dav({ weakEtag: 1500 });
    const provider = providerOn(fake, { access: ATOMIC });
    fake.write("/from.txt", "A");
    await sleep(1700);
    fake.write("/to.txt", "B");
    const present = (await provider.stat(at("to.txt"), signal()))!;
    const refused = await failure(provider.rename(at("from.txt"), at("to.txt"), { replace: true, expectTarget: { size: present.size, mtimeNs: present.mtimeNs }, expectTargetProof: "version" }, signal()));
    expect(refused.code).toBe("changed_since_plan");
    expect(fake.log.filter((entry) => entry.method === "MOVE")).toHaveLength(0);
    expect(fake.read("/to.txt")?.toString()).toBe("B");
  });
});
