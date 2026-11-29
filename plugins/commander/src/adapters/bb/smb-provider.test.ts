import { describe, expect, it, vi } from "vitest";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";
import type { Endpoint } from "../../core/model.ts";
import type { ResourcePath } from "../../core/path.ts";
import type { SmbHelperPort, SmbHelperResult } from "./smb-helper.ts";
import { createSmbProvider, type SmbProfile } from "./smb-provider.ts";

const signal = () => new AbortController().signal;
const TARGET = "a".repeat(64);
const path = (...names: string[]): ResourcePath => ({ segments: names.map((t) => ({ t })) });
const text = (value: string) => new TextEncoder().encode(value);
const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));

function profile(over: Record<string, unknown> = {}, probe: Partial<NonNullable<ConnectionProfile["probe"]>> | null = null): SmbProfile {
  return {
    id: "11111111-1111-4111-8111-111111111111", protocol: "smb", name: "n", host: "smb.example.test", port: 445, username: "u", domain: "D",
    share: "data", signing: "required", encryption: "required", encryptionConsent: false, secretRef: null, target: TARGET,
    createdAt: "2026-11-29T00:00:00.000Z",
    probe: probe === null ? null : { at: "2026-11-29T00:00:00.000Z", target: TARGET, server: null, etag: null, atomicCreate: true, atomicReplace: true, versioning: null, ...probe },
    ...over,
  } as SmbProfile;
}
const ENDPOINT = { id: "smb:11111111-1111-4111-8111-111111111111", provider: "smb", label: "x", machine: "m", hostId: null, readOnly: false, caseSensitive: false } as Endpoint;
const ok = (json: Record<string, unknown> = {}, data: Uint8Array[] = []): SmbHelperResult => ({ json: { t: "ok", req: 1, ...json }, data });
const info = (over: Record<string, unknown> = {}) => ({ kind: "file", size: "3", mtimeNs: "1700000000000000000", hidden: false, ...over });

type Body = Record<string, unknown> & { t: string };
type Handler = (body: Body, data: Uint8Array | undefined, port: Port) => SmbHelperResult | Promise<SmbHelperResult>;

class Port implements SmbHelperPort {
  alive = true;
  requests: Body[] = [];
  started = 0;
  constructor(private readonly handler: Handler, private readonly onSecret: () => void = () => undefined) {}
  async start() { this.started++; }
  async request(body: Body, options: { secret?: () => Promise<Uint8Array>; data?: Uint8Array } = {}) {
    this.requests.push(body);
    if (body.t === "connect") {
      const secret = await options.secret?.();
      secret?.fill(0);
      this.onSecret();
      return ok();
    }
    return this.handler(body, options.data, this);
  }
  async close() { this.alive = false; }
}

function setup(handler: Handler, over: { profile?: SmbProfile } = {}) {
  const ports: Port[] = [];
  const secret = vi.fn(async () => text("pw"));
  const helper = vi.fn(() => { const port = new Port(handler); ports.push(port); return port; });
  const provider = createSmbProvider({ endpoint: ENDPOINT, profile: over.profile ?? profile({}, {}), secret, helper });
  const sent = () => ports.flatMap((port) => port.requests);
  return { provider, ports, secret, helper, sent };
}

const failure = async (promise: Promise<unknown>): Promise<CommanderError> => {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(CommanderError); return error as CommanderError; }
  throw new Error("expected a refusal");
};

