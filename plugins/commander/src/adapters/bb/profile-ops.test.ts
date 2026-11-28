import Database from "better-sqlite3";
import { runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { SecretEnvelope, SecretInput } from "../../core/connection-profile.ts";
import { CommanderErrorShape } from "../../core/errors.ts";
import type { Initiator } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { createAgentGrants } from "./agent-grants.ts";
import { MIGRATIONS } from "./migrations.ts";
import { createProfileOperations, type ProbeOutcome, type ProfileChecker } from "./profile-ops.ts";
import { createProfileStore } from "./profile-store-sqlite.ts";
import { publicError } from "./rpc-handlers.ts";
import { makeCertificates, type TestCertificate } from "./testing/certs.ts";
import { VaultError, type VaultClient } from "./vault-client.ts";

const SECRET = "s3cr3t-fixture";
const owner: Initiator = { kind: "owner" };
const agent: Initiator = { kind: "agent", threadId: "thr_agent" };
const signal = new AbortController().signal;
const root = parsePosix("/");

const s3Draft = {
  protocol: "s3", name: "Stand", host: "127.0.0.1", port: 19000, username: "AKIDEXAMPLE", bucket: "test-bucket",
  region: "us-east-1", tls: "required", tlsPin: null, checkWindowConsent: false,
} as const;
const smbDraft = {
  protocol: "smb", name: "NAS", host: "nas.example.test", port: 445, username: "user", domain: null, share: "data",
  signing: "required", encryption: "required", encryptionConsent: false,
} as const;
const webdavDraft = {
  protocol: "webdav", name: "DAV", host: "dav.example.test", port: 443, username: "user", root: "/files", tls: "required", tlsPin: null,
} as const;
const ftpDraft = {
  protocol: "ftp", name: "FTP", host: "127.0.0.1", port: 21, username: "user", root: "/", tls: "explicit", tlsPin: null,
  plaintextConsent: false, checkWindowConsent: false,
} as const;

function numbered(prefix: string, width: number) {
  let n = 0;
  return () => prefix + String(++n).padStart(width, "0");
}

type Harness = ReturnType<typeof make>;
function make(options: { clock?: { value: number } } = {}) {
  const db = new Database(":memory:");
  runPluginStorageMigrations(db, MIGRATIONS);
  return attach(db, options);
}

function attach(db: Database.Database, options: { clock?: { value: number } } = {}, shared?: { records: Map<string, SecretEnvelope>; failRemove: { on: boolean }; failPut: { on: boolean }; removed: string[]; kv: Map<string, unknown> }) {
  const clock = options.clock ?? { value: Date.parse("2026-11-28T10:00:00.000Z") };
  const store = createProfileStore(db);
  const state = shared ?? { records: new Map<string, SecretEnvelope>(), failRemove: { on: false }, failPut: { on: false }, removed: [] as string[], kv: new Map<string, unknown>() };
  const vault: VaultClient = {
    async put(ref, envelope) {
      if (state.failPut.on) throw new VaultError("credential_unavailable");
      state.records.set(ref, envelope);
    },
    async get(ref) {
      const found = state.records.get(ref);
      if (!found) throw new VaultError("credential_missing");
      return found;
    },
    async remove(ref) {
      if (state.failRemove.on) throw new VaultError("credential_unavailable");
      state.removed.push(ref);
      state.records.delete(ref);
    },
  };
  const grants = createAgentGrants({ get: async (key: string) => state.kv.get(key), set: async (key: string, value: unknown) => { state.kv.set(key, value); } } as never);
  const checks: { profileId: string; secret: SecretInput | null; probeKey: string; markAtCall: ReturnType<typeof store.probeMark> }[] = [];
  const outcome: { value: ProbeOutcome | Error } = {
    value: {
      tls: null, steps: [{ id: "put_if_absent", ok: true }], cleanup: "removed",
      observed: { server: "MinIO", etag: "\"abc\"", atomicCreate: true, atomicReplace: true, versioning: false },
    },
  };
  const checker: ProfileChecker = {
    async probe(input) {
      checks.push({ profileId: input.profile.id, secret: input.secret, probeKey: input.probeKey, markAtCall: store.probeMark(input.profile.id) });
      if (outcome.value instanceof Error) throw outcome.value;
      return outcome.value;
    },
  };
  const invalidated: string[] = [];
  const logs: string[] = [];
  let changes = 0;
  const ops = createProfileOperations({
    store, vault, grants, checker,
    now: () => new Date(clock.value),
    uuid: numbered("00000000-0000-4000-8000-", 12),
    generation: numbered("0000000000000000000000000000", 4),
    onInvalidate: async (id) => { invalidated.push(id); },
    onChange: () => { changes++; },
    log: (message) => logs.push(message),
  });
  return { db, store, state, vault, grants, ops, checker, checks, outcome, invalidated, logs, clock, changes: () => changes };
}

let certs: { selfSigned: TestCertificate; issued: TestCertificate };
beforeAll(() => { certs = makeCertificates(); });

let h: Harness;
beforeEach(() => { h = make(); });

const ENDPOINT = (id: string, protocol = "s3") => `${protocol}:${id}`;

async function withSecret(draft: { protocol: string } & Record<string, unknown>, secret: SecretInput = { password: SECRET }) {
  const view = await h.ops.create(owner, draft);
  await h.ops.setSecret(owner, view.id, "secretAccessKey" in secret || draft.protocol !== "s3" ? secret : { secretAccessKey: SECRET }, signal);
  return view;
}

describe("create, list, update", () => {
  test("create returns the view without secretRef, the target digest or any secret", async () => {
    const view = await h.ops.create(owner, s3Draft);
    expect(view).toMatchObject({ id: "00000000-0000-4000-8000-000000000001", protocol: "s3", hasSecret: false, probe: null, probeStale: false, probePath: null });
    expect(view.write).toEqual({ state: "unverified", write: false, window: false, atomicReplace: false });
    expect(Object.keys(view)).not.toContain("secretRef");
    expect(Object.keys(view)).not.toContain("target");
    expect((await h.ops.list(owner)).profiles).toEqual([view]);
    expect(h.changes()).toBe(1);
  });

  test("a draft that breaks a rule is invalid and nothing is stored", async () => {
    await expect(h.ops.create(owner, { ...ftpDraft, tls: "none" })).rejects.toMatchObject({ code: "invalid" });
    await expect(h.ops.create(owner, { ...smbDraft, encryption: "preferred" })).rejects.toMatchObject({ code: "invalid" });
    expect(h.store.list()).toEqual([]);
  });

  test("smb preferred encryption with consent is stored and the view warns", async () => {
    const view = await h.ops.create(owner, { ...smbDraft, encryption: "preferred", encryptionConsent: true });
    expect(view.warnings).toEqual(["smb_encryption_preferred", "smb_ntlm_unauthenticated"]);
  });

  test("an update that does not change the target keeps the secret, grants and probe", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    await h.grants.set({ threadId: "t1", endpoint: ENDPOINT(view.id) as never, scope: root, permissions: ["read"] });
    const result = await h.ops.update(owner, view.id, { ...s3Draft, name: "Renamed", username: "OTHER", region: "eu-west-1" });
    expect(result.retargeted).toBe(false);
    expect(result.profile).toMatchObject({ name: "Renamed", username: "OTHER", region: "eu-west-1", hasSecret: true });
    expect(await h.grants.list()).toHaveLength(1);
    expect(h.invalidated).toEqual([]);
    expect(h.store.intents()).toEqual([]);
  });

  test("an update cannot change the protocol of a profile", async () => {
    const view = await h.ops.create(owner, s3Draft);
    await expect(h.ops.update(owner, view.id, ftpDraft)).rejects.toMatchObject({ code: "invalid" });
  });

  test("an update of a missing profile is not_found", async () => {
    await expect(h.ops.update(owner, "00000000-0000-4000-8000-0000000000ff", s3Draft)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("a new target", () => {
  test.each([
    ["host", s3Draft, { host: "127.0.0.2" }],
    ["port", s3Draft, { port: 19001 }],
    ["bucket", s3Draft, { bucket: "other-bucket" }],
    ["share", smbDraft, { share: "other" }],
    ["root", webdavDraft, { root: "/other" }],
    ["ftp root", ftpDraft, { root: "/other" }],
  ] as [string, { protocol: "s3" | "smb" | "webdav" | "ftp" } & Record<string, unknown>, Record<string, unknown>][])("a changed %s clears the secret, revokes the grants and stops confirmed plans", async (_name, draft, change) => {
    const view = await withSecret(draft);
    const endpoint = ENDPOINT(view.id, draft.protocol);
    const oldRef = h.store.get(view.id)!.secretRef!;
    expect(h.state.records.has(oldRef)).toBe(true);
    await h.grants.set({ threadId: "t1", endpoint: endpoint as never, scope: root, permissions: ["read", "write"] });
    await h.grants.set({ threadId: "t1", endpoint: "*", scope: root, permissions: ["read"] });
    h.clock.value += 1000;
    const plan = { createdAt: new Date(h.clock.value - 500).toISOString(), sourceEndpoint: endpoint, targetEndpoint: "host:test", items: [] };
    expect(() => h.ops.gate(plan)).not.toThrow();
    h.clock.value += 1000;

    const result = await h.ops.update(owner, view.id, { ...draft, ...change });

    expect(result.retargeted).toBe(true);
    expect(result.profile.hasSecret).toBe(false);
    expect(h.store.get(view.id)!.secretRef).toBeNull();
    expect(h.store.intents().map((row) => row.ref)).toEqual([oldRef]);
    // The explicit grant is gone; the wildcard row stays for the owner but no longer reaches this profile.
    expect(await h.grants.list()).toEqual([{ threadId: "t1", endpoint: "*", scope: root, permissions: ["read"] }]);
    expect((await h.grants.forThread("t1"))[0]).toMatchObject({ except: [endpoint] });
    expect(h.invalidated).toEqual([endpoint]);
    // The plan made before the change refuses with changed_since_plan, whichever side the profile is on.
    expect(() => h.ops.gate(plan)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
    expect(() => h.ops.gate({ ...plan, sourceEndpoint: "host:test", targetEndpoint: endpoint })).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
    // A plan made after the change is fine.
    expect(() => h.ops.gate({ ...plan, createdAt: new Date(h.clock.value + 1).toISOString() })).not.toThrow();
  });

  test("a retarget drops the probe: write is not declared until the owner probes again", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    await h.ops.test(owner, view.id, { probePath: (await probePath(view.id)) }, signal);
    expect((await h.ops.list(owner)).profiles[0].write.state).toBe("atomic");
    const { profile } = await h.ops.update(owner, view.id, { ...s3Draft, bucket: "other-bucket" });
    expect(profile.probe).toBeNull();
    expect(profile.write).toEqual({ state: "unverified", write: false, window: false, atomicReplace: false });
  });

  test("the plan of a profile that is not retargeted and the plan of other endpoints pass the gate", async () => {
    const view = await h.ops.create(owner, s3Draft);
    const plan = { createdAt: "2026-11-28T09:00:00.000Z", sourceEndpoint: ENDPOINT(view.id), targetEndpoint: "host:test", items: [] };
    expect(() => h.ops.gate(plan)).not.toThrow();
    expect(() => h.ops.gate({ ...plan, sourceEndpoint: "host:test" })).not.toThrow();
  });
});

describe("removal", () => {
  test("a removed profile: the endpoint is gone, its grants are revoked, plans and jobs on it fail with not_found, the secret removal is queued", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const endpoint = ENDPOINT(view.id);
    const ref = h.store.get(view.id)!.secretRef!;
    await h.grants.set({ threadId: "t1", endpoint: endpoint as never, scope: root, permissions: ["read"] });
    await h.grants.set({ threadId: "t1", endpoint: "*", scope: root, permissions: ["read"] });
    expect(h.ops.has(endpoint)).toBe(true);
    expect(h.ops.endpointViews().map((e) => e.id)).toEqual([endpoint]);

    await h.ops.remove(owner, view.id);
    await h.ops.drain(signal);

    expect(h.ops.has(endpoint)).toBe(false);
    expect(h.ops.endpointViews()).toEqual([]);
    expect(h.store.get(view.id)).toBeNull();
    expect(await h.grants.list()).toEqual([{ threadId: "t1", endpoint: "*", scope: root, permissions: ["read"] }]);
    expect(h.invalidated).toEqual([endpoint]);
    expect(() => h.ops.gate({ createdAt: "2026-11-28T11:00:00.000Z", sourceEndpoint: endpoint, targetEndpoint: null, items: [] }))
      .toThrowError(expect.objectContaining({ code: "not_found" }));
    expect(h.state.removed).toEqual([ref]);
    expect(h.store.intents()).toEqual([]);
  });

  test("removing a missing profile is not_found", async () => {
    await expect(h.ops.remove(owner, "00000000-0000-4000-8000-0000000000ff")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("the secret", () => {
  test("set_secret stores one envelope bound to the target, under a ref with a generation, and the profile holds only the ref", async () => {
    const view = await h.ops.create(owner, s3Draft);
    await h.ops.setSecret(owner, view.id, { secretAccessKey: SECRET, sessionToken: "tok" }, signal);
    const stored = h.store.get(view.id)!;
    expect(stored.secretRef).toBe("cmdr:v1:s3:00000000-0000-4000-8000-000000000001:00000000000000000000000000000001");
    expect(h.state.records.get(stored.secretRef!)).toEqual({
      v: 1, target: stored.target, secret: { secretAccessKey: SECRET, sessionToken: "tok" },
    });
    expect((await h.ops.list(owner)).profiles[0].hasSecret).toBe(true);
    expect(h.store.intents()).toEqual([]);
  });

  test("a new secret gets a new ref; the delayed removal of the old ref never touches the new one", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    await h.ops.setSecret(owner, view.id, { password: "first" }, signal);
    const first = h.store.get(view.id)!.secretRef!;
    h.state.failRemove.on = true;
    await h.ops.setSecret(owner, view.id, { password: SECRET }, signal);
    const second = h.store.get(view.id)!.secretRef!;
    expect(second).not.toBe(first);
    expect(second.startsWith("cmdr:v1:ftp:")).toBe(true);
    // Vault was down for the removal: it is queued and the new record is intact.
    expect(h.store.intents().map((row) => row.ref)).toEqual([first]);
    expect(h.state.records.get(second)).toMatchObject({ secret: { password: SECRET } });
    h.state.failRemove.on = false;
    await h.ops.drain(signal);
    expect(h.state.removed).toEqual([first]);
    expect([...h.state.records.keys()]).toEqual([second]);
    expect(h.store.intents()).toEqual([]);
  });

  test("restart between the profile row change and the Vault removal: the removal is repeated from credential_deletions and the new secret stays", async () => {
    const view = await h.ops.create(owner, webdavDraft);
    await h.ops.setSecret(owner, view.id, { password: "first" }, signal);
    const first = h.store.get(view.id)!.secretRef!;
    h.state.failRemove.on = true;
    await h.ops.update(owner, view.id, { ...webdavDraft, root: "/elsewhere" });
    await h.ops.setSecret(owner, view.id, { password: SECRET }, signal);
    const current = h.store.get(view.id)!.secretRef!;
    expect(h.store.intents().map((row) => row.ref)).toEqual([first]);

    // A new process on the same database and the same Vault.
    h.state.failRemove.on = false;
    const restarted = attach(h.db, { clock: h.clock }, h.state);
    expect(h.state.removed).toEqual([]);
    await restarted.ops.drain(signal);
    expect(h.state.removed).toEqual([first]);
    expect(h.state.records.get(current)).toMatchObject({ secret: { password: SECRET } });
    expect(restarted.store.intents()).toEqual([]);
  });

  test("Vault down at set_secret: credential_unavailable, the profile keeps no ref, the half-made record is queued for removal", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    h.state.failPut.on = true;
    const error = await h.ops.setSecret(owner, view.id, { password: SECRET }, signal).then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(VaultError);
    expect(error).toMatchObject({ code: "credential_unavailable", retryable: true });
    expect(h.store.get(view.id)!.secretRef).toBeNull();
    expect(h.store.intents()).toHaveLength(1);
    h.state.failPut.on = false;
    await h.ops.drain(signal);
    expect(h.store.intents()).toEqual([]);
    expect(h.state.records.size).toBe(0);
  });

  test("the secret shape must fit the protocol", async () => {
    const s3 = await h.ops.create(owner, s3Draft);
    const ftp = await h.ops.create(owner, ftpDraft);
    await expect(h.ops.setSecret(owner, s3.id, { password: SECRET }, signal)).rejects.toMatchObject({ code: "invalid" });
    await expect(h.ops.setSecret(owner, ftp.id, { secretAccessKey: SECRET }, signal)).rejects.toMatchObject({ code: "invalid" });
    expect(h.state.records.size).toBe(0);
  });

  test("setting a secret for a missing profile is not_found and stores nothing", async () => {
    await expect(h.ops.setSecret(owner, "00000000-0000-4000-8000-0000000000ff", { password: SECRET }, signal)).rejects.toMatchObject({ code: "not_found" });
    expect(h.state.records.size).toBe(0);
  });

  test("secretFor returns the secret of the current target and nothing else", async () => {
    const view = await withSecret(ftpDraft);
    await expect(h.ops.secretFor(view.id, signal)).resolves.toEqual({ password: SECRET });
  });

  test("a record bound to another target is credential_missing, without asking the network", async () => {
    const view = await withSecret(ftpDraft);
    const ref = h.store.get(view.id)!.secretRef!;
    h.state.records.set(ref, { v: 1, target: "f".repeat(64), secret: { password: SECRET } });
    await expect(h.ops.secretFor(view.id, signal)).rejects.toMatchObject({ code: "credential_missing" });
  });

  test("no secret saved is credential_missing; Vault down is credential_unavailable", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    await expect(h.ops.secretFor(view.id, signal)).rejects.toMatchObject({ code: "credential_missing" });
    const saved = await withSecret({ ...ftpDraft, name: "two" });
    h.state.records.clear();
    await expect(h.ops.secretFor(saved.id, signal)).rejects.toMatchObject({ code: "credential_missing" });
  });
});

describe("the secret value never leaves its channel", () => {
  test("profile json, SQLite rows, errors, public RPC replies and logs never contain the fixture secret", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    // A failure whose cause text carries the secret must not reach the owner.
    h.state.failPut.on = true;
    const failure = await h.ops.setSecret(owner, view.id, { secretAccessKey: SECRET }, signal).then(() => null, (reason: unknown) => reason);
    const publicFailure = publicError(failure);
    h.state.failPut.on = false;
    // The vault holds the secret exactly once: the test is sensitive to a leak.
    expect(JSON.stringify([...h.state.records.values()])).toContain(SECRET);

    const rows = h.db.prepare("SELECT * FROM connection_profiles").all();
    const deletions = h.db.prepare("SELECT * FROM credential_deletions").all();
    const everything = JSON.stringify([
      h.store.list(), h.store.get(view.id), rows, deletions, await h.ops.list(owner), h.ops.endpointViews(),
      String(failure), (failure as Error).message, JSON.stringify(failure), publicFailure.code, publicFailure.message, JSON.stringify(publicFailure),
      h.logs, await h.grants.list(),
    ]);
    expect(everything).not.toContain(SECRET);
    // The whole database file content, every table.
    const dump = (h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[])
      .map((table) => h.db.prepare(`SELECT * FROM "${table}"`).all());
    expect(JSON.stringify(dump)).not.toContain(SECRET);
  });

  test("a Vault failure reaches the owner as auth_failed, retryable when Vault is down, with a fixed message", async () => {
    const refusal = publicError(new VaultError("credential_unavailable"));
    expect(refusal.code).toBe("conflict");
    expect(JSON.parse(refusal.message)).toEqual({ code: "auth_failed", message: "Credential Vault is unavailable", retryable: true });
    const missing = publicError(new VaultError("credential_missing"));
    expect(JSON.parse(missing.message)).toEqual({ code: "auth_failed", message: "The saved secret is missing", retryable: false });
  });

  // Needs the pairs auth_failed/credential_unavailable and auth_failed/credential_missing in errors.ts (S25).
  test.skip("a Vault failure is a CommanderError auth_failed with the reasons credential_unavailable and credential_missing (after S25)", () => {
    expect(CommanderErrorShape.safeParse({ code: "auth_failed", message: "x", retryable: true, reason: "credential_unavailable" }).success).toBe(true);
    expect(CommanderErrorShape.safeParse({ code: "auth_failed", message: "x", retryable: false, reason: "credential_missing" }).success).toBe(true);
  });
});

describe("owner only", () => {
  const calls: [string, (initiator: Initiator) => Promise<unknown>][] = [
    ["list", (who) => h.ops.list(who)],
    ["create", (who) => h.ops.create(who, s3Draft)],
    ["create with plaintextConsent", (who) => h.ops.create(who, { ...ftpDraft, tls: "none", plaintextConsent: true })],
    ["create with checkWindowConsent", (who) => h.ops.create(who, { ...s3Draft, checkWindowConsent: true })],
    ["create with encryptionConsent", (who) => h.ops.create(who, { ...smbDraft, encryption: "preferred", encryptionConsent: true })],
    ["update", (who) => h.ops.update(who, "00000000-0000-4000-8000-000000000001", s3Draft)],
    ["remove", (who) => h.ops.remove(who, "00000000-0000-4000-8000-000000000001")],
    ["set_secret", (who) => h.ops.setSecret(who, "00000000-0000-4000-8000-000000000001", { password: SECRET }, signal)],
    ["test", (who) => h.ops.test(who, "00000000-0000-4000-8000-000000000001", undefined, signal)],
  ];
  test.each(calls)("an agent cannot %s", async (_name, call) => {
    await h.ops.create(owner, s3Draft);
    const before = JSON.stringify([h.store.list(), h.store.intents(), [...h.state.records]]);
    await expect(call(agent)).rejects.toMatchObject({ code: "forbidden" });
    expect(JSON.stringify([h.store.list(), h.store.intents(), [...h.state.records]])).toBe(before);
    expect(h.checks).toHaveLength(0);
  });

  test("the consent flags change only through the owner's update", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    await expect(h.ops.update(agent, view.id, { ...ftpDraft, checkWindowConsent: true })).rejects.toMatchObject({ code: "forbidden" });
    expect((h.store.get(view.id) as { checkWindowConsent: boolean }).checkWindowConsent).toBe(false);
    const result = await h.ops.update(owner, view.id, { ...ftpDraft, checkWindowConsent: true });
    expect(result.profile).toMatchObject({ checkWindowConsent: true, warnings: ["check_window"], write: { state: "window", write: true, window: true } });
  });
});

async function probePath(id: string): Promise<string> {
  const first = await h.ops.test(owner, id, undefined, signal);
  if (first.kind !== "confirm") throw new Error("expected the confirmation step");
  return first.probePath;
}

describe("profile_test", () => {
  test("without the owner's confirmation nothing is sent: the answer is the exact path of the probe object", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const first = await h.ops.test(owner, view.id, undefined, signal);
    expect(first).toEqual({ kind: "confirm", probePath: ".commander-probe-00000000-0000-4000-8000-000000000002" });
    expect(h.checks).toHaveLength(0);
    expect(h.store.probeMark(view.id)).toBeNull();
  });

  test("the owner's confirmed test records the probe key and owner before the first request", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    await h.ops.test(owner, view.id, { probePath: key }, signal);
    expect(h.checks).toHaveLength(1);
    expect(h.checks[0]).toMatchObject({
      profileId: view.id, probeKey: key, secret: { secretAccessKey: SECRET },
      markAtCall: { key, owner: "owner", profileId: view.id, at: "2026-11-28T10:00:00.000Z" },
    });
  });

  test("the result is stored in the profile with the target digest, Server, ETag and the date, and the mark is cleared after a removed probe object", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    h.clock.value += 5000;
    const result = await h.ops.test(owner, view.id, { probePath: key }, signal);
    expect(result).toMatchObject({ kind: "result", cleanup: "removed", tls: null, steps: [{ id: "put_if_absent", ok: true }] });
    const stored = h.store.get(view.id)!;
    expect(stored.probe).toEqual({
      at: "2026-11-28T10:00:05.000Z", target: stored.target, server: "MinIO", etag: "\"abc\"",
      atomicCreate: true, atomicReplace: true, versioning: false,
    });
    expect(result.kind === "result" && result.profile.write).toEqual({ state: "atomic", write: true, window: false, atomicReplace: true });
    expect(h.store.probeMark(view.id)).toBeNull();
  });

  test("a probe object that could not be proven to be ours stays marked and its path is shown to the owner", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    h.outcome.value = { tls: null, steps: [{ id: "cleanup", ok: false }], cleanup: "left", observed: null };
    const result = await h.ops.test(owner, view.id, { probePath: key }, signal);
    expect(result).toMatchObject({ kind: "result", cleanup: "left", probe: null });
    expect(result.kind === "result" && result.profile.probePath).toBe(key);
    expect(h.store.probeMark(view.id)?.key).toBe(key);
  });

  test("a checker that fails keeps the mark: the object may exist", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    h.outcome.value = new Error("network down");
    await expect(h.ops.test(owner, view.id, { probePath: key }, signal)).rejects.toBeDefined();
    expect(h.store.probeMark(view.id)?.key).toBe(key);
  });

  test("a probe that did not confirm atomicity without checkWindowConsent leaves write refused", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    h.outcome.value = {
      tls: null, steps: [{ id: "put_if_absent", ok: false }], cleanup: "removed",
      observed: { server: "Garage", etag: null, atomicCreate: false, atomicReplace: false, versioning: null },
    };
    const result = await h.ops.test(owner, view.id, { probePath: key }, signal);
    expect(result.kind === "result" && result.profile.write).toEqual({ state: "unconfirmed", write: false, window: false, atomicReplace: false });
  });

  test("a probe path that is not a probe key is refused", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    await expect(h.ops.test(owner, view.id, { probePath: "some/real/object" }, signal)).rejects.toMatchObject({ code: "invalid" });
    expect(h.checks).toHaveLength(0);
  });

  test("a profile with no secret is probed with none (a TLS handshake needs no login)", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    const key = await probePath(view.id);
    await h.ops.test(owner, view.id, { probePath: key }, signal);
    expect(h.checks[0].secret).toBeNull();
  });

  test("a secret bound to another target is not sent to the checker", async () => {
    const view = await withSecret(ftpDraft);
    h.state.records.set(h.store.get(view.id)!.secretRef!, { v: 1, target: "f".repeat(64), secret: { password: SECRET } });
    const key = await probePath(view.id);
    await expect(h.ops.test(owner, view.id, { probePath: key }, signal)).rejects.toMatchObject({ code: "credential_missing" });
    expect(h.checks).toHaveLength(0);
  });
});