describe("capabilities follow the profile's probe", () => {
  it("without a probe only the reads are declared, and a write is refused before any request", async () => {
    const { provider, sent, helper } = setup(() => ok(), { profile: profile({}, null) });
    expect([...provider.capabilities].sort()).toEqual(["list", "read", "seek", "stat"]);
    expect((await failure(provider.openWrite(path("x"), { tempName: { t: ".x" } }, signal()))).reason).toBe("capability_write");
    expect((await failure(provider.mkdir(path("d"), signal()))).reason).toBe("capability_mkdir");
    expect((await failure(provider.rename(path("a"), path("b"), { replace: false }, signal()))).reason).toBe("capability_rename");
    expect((await failure(provider.remove(path("a"), { kind: "file" }, signal()))).reason).toBe("capability_remove");
    expect(sent()).toEqual([]);
    expect(helper).not.toHaveBeenCalled();
  });

  it("a probe with an atomic create declares the SMB matrix; atomicReplace only with the owner's consent; keepsCopyTime only from the probe", () => {
    const plain = setup(() => ok()).provider;
    expect([...plain.capabilities].sort()).toEqual(["list", "mkdir", "read", "remove", "rename", "seek", "stat", "write"]);
    expect(plain.keepsCopyTime).toBe(false);
    const { provider } = setup(() => ok(), { profile: profile({ checkWindowConsent: true }, { keepsTime: true }) });
    expect([...provider.capabilities].sort()).toEqual(["atomicReplace", "list", "mkdir", "read", "remove", "rename", "seek", "stat", "write"]);
    expect(provider.keepsCopyTime).toBe(true);
    expect(setup(() => ok(), { profile: profile({ checkWindowConsent: true }, { keepsTime: false }) }).provider.keepsCopyTime).toBe(false);
    expect(provider.writeKind).toBeUndefined();
    expect(typeof provider.copyWithin).toBe("undefined");
    expect(typeof provider.sha256).toBe("undefined");
  });

  it("without the owner's consent, or with a probe that did not prove the replace: a replacing commit and rename are refused before the request", async () => {
    const { provider, sent } = setup((body) => (body.t === "open_write" ? ok({ wid: 1 }) : ok()), { profile: profile({ checkWindowConsent: true }, { atomicReplace: false }) });
    expect(provider.capabilities.has("atomicReplace")).toBe(false);
    const session = await provider.openWrite(path("t"), { tempName: { t: ".t" } }, signal());
    expect((await failure(session.commit({ replace: true, expectTarget: null }, signal()))).reason).toBe("capability_atomicReplace");
    expect((await failure(provider.rename(path("a"), path("b"), { replace: true }, signal()))).reason).toBe("capability_atomicReplace");
    expect(sent().map((body) => body.t)).toEqual(["connect", "open_write"]);
    const noConsent = setup((body) => (body.t === "open_write" ? ok({ wid: 1 }) : ok()));
    const session2 = await noConsent.provider.openWrite(path("t"), { tempName: { t: ".t" } }, signal());
    expect((await failure(session2.commit({ replace: true, expectTarget: null }, signal()))).reason).toBe("capability_atomicReplace");
    expect((await failure(noConsent.provider.rename(path("a"), path("b"), { replace: true }, signal()))).reason).toBe("capability_atomicReplace");
    expect(noConsent.sent().map((body) => body.t)).toEqual(["connect", "open_write"]);
  });

  it("a probe of another target proves nothing: write is not declared", () => {
    const { provider } = setup(() => ok(), { profile: profile({}, { target: "b".repeat(64) }) });
    expect(provider.capabilities.has("write")).toBe(false);
  });
});

describe("connecting", () => {
  it("encryption \"preferred\" without the owner's consent is refused before a helper exists", async () => {
    const { provider, helper, secret } = setup(() => ok(), { profile: profile({ encryption: "preferred", encryptionConsent: false }, {}) });
    const error = await failure(provider.stat(path("a"), signal()));
    expect([error.code, error.reason]).toEqual(["consent_required", "encryption_consent"]);
    expect(helper).not.toHaveBeenCalled();
    expect(secret).not.toHaveBeenCalled();
  });

  it("sends the profile's own address, login, domain and encryption, takes the secret once and reuses the connection", async () => {
    const { provider, sent, secret, helper } = setup((body) => (body.t === "stat" ? ok({ found: false }) : ok()), { profile: profile({ encryption: "preferred", encryptionConsent: true }, {}) });
    await provider.stat(path("a"), signal());
    await provider.stat(path("b"), signal());
    expect(sent()[0]).toEqual({
      t: "connect", host: "smb.example.test", port: 445, share: "data", username: "u", domain: "D", encryption: "preferred", timeoutMs: 10000,
    });
    expect(secret).toHaveBeenCalledTimes(1);
    expect(helper).toHaveBeenCalledTimes(1);
  });

  it("a cancelled signal sends nothing, not even a connect", async () => {
    const { provider, sent, helper } = setup(() => ok());
    const stop = new AbortController();
    stop.abort();
    expect((await failure(provider.stat(path("a"), stop.signal))).code).toBe("cancelled");
    expect(sent()).toEqual([]);
    expect(helper).not.toHaveBeenCalled();
  });
});