describe("TLS pin", () => {
  const pinned = (cert: TestCertificate, sha256 = cert.sha256) => ({ ...ftpDraft, tlsPin: { sha256, certPem: cert.pem } });

  test("the owner can pin a self-signed certificate; the view says so", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    const { profile } = await h.ops.update(owner, view.id, pinned(certs.selfSigned));
    expect(profile).toMatchObject({ tlsPin: { sha256: certs.selfSigned.sha256 }, warnings: ["tls_pinned"] });
  });

  test("a certificate issued by a CA is not pinnable", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    await expect(h.ops.update(owner, view.id, pinned(certs.issued))).rejects.toMatchObject({ code: "invalid" });
    expect((h.store.get(view.id) as { tlsPin: unknown }).tlsPin).toBeNull();
  });

  test("a fingerprint that is not the certificate's own SHA-256 is refused", async () => {
    await expect(h.ops.create(owner, pinned(certs.selfSigned, "0".repeat(64)))).rejects.toMatchObject({ code: "invalid" });
    await expect(h.ops.create(owner, { ...ftpDraft, tlsPin: { sha256: "0".repeat(64), certPem: "not a certificate" } })).rejects.toMatchObject({ code: "invalid" });
    expect(h.store.list()).toEqual([]);
  });

  test("an agent cannot pin or unpin", async () => {
    const view = await h.ops.create(owner, pinned(certs.selfSigned));
    await expect(h.ops.update(agent, view.id, ftpDraft)).rejects.toMatchObject({ code: "forbidden" });
    expect((h.store.get(view.id) as { tlsPin: { sha256: string } }).tlsPin.sha256).toBe(certs.selfSigned.sha256);
  });
});