describe("names with a lone UTF-16 surrogate", () => {
  const lone = b64([0x61, 0xed, 0xa0, 0x80]); // "a" + U+D800
  const loneUnits = [0x61, 0xd800];
  const handler: Handler = (body) => {
    if (body.t === "list") return ok({ entries: [
      { name: { u: loneUnits }, ...info() }, { name: { s: "ok.txt" }, ...info() }, { name: { u: [0x61, 0xd83d, 0xde00] }, ...info({ kind: "dir" }) },
    ], cursor: null });
    if (body.t === "stat") return ok({ found: true, entry: info() });
    return ok();
  };

  it("a listing keeps the units exactly: the name is {b} with the WTF-8 bytes, the others are text", async () => {
    const { provider } = setup(handler);
    const page = await provider.list(path(), { cursor: null, limit: 10 }, signal());
    expect(page.entries.map((entry) => entry.name)).toEqual([{ b: lone }, { t: "ok.txt" }, { t: "a😀" }]);
  });

  it("every operation on such a name is refused as unsupported/name_not_representable before any request; neighbours work", async () => {
    const { provider, sent, helper } = setup(handler);
    const bad: ResourcePath = { segments: [{ b: lone }] };
    const deep: ResourcePath = { segments: [{ t: "d" }, { b: lone }] };
    const calls = [
      () => provider.stat(bad, signal()),
      () => provider.read(bad, 0n, 1, null, signal()),
      () => provider.rename(bad, path("n"), { replace: false }, signal()),
      () => provider.rename(path("n"), deep, { replace: false }, signal()),
      () => provider.remove(bad, { kind: "file" }, signal()),
      () => provider.mkdir(deep, signal()),
      () => provider.openWrite(bad, { tempName: { t: ".t" } }, signal()),
      () => provider.list(bad, { cursor: null, limit: 10 }, signal()),
    ];
    for (const call of calls) {
      const error = await failure(call());
      expect([error.code, error.reason]).toEqual(["unsupported", "name_not_representable"]);
    }
    expect(sent()).toEqual([]);
    expect(helper).not.toHaveBeenCalled();
    expect((await provider.stat(path("ok.txt"), signal()))?.kind).toBe("file");
    expect(sent().map((body) => body.t)).toEqual(["connect", "stat"]);
  });

  it("a {b} name that is not WTF-8 at all cannot be an SMB name either", async () => {
    const { provider, sent } = setup(handler);
    const error = await failure(provider.stat({ segments: [{ b: b64([0xff, 0x61]) }] }, signal()));
    expect([error.code, error.reason]).toEqual(["unsupported", "name_not_representable"]);
    expect(sent()).toEqual([]);
  });
});

describe("reads and the version of the entry", () => {
  const entry = { size: "3", mtimeNs: "1700000000000000000" };
  const serve = (before: Record<string, unknown>, after: Record<string, unknown> = before): Handler => (body) =>
    body.t === "read" ? ok({ before: info(before), after: info(after) }, [text("abc")]) : ok();

  it("returns the bytes when the entry before and after the read is the planned one", async () => {
    const { provider } = setup(serve({}));
    expect(await provider.read(path("f"), 0n, 3, entry, signal())).toEqual(text("abc"));
  });

  it("a different size or time before the read, or after it, is changed_since_plan and no bytes are returned", async () => {
    for (const [before, after] of [[{ size: "4" }, { size: "4" }], [{ mtimeNs: "1" }, { mtimeNs: "1" }], [{}, { size: "9" }], [{}, { mtimeNs: "5" }]]) {
      const { provider } = setup(serve(before, after));
      expect((await failure(provider.read(path("f"), 0n, 3, entry, signal()))).code).toBe("changed_since_plan");
    }
  });

  it("a doubtful time (none) with no version proves nothing", async () => {
    const { provider } = setup(serve({ mtimeNs: null }));
    expect((await failure(provider.read(path("f"), 0n, 3, { size: "3", mtimeNs: null }, signal()))).code).toBe("changed_since_plan");
  });

  it("without expect nothing is compared", async () => {
    const { provider } = setup(serve({ size: "99" }));
    expect(await provider.read(path("f"), 0n, 3, null, signal())).toEqual(text("abc"));
  });
});

describe("a connection lost while a request is in flight", () => {
  const crash = () => new CommanderError("internal", "SMB helper stopped", true, "helper_crashed");

  it("a mutation is outcome_unknown and is sent once, never repeated", async () => {
    const { provider, sent } = setup((body) => { if (body.t === "mkdir") throw crash(); return ok(); });
    const error = await failure(provider.mkdir(path("d"), signal()));
    expect([error.code, error.retryable]).toEqual(["outcome_unknown", false]);
    expect(sent().filter((body) => body.t === "mkdir")).toHaveLength(1);
  });

  it("the transport breaking under a mutation (the helper's own connection_failed) is outcome_unknown too", async () => {
    const { provider } = setup((body) => { if (body.t === "remove") throw new CommanderError("connection_failed", "The connection failed", false); return ok(); });
    expect((await failure(provider.remove(path("a"), { kind: "file" }, signal()))).code).toBe("outcome_unknown");
  });

  it("a read is repeated once on a new helper, with a new connection and a new secret", async () => {
    let calls = 0;
    const { provider, helper, secret } = setup((body) => {
      if (body.t === "stat") { calls++; if (calls === 1) throw crash(); return ok({ found: true, entry: info() }); }
      return ok();
    });
    expect((await provider.stat(path("a"), signal()))?.size).toBe("3");
    expect(helper).toHaveBeenCalledTimes(2);
    expect(secret).toHaveBeenCalledTimes(2);
  });

  it("a read that fails twice is connection_failed and retryable", async () => {
    const { provider } = setup((body) => { if (body.t === "stat") throw crash(); return ok(); });
    const error = await failure(provider.stat(path("a"), signal()));
    expect([error.code, error.retryable]).toEqual(["connection_failed", true]);
  });

  it("after a lost helper the next call starts a new one (restart)", async () => {
    let crashed = false;
    const { provider, helper } = setup((body) => { if (body.t === "mkdir" && !crashed) { crashed = true; throw crash(); } return ok(); });
    await failure(provider.mkdir(path("d"), signal()));
    await provider.mkdir(path("e"), signal());
    expect(helper).toHaveBeenCalledTimes(2);
  });
});

describe("publishing", () => {
  const server = (state: { files: Map<string, string>; sent: Body[] }): Handler => (body, data) => {
    state.sent.push(body);
    const key = (segments: unknown) => (segments as { s: string }[]).map((s) => s.s).join("/");
    if (body.t === "open_write") return ok({ wid: 1 });
    if (body.t === "stat") { const file = state.files.get(key(body.path)); return file === undefined ? ok({ found: false }) : ok({ found: true, entry: info({ size: String(file.length), mtimeNs: "1700000000000000000" }) }); }
    if (body.t === "commit") return ok({ entry: info({ size: "3" }) });
    void data;
    return ok();
  };

  it("a commit with an expectTarget that no longer matches is changed_since_plan and no commit request is sent", async () => {
    const state = { files: new Map([["t", "old"]]), sent: [] as Body[] };
    const { provider } = setup(server(state), { profile: profile({ checkWindowConsent: true }, {}) });
    const session = await provider.openWrite(path("t"), { tempName: { t: ".t" } }, signal());
    const error = await failure(session.commit({ replace: true, expectTarget: { size: "9", mtimeNs: "1700000000000000000" } }, signal()));
    expect(error.code).toBe("changed_since_plan");
    expect(state.sent.map((body) => body.t)).not.toContain("commit");
  });

  it("a commit with the current expectTarget sends one commit with replace true and the planned name", async () => {
    const state = { files: new Map([["t", "old"]]), sent: [] as Body[] };
    const { provider } = setup(server(state), { profile: profile({ checkWindowConsent: true }, {}) });
    const session = await provider.openWrite(path("t"), { tempName: { t: ".t" }, mtimeNs: "1700000000000000000" }, signal());
    const fingerprint = await session.commit({ replace: true, expectTarget: { size: "3", mtimeNs: "1700000000000000000" } }, signal());
    expect(fingerprint).toEqual({ size: "3", mtimeNs: "1700000000000000000" });
    expect(state.sent.find((body) => body.t === "open_write")).toEqual({ t: "open_write", path: [{ s: ".t" }], mtimeNs: "1700000000000000000" });
    expect(state.sent.find((body) => body.t === "commit")).toEqual({ t: "commit", wid: 1, to: [{ s: "t" }], replace: true });
  });

  it("a rename onto a name that appeared, planned as absent, is changed_since_plan", async () => {
    const { provider } = setup((body) => { if (body.t === "stat") return ok({ found: true, entry: info() }); return ok(); });
    expect((await failure(provider.rename(path("a"), path("b"), { replace: false, expectTarget: "absent" }, signal()))).code).toBe("changed_since_plan");
    const raced = setup((body) => { if (body.t === "stat") return ok({ found: false }); throw new CommanderError("already_exists", "Already exists"); });
    expect((await failure(raced.provider.rename(path("a"), path("b"), { replace: false, expectTarget: "absent" }, signal()))).code).toBe("changed_since_plan");
  });

  it("abort by the helper that holds the file is one abort_write: the open handle is the proof, no stat and no removal by name", async () => {
    const seen: string[] = [];
    const { provider } = setup((body) => { seen.push(body.t); return body.t === "open_write" ? ok({ wid: 1 }) : ok(); });
    const session = await provider.openWrite(path("t"), { tempName: { t: ".t" }, size: "10" }, signal());
    await session.abort();
    await session.abort();
    expect(seen).toEqual(["open_write", "abort_write"]);
  });

  it("abort when that helper failed to delete is outcome_unknown and nothing is removed by name", async () => {
    const seen: string[] = [];
    const { provider } = setup((body) => { seen.push(body.t); if (body.t === "abort_write") throw new CommanderError("permission_denied", "no"); return body.t === "open_write" ? ok({ wid: 1 }) : ok(); });
    const session = await provider.openWrite(path("t"), { tempName: { t: ".t" }, size: "10" }, signal());
    expect((await failure(session.abort())).code).toBe("outcome_unknown");
    expect(seen).toEqual(["open_write", "abort_write"]);
  });

  describe("abort after the helper that created the temp is gone", () => {
    async function afterLoss(handler: Handler, size: string | null = "10") {
      const made = setup(handler);
      const session = await made.provider.openWrite(path("t"), { tempName: { t: ".t" }, ...(size !== null ? { size } : {}) }, signal());
      made.ports[0]!.alive = false;
      return { ...made, session };
    }
    const seenOf = (made: { sent(): Body[] }) => made.sent().map((body) => body.t);
    const opener: Handler = (body) => body.t === "open_write" ? ok({ wid: 1 }) : body.t === "stat" ? ok({ found: true, entry: info({ size: "3" }) }) : ok();

    it("a temp that is there is NEVER removed by name, whatever it looks like: outcome_unknown, no removal", async () => {
      for (const [handler, size] of [
        [opener, "10"], // a plain file within the declared size, exactly what the earlier rule deleted
        [(body: Body) => body.t === "open_write" ? ok({ wid: 1 }) : body.t === "stat" ? ok({ found: true, entry: info({ size: "11" }) }) : ok(), "10"],
        [(body: Body) => body.t === "open_write" ? ok({ wid: 1 }) : body.t === "stat" ? ok({ found: true, entry: info({ kind: "dir", size: "0" }) }) : ok(), "10"],
        [opener, null],
      ] as const) {
        const made = await afterLoss(handler as Handler, size);
        expect((await failure(made.session.abort())).code).toBe("outcome_unknown");
        expect(seenOf(made)).not.toContain("remove");
        expect(seenOf(made)).not.toContain("abort_write");
      }
    });

    it("a stat that cannot be read is outcome_unknown; a temp that is already gone is a clean abort", async () => {
      const broken = await afterLoss((body) => { if (body.t === "stat") throw new CommanderError("permission_denied", "no"); return body.t === "open_write" ? ok({ wid: 1 }) : ok(); });
      expect((await failure(broken.session.abort())).code).toBe("outcome_unknown");
      const gone = await afterLoss((body) => body.t === "open_write" ? ok({ wid: 1 }) : body.t === "stat" ? ok({ found: false }) : ok());
      await gone.session.abort();
      expect(seenOf(gone)).not.toContain("remove");
    });
  });

  it("a write session belongs to the helper that opened it: when that one is gone, write and commit are outcome_unknown and nothing is sent to a new helper", async () => {
    const made = setup((body) => (body.t === "open_write" ? ok({ wid: 1 }) : body.t === "stat" ? ok({ found: false }) : ok()));
    const session = await made.provider.openWrite(path("t"), { tempName: { t: ".t" } }, signal());
    made.ports[0]!.alive = false;
    // Another operation brings up a second helper, which would hand out wid 1 again.
    await made.provider.stat(path("x"), signal());
    expect(made.ports).toHaveLength(2);
    expect((await failure(session.write(0n, text("abc"), signal()))).code).toBe("outcome_unknown");
    expect((await failure(session.commit({ replace: false, expectTarget: null }, signal()))).code).toBe("outcome_unknown");
    expect(made.ports[1]!.requests.map((body) => body.t)).toEqual(["connect", "stat"]);
  });
});

describe("the owner's probe", () => {
  function fakeServer(replaceSilently: boolean, ignoreTime = false) {
    const files = new Map<string, string>();
    const wids = new Map<number, { path: string; text: string; mtime: string | null }>();
    const times = new Map<string, string>();
    const claims: string[] = [];
    const handler: Handler = (body, data) => {
      const key = (segments: unknown) => (segments as { s: string }[]).map((s) => s.s).join("/");
      if (body.t === "open_write") { if (files.has(key(body.path))) throw new CommanderError("already_exists", "Already exists"); const id = wids.size + 1; wids.set(id, { path: key(body.path), text: "", mtime: (body.mtimeNs as string | undefined) ?? null }); files.set(key(body.path), ""); return ok({ wid: id }); }
      if (body.t === "write") { wids.get(body.wid as number)!.text += new TextDecoder().decode(data); files.set(wids.get(body.wid as number)!.path, wids.get(body.wid as number)!.text); return ok(); }
      if (body.t === "commit") {
        const wid = wids.get(body.wid as number)!;
        const to = key(body.to);
        if (files.has(to) && !body.replace && !replaceSilently) throw new CommanderError("already_exists", "Already exists");
        files.set(to, wid.text); files.delete(wid.path); if (wid.mtime && !ignoreTime) times.set(to, wid.mtime);
        return ok({ entry: info({ size: String(wid.text.length) }) });
      }
      if (body.t === "abort_write") { const wid = wids.get(body.wid as number); if (wid) files.delete(wid.path); return ok(); }
      if (body.t === "stat") { const file = files.get(key(body.path)); return file === undefined ? ok({ found: false }) : ok({ found: true, entry: info({ size: String(file.length), mtimeNs: times.get(key(body.path)) ?? "1700000000000000000" }) }); }
      if (body.t === "read") { const file = files.get(key(body.path)) ?? ""; return ok({ before: info(), after: info() }, [text(file)]); }
      if (body.t === "remove") { files.delete(key(body.path)); return ok(); }
      if (body.t === "claim") {
        const name = key(body.path);
        const file = files.get(name);
        if (file === undefined) throw new CommanderError("not_found", "Not found");
        claims.push(name);
        const bytes = new TextEncoder().encode(file);
        return ok({ cid: claims.length, size: String(bytes.length), contentHex: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") });
      }
      if (body.t === "release") { if (body.delete) files.delete(claims[(body.cid as number) - 1]!); return ok(); }
      return ok();
    };
    return { files, handler };
  }

  it("records every probe name before the first request, proves create and replace, and removes its own objects", async () => {
    const { files, handler } = fakeServer(false);
    const { provider, sent } = setup(handler, { profile: profile({}, null) });
    const marks: string[] = [];
    const outcome = await provider.probeWrite({ probeKey: ".commander-probe-x", onMark: async (mark) => { expect(sent()).toEqual([]); marks.push(mark); } }, signal());
    expect(outcome).toEqual({ atomicCreate: true, atomicReplace: true, keepsTime: true, leftovers: [] });
    expect(marks).toEqual(["/.commander-probe-x", "/.commander-probe-x.part"]);
    expect(files.size).toBe(0);
  });

  it("a server that replaces silently on a create is not atomic: atomicCreate false, and the replace is not even tried", async () => {
    const { files, handler } = fakeServer(true);
    const { provider } = setup(handler, { profile: profile({}, null) });
    const outcome = await provider.probeWrite({ probeKey: ".commander-probe-y" }, signal());
    expect(outcome).toEqual({ atomicCreate: false, atomicReplace: false, keepsTime: true, leftovers: [] });
    expect(files.size).toBe(0);
  });

  it("a server that stamps its own time on a copy: keepsTime false", async () => {
    const { handler } = fakeServer(false, true);
    const { provider } = setup(handler, { profile: profile({}, null) });
    expect((await provider.probeWrite({ probeKey: ".commander-probe-t" }, signal())).keepsTime).toBe(false);
  });

  it("the probe's own file is checked and deleted through one handle: claim, then release with delete — never a removal by path", async () => {
    const { handler } = fakeServer(false);
    const kinds: string[] = [];
    const { provider } = setup((body, data, port) => { kinds.push(body.t); return handler(body, data, port); }, { profile: profile({}, null) });
    await provider.probeWrite({ probeKey: ".commander-probe-c" }, signal());
    expect(kinds.slice(-2)).toEqual(["claim", "release"]);
    expect(kinds).not.toContain("remove");
  });

  it("an object it could not remove is reported as a leftover path", async () => {
    const { handler } = fakeServer(false);
    const { provider } = setup((body, data, port) => { if (body.t === "release") throw new CommanderError("outcome_unknown", "close failed"); return handler(body, data, port); }, { profile: profile({}, null) });
    const outcome = await provider.probeWrite({ probeKey: ".commander-probe-z" }, signal());
    expect(outcome.leftovers).toEqual(["/.commander-probe-z"]);
  });

  it("somebody else's file on the probe name stays byte for byte: the probe is refused as already_exists and removes nothing", async () => {
    const { files, handler } = fakeServer(false);
    files.set(".commander-probe-f", "theirs");
    const removed: string[] = [];
    const { provider } = setup((body, data, port) => { if (body.t === "remove") removed.push(String(body.t)); return handler(body, data, port); }, { profile: profile({}, null) });
    expect((await failure(provider.probeWrite({ probeKey: ".commander-probe-f" }, signal()))).code).toBe("already_exists");
    expect(files.get(".commander-probe-f")).toBe("theirs");
    expect(removed).toEqual([]);
    expect([...files.keys()]).toEqual([".commander-probe-f"]);
  });

  it("somebody else's file on the temp name of the probe stays too: the exclusive open refuses it", async () => {
    const { files, handler } = fakeServer(false);
    files.set(".commander-probe-g.part", "theirs");
    const removed: string[] = [];
    const { provider } = setup((body, data, port) => { if (body.t === "remove") removed.push(String(body.t)); return handler(body, data, port); }, { profile: profile({}, null) });
    expect((await failure(provider.probeWrite({ probeKey: ".commander-probe-g" }, signal()))).code).toBe("already_exists");
    expect(files.get(".commander-probe-g.part")).toBe("theirs");
    expect(removed).toEqual([]);
  });

  it("a foreign file that decodes to the same text (a BOM in front) or starts with our token is not ours: compared as bytes, whole, never deleted", async () => {
    for (const make of [(token: string) => "\uFEFF" + token, (token: string) => token + "-and-more"]) {
      const { files, handler } = fakeServer(false);
      const { provider } = setup((body, data, port) => {
        const out = handler(body, data, port);
        // After our last publication another party puts its file there.
        if (body.t === "commit" && body.replace) files.set(".commander-probe-b", make(files.get(".commander-probe-b")!));
        return out;
      }, { profile: profile({}, null) });
      const outcome = await provider.probeWrite({ probeKey: ".commander-probe-b" }, signal());
      expect(outcome.leftovers).toEqual(["/.commander-probe-b"]);
      expect(files.get(".commander-probe-b")!.length).toBeGreaterThan(32);
    }
  });

  it("the probe's content is a random token per probe (32 hex characters), not a fixed word", async () => {
    const seen: string[] = [];
    const { handler } = fakeServer(false);
    for (let i = 0; i < 2; i++) {
      const { provider } = setup((body, data, port) => { if (body.t === "write") seen.push(new TextDecoder().decode(data)); return handler(body, data, port); }, { profile: profile({}, null) });
      await provider.probeWrite({ probeKey: ".commander-probe-r" + i }, signal());
    }
    expect(seen.every((text) => /^[0-9a-f]{32}$/.test(text))).toBe(true);
    // Two tokens per probe (the second one is written twice: refused create, then the replacement), none shared between probes.
    expect(new Set(seen).size).toBe(4);
  });

  it("an already_exists on the OPEN of the second temp (a taken .part) proves nothing: atomicCreate stays false; only the commit's refusal proves it", async () => {
    const { files, handler } = fakeServer(false);
    let opens = 0;
    const { provider } = setup((body, data, port) => {
      if (body.t === "open_write" && ++opens === 2) throw new CommanderError("already_exists", "Already exists");
      return handler(body, data, port);
    }, { profile: profile({}, null) });
    const outcome = await provider.probeWrite({ probeKey: ".commander-probe-o" }, signal());
    expect(outcome.atomicCreate).toBe(false);
    expect(outcome.atomicReplace).toBe(false);
    expect(files.size).toBe(0);
  });

  it("a lost answer to the open of the temp (the second publication): when the server did create it the probe reports it as left, when not it does not", async () => {
    for (const created of [true, false]) {
      const { files, handler } = fakeServer(false);
      let opens = 0;
      const { provider } = setup((body, data, port) => {
        if (body.t === "open_write" && ++opens === 2) {
          if (created) handler(body, data, port);
          throw new CommanderError("internal", "SMB helper stopped", true, "helper_crashed");
        }
        return handler(body, data, port);
      }, { profile: profile({}, null) });
      const outcome = await provider.probeWrite({ probeKey: ".commander-probe-l" }, signal());
      expect(outcome.leftovers).toEqual(created ? ["/.commander-probe-l.part"] : []);
      // Nothing is removed by name: the unproven temp is still on the server.
      expect(files.has(".commander-probe-l.part")).toBe(created);
      expect(files.has(".commander-probe-l")).toBe(false);
    }
  });

  it("a probe object that changed under the probe is not removed: it is reported as left", async () => {
    const { files, handler } = fakeServer(false);
    const { provider } = setup((body, data, port) => { const out = handler(body, data, port); if (body.t === "commit" && body.replace) files.set(".commander-probe-h", "someone-else"); return out; }, { profile: profile({}, null) });
    const outcome = await provider.probeWrite({ probeKey: ".commander-probe-h" }, signal());
    expect(files.get(".commander-probe-h")).toBe("someone-else");
    expect(outcome.leftovers).toEqual(["/.commander-probe-h"]);
  });
});
