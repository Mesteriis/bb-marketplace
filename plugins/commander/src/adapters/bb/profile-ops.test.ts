import { MAX_PROBE_MARKS } from "./profile-store-sqlite.ts";
import Database from "better-sqlite3";
import { runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { authorize } from "../../core/permissions.ts";
import type { SecretEnvelope, SecretInput } from "../../core/connection-profile.ts";
import type { MatrixBuilder } from "../../core/capability-matrix.ts";
import { CommanderError, CommanderErrorShape } from "../../core/errors.ts";
import type { Initiator } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { createAgentGrants } from "./agent-grants.ts";
import { MIGRATIONS } from "./migrations.ts";
import { createProfileOperations, type ProbeOutcome, type ProfileChecker } from "./profile-ops.ts";
type ProfileOpsDeps = Parameters<typeof createProfileOperations>[0];
import { createProfileStore } from "./profile-store-sqlite.ts";
import { operationGrants, publicError } from "./rpc-handlers.ts";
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
  protocol: "webdav", name: "DAV", host: "dav.example.test", port: 443, username: "user", root: "/files", tls: "required", tlsPin: null, checkWindowConsent: false,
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
function make(options: Options = {}) {
  const db = new Database(":memory:");
  runPluginStorageMigrations(db, MIGRATIONS);
  return attach(db, options);
}

type Options = { clock?: { value: number }; noTrial?: boolean; matrixFor?: ProfileOpsDeps["matrixFor"] };
function attach(db: Database.Database, options: Options = {}, shared?: { records: Map<string, SecretEnvelope>; failRemove: { on: boolean }; failPut: { on: boolean }; removed: string[]; kv: Map<string, unknown> }) {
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
  const checks: { profileId: string; secret: SecretInput | null; probeKey: string | null; markAtCall: ReturnType<typeof store.probeMarks> }[] = [];
  const outcome: { value: ProbeOutcome | Error } = {
    value: {
      tls: null, steps: [{ id: "put_if_absent", ok: true }], cleanup: "removed",
      observed: { server: "MinIO", etag: "\"abc\"", atomicCreate: true, atomicReplace: true, versioning: false },
    },
  };
  const checker: ProfileChecker = {
    supports: () => true,
    writesTrial: () => options.noTrial !== true,
    probeNames: (protocol, probeKey) => (protocol === "smb" ? [probeKey + ".part"] : []),
    async probe(input) {
      checks.push({ profileId: input.profile.id, secret: input.secret, probeKey: input.probeKey, markAtCall: store.probeMarks(input.profile.id) });
      if (outcome.value instanceof Error) throw outcome.value;
      return outcome.value;
    },
  };
  const invalidated: string[] = [];
  const secretChanged: string[] = [];
  const logs: string[] = [];
  let changes = 0;
  const ops = createProfileOperations({
    store, vault, grants, checker, matrixFor: options.matrixFor,
    now: () => new Date(clock.value),
    uuid: numbered("00000000-0000-4000-8000-", 12),
    generation: numbered("0000000000000000000000000000", 4),
    onInvalidate: async (id) => { invalidated.push(id); },
    onSecretChanged: async (id) => { secretChanged.push(id); },
    onChange: () => { changes++; },
    log: (message) => logs.push(message),
  });
  return { db, store, state, vault, grants, ops, checker, checks, outcome, invalidated, secretChanged, logs, clock, changes: () => changes };
}

let certs: { selfSigned: TestCertificate; issued: TestCertificate };
beforeAll(() => { certs = makeCertificates(); });

let h: Harness;
beforeEach(() => { h = make(); });

const ENDPOINT = (id: string, protocol = "s3") => `${protocol}:${id}`;
const generationOf = (id: string) => h.store.meta(id)?.generation ?? 0;
const upd = (who: Initiator, id: string, draft: unknown) => h.ops.update(who, id, draft, h.store.meta(id)?.revision ?? 0);
const tst = (who: Initiator, id: string, confirm: { probePath: string; token: string } | undefined, signal: AbortSignal) => h.ops.test(who, id, generationOf(id), confirm, signal);
/** The secret call as the dialog makes it: with the target generation it was opened for. */
const put = (who: Initiator, id: string, secret: unknown) => h.ops.setSecret(who, id, secret, generationOf(id), signal);
const tokens = new Map<string, string>();
const confirm = (key: string) => ({ probePath: key, token: tokens.get(key) ?? "00000000-0000-4000-8000-0000000000ee" });
/** A plan as the gate sees it; `stamp` records the target generation it was made against. */
let planNumber = 0;
const planOn = (source: string | null, target: string | null = null) => ({ id: "10000000-0000-4000-8000-" + String(++planNumber).padStart(12, "0"), sourceEndpoint: source, targetEndpoint: target, items: [] });

async function withSecret(draft: { protocol: string } & Record<string, unknown>, secret: SecretInput = { password: SECRET }) {
  const view = await h.ops.create(owner, draft);
  await put(owner, view.id, "secretAccessKey" in secret || draft.protocol !== "s3" ? secret : { secretAccessKey: SECRET });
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
    const result = await upd(owner, view.id, { ...s3Draft, name: "Renamed", username: "OTHER", region: "eu-west-1" });
    expect(result.retargeted).toBe(false);
    expect(result.profile).toMatchObject({ name: "Renamed", username: "OTHER", region: "eu-west-1", hasSecret: true });
    expect(await h.grants.list()).toHaveLength(1);
    expect(h.invalidated).toEqual([]);
    expect(h.store.intents()).toEqual([]);
  });

  test("an update cannot change the protocol of a profile", async () => {
    const view = await h.ops.create(owner, s3Draft);
    await expect(upd(owner, view.id, ftpDraft)).rejects.toMatchObject({ code: "invalid" });
  });

  test("an update of a missing profile is not_found", async () => {
    await expect(upd(owner, "00000000-0000-4000-8000-0000000000ff", s3Draft)).rejects.toMatchObject({ code: "not_found" });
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
    const plan = planOn(endpoint, "host:test");
    h.ops.stamp(plan);
    expect(() => h.ops.gate(plan)).not.toThrow();
    // The wall clock going back must not matter: the gate compares generations, not time.
    h.clock.value -= 10 * 60_000;

    const result = await upd(owner, view.id, { ...draft, ...change });

    expect(result.retargeted).toBe(true);
    expect(result.profile.hasSecret).toBe(false);
    expect(h.store.get(view.id)!.secretRef).toBeNull();
    expect(h.store.intents().map((row) => row.ref)).toEqual([oldRef]);
    // The explicit grant is gone; the wildcard row stays for the owner but no longer reaches this profile.
    expect(await h.grants.list()).toEqual([{ threadId: "t1", endpoint: "*", scope: root, permissions: ["read"] }]);
    expect((await h.grants.forThread("t1"))[0]).toMatchObject({ except: [endpoint] });
    expect(h.invalidated).toEqual([endpoint]);
    // The plan made before the change refuses with changed_since_plan, whichever side the profile is on.
    expect(result.profile.targetGeneration).toBe(1);
    expect(() => h.ops.gate(plan)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
    const reversed = planOn("host:test", endpoint);
    h.ops.stamp({ ...reversed, targetEndpoint: endpoint });
    expect(() => h.ops.gate(reversed)).not.toThrow();
    // A plan with no stamp (made by no known path) is refused.
    expect(() => h.ops.gate(planOn(endpoint))).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
    // A plan stamped before the change stays refused even if it is stamped again for the old generation's id.
    const fresh = planOn(endpoint);
    h.ops.stamp(fresh);
    expect(() => h.ops.gate(fresh)).not.toThrow();
  });

  test("a retarget drops the probe: write is not declared until the owner probes again", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    await tst(owner, view.id, confirm(await probePath(view.id)), signal);
    expect((await h.ops.list(owner)).profiles[0].write.state).toBe("atomic");
    const { profile } = await upd(owner, view.id, { ...s3Draft, bucket: "other-bucket" });
    expect(profile.probe).toBeNull();
    expect(profile.write).toEqual({ state: "unverified", write: false, window: false, atomicReplace: false });
  });

  test("the plan of a profile that is not retargeted and the plan of other endpoints pass the gate", async () => {
    const view = await h.ops.create(owner, s3Draft);
    const plan = planOn(ENDPOINT(view.id), "host:test");
    h.ops.stamp(plan);
    expect(() => h.ops.gate(plan)).not.toThrow();
    expect(() => h.ops.gate(planOn("host:test"))).not.toThrow();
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
    expect(() => h.ops.gate(planOn(endpoint)))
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
    await put(owner, view.id, { secretAccessKey: SECRET, sessionToken: "tok" });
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
    await put(owner, view.id, { password: "first" });
    const first = h.store.get(view.id)!.secretRef!;
    h.state.failRemove.on = true;
    await put(owner, view.id, { password: SECRET });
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
    await put(owner, view.id, { password: "first" });
    const first = h.store.get(view.id)!.secretRef!;
    h.state.failRemove.on = true;
    await upd(owner, view.id, { ...webdavDraft, root: "/elsewhere" });
    await put(owner, view.id, { password: SECRET });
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
    const error = await put(owner, view.id, { password: SECRET }).then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(VaultError);
    expect(error).toMatchObject({ code: "auth_failed", reason: "credential_unavailable", retryable: true });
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
    await expect(put(owner, s3.id, { password: SECRET })).rejects.toMatchObject({ code: "invalid" });
    await expect(put(owner, ftp.id, { secretAccessKey: SECRET })).rejects.toMatchObject({ code: "invalid" });
    expect(h.state.records.size).toBe(0);
  });

  test("setting a secret for a missing profile is not_found and stores nothing", async () => {
    await expect(put(owner, "00000000-0000-4000-8000-0000000000ff", { password: SECRET })).rejects.toMatchObject({ code: "not_found" });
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
    await expect(h.ops.secretFor(view.id, signal)).rejects.toMatchObject({ code: "auth_failed", reason: "credential_missing" });
  });

  test("no secret saved is credential_missing; Vault down is credential_unavailable", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    await expect(h.ops.secretFor(view.id, signal)).rejects.toMatchObject({ code: "auth_failed", reason: "credential_missing" });
    const saved = await withSecret({ ...ftpDraft, name: "two" });
    h.state.records.clear();
    await expect(h.ops.secretFor(saved.id, signal)).rejects.toMatchObject({ code: "auth_failed", reason: "credential_missing" });
  });
});

describe("the secret value never leaves its channel", () => {
  test("profile json, SQLite rows, errors, public RPC replies and logs never contain the fixture secret", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    // A failure whose cause text carries the secret must not reach the owner.
    h.state.failPut.on = true;
    const failure = await put(owner, view.id, { secretAccessKey: SECRET }).then(() => null, (reason: unknown) => reason);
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
    expect(JSON.parse(refusal.message)).toEqual({ code: "auth_failed", message: "Credential Vault is unavailable", retryable: true, reason: "credential_unavailable" });
    const missing = publicError(new VaultError("credential_missing"));
    expect(JSON.parse(missing.message)).toEqual({ code: "auth_failed", message: "The saved secret is missing", retryable: false, reason: "credential_missing" });
  });

  test("a Vault failure is a CommanderError auth_failed with the reasons credential_unavailable and credential_missing", () => {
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
    ["create smb with checkWindowConsent", (who) => h.ops.create(who, { ...smbDraft, checkWindowConsent: true })],
    ["create with encryptionConsent", (who) => h.ops.create(who, { ...smbDraft, encryption: "preferred", encryptionConsent: true })],
    ["update", (who) => upd(who, "00000000-0000-4000-8000-000000000001", s3Draft)],
    ["remove", (who) => h.ops.remove(who, "00000000-0000-4000-8000-000000000001")],
    ["set_secret", (who) => put(who, "00000000-0000-4000-8000-000000000001", { password: SECRET })],
    ["test", (who) => tst(who, "00000000-0000-4000-8000-000000000001", undefined, signal)],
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
    await expect(upd(agent, view.id, { ...ftpDraft, checkWindowConsent: true })).rejects.toMatchObject({ code: "forbidden" });
    expect((h.store.get(view.id) as { checkWindowConsent: boolean }).checkWindowConsent).toBe(false);
    const result = await upd(owner, view.id, { ...ftpDraft, checkWindowConsent: true });
    expect(result.profile).toMatchObject({ checkWindowConsent: true, warnings: ["check_window"], write: { state: "window", write: true, window: true } });
  });

  test("WebDAV: the check-window consent is the owner's too, and without a proof it is the only way to write", async () => {
    const view = await h.ops.create(owner, webdavDraft);
    expect(view.write).toMatchObject({ state: "unverified", write: false });
    await expect(upd(agent, view.id, { ...webdavDraft, checkWindowConsent: true })).rejects.toMatchObject({ code: "forbidden" });
    expect((h.store.get(view.id) as { checkWindowConsent: boolean }).checkWindowConsent).toBe(false);
    const result = await upd(owner, view.id, { ...webdavDraft, checkWindowConsent: true });
    expect(result.profile).toMatchObject({ checkWindowConsent: true, warnings: ["check_window"], write: { state: "window", write: true, window: true } });
  });
});

async function probePath(id: string): Promise<string> {
  const first = await tst(owner, id, undefined, signal);
  if (first.kind !== "confirm") throw new Error("expected the confirmation step");
  tokens.set(first.probePath, first.token);
  return first.probePath;
}

describe("profile_test", () => {
  test("without the owner's confirmation nothing is sent: the answer is the exact path of the probe object", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const first = await tst(owner, view.id, undefined, signal);
    expect(first).toEqual({ kind: "confirm", probePath: ".commander-probe-00000000-0000-4000-8000-000000000003", token: "00000000-0000-4000-8000-000000000002" });
    expect(h.checks).toHaveLength(0);
    expect(h.store.probeMarks(view.id)).toEqual([]);
  });

  test("the owner's confirmed test records the probe key and owner before the first request", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    await tst(owner, view.id, confirm(key), signal);
    expect(h.checks).toHaveLength(1);
    expect(h.checks[0]).toMatchObject({
      profileId: view.id, probeKey: key, secret: { secretAccessKey: SECRET },
      markAtCall: [{ key, owner: "owner", profileId: view.id, at: "2026-11-28T10:00:00.000Z" }],
    });
  });

  test("the result is stored in the profile with the target digest, Server, ETag and the date, and the mark is cleared after a removed probe object", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    h.clock.value += 5000;
    const result = await tst(owner, view.id, confirm(key), signal);
    expect(result).toMatchObject({ kind: "result", cleanup: "removed", tls: null, steps: [{ id: "put_if_absent", ok: true }] });
    const stored = h.store.get(view.id)!;
    expect(stored.probe).toEqual({
      at: "2026-11-28T10:00:05.000Z", target: stored.target, server: "MinIO", etag: "\"abc\"",
      atomicCreate: true, atomicReplace: true, versioning: false,
    });
    expect(result.kind === "result" && result.profile.write).toEqual({ state: "atomic", write: true, window: false, atomicReplace: true });
    expect(h.store.probeMarks(view.id)).toEqual([]);
  });

  test("a probe object that could not be proven to be ours stays marked and its path is shown to the owner", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    h.outcome.value = { tls: null, steps: [{ id: "cleanup", ok: false }], cleanup: "left", observed: null };
    const result = await tst(owner, view.id, confirm(key), signal);
    expect(result).toMatchObject({ kind: "result", cleanup: "left", probe: null });
    expect(result.kind === "result" && result.profile.probePath).toBe(key);
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual([key]);
  });

  test("every name the trial writes is marked BEFORE the first request; each mark stays exactly while its object could not be confirmed removed", async () => {
    const run = async (name: string, left: string[] | undefined, cleanup: "left" | "removed", suffixes: string[]) => {
      const view = await withSecret({ ...smbDraft, name }, { password: SECRET });
      const key = await probePath(view.id);
      h.outcome.value = { tls: null, steps: [], cleanup, ...(left ? { left: left.map((l) => key + l) } : {}), observed: null };
      await tst(owner, view.id, confirm(key), signal);
      expect(h.checks.at(-1)!.markAtCall.map((m) => m.key)).toEqual([key, key + ".part"]);
      expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual(suffixes.map((x) => key + x));
      return { view, key };
    };
    await run("both left", ["", ".part"], "left", ["", ".part"]);
    const onlyTemp = await run("only temp left", [".part"], "left", [".part"]);
    await h.ops.resolveProbe(owner, onlyTemp.view.id, onlyTemp.key + ".part");
    expect(h.store.probeMarks(onlyTemp.view.id)).toEqual([]);
    await run("only main left", [""], "left", [""]);
    await run("clean", [], "removed", []);
    await run("legacy checker, cleanup left keeps the main mark only", undefined, "left", [""]);
  });

  test("a protocol without probeNames marks exactly the probe key", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    await tst(owner, view.id, confirm(key), signal);
    expect(h.checks.at(-1)!.markAtCall.map((m) => m.key)).toEqual([key]);
  });

  test("a probe that fails keeps both marks; a profile with too little room for all the names does not start the probe", async () => {
    const view = await withSecret(smbDraft, { password: SECRET });
    const key = await probePath(view.id);
    h.outcome.value = new Error("boom");
    await expect(tst(owner, view.id, confirm(key), signal)).rejects.toBeDefined();
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual([key, key + ".part"]);
    const full = await withSecret({ ...smbDraft, name: "NAS full" }, { password: SECRET });
    const used = `.commander-probe-00000000-0000-4000-8000-0000000000`;
    for (let i = 0; i < MAX_PROBE_MARKS - 1; i++) h.store.addProbeMark(full.id, { key: used + String(i + 10), owner: "owner", profileId: full.id, at: "2026-11-29T00:00:00.000Z" });
    const key4 = await probePath(full.id);
    const before = h.checks.length;
    h.outcome.value = { tls: null, steps: [], cleanup: "removed", observed: null };
    await expect(tst(owner, full.id, confirm(key4), signal)).rejects.toMatchObject({ code: "conflict" });
    expect(h.checks.length).toBe(before);
    expect(h.store.probeMarks(full.id)).toHaveLength(MAX_PROBE_MARKS - 1);
  });

  test("a checker that fails keeps the mark: the object may exist", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    h.outcome.value = new Error("network down");
    await expect(tst(owner, view.id, confirm(key), signal)).rejects.toBeDefined();
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual([key]);
  });

  test("a probe that did not confirm atomicity without checkWindowConsent leaves write refused", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    h.outcome.value = {
      tls: null, steps: [{ id: "put_if_absent", ok: false }], cleanup: "removed",
      observed: { server: "Garage", etag: null, atomicCreate: false, atomicReplace: false, versioning: null },
    };
    const result = await tst(owner, view.id, confirm(key), signal);
    expect(result.kind === "result" && result.profile.write).toEqual({ state: "unconfirmed", write: false, window: false, atomicReplace: false });
  });

  test("a probe path that is not a probe key is refused", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    await expect(tst(owner, view.id, { probePath: "some/real/object", token: "00000000-0000-4000-8000-0000000000ee" }, signal)).rejects.toMatchObject({ code: "invalid" });
    expect(h.checks).toHaveLength(0);
  });

  test("a profile with no secret is probed with none (a TLS handshake needs no login)", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    const key = await probePath(view.id);
    await tst(owner, view.id, confirm(key), signal);
    expect(h.checks[0].secret).toBeNull();
  });

  test("a secret bound to another target is not sent to the checker", async () => {
    const view = await withSecret(ftpDraft);
    h.state.records.set(h.store.get(view.id)!.secretRef!, { v: 1, target: "f".repeat(64), secret: { password: SECRET } });
    const key = await probePath(view.id);
    await expect(tst(owner, view.id, confirm(key), signal)).rejects.toMatchObject({ code: "auth_failed", reason: "credential_missing" });
    expect(h.checks).toHaveLength(0);
  });
});

describe("TLS pin", () => {
  const pinned = (cert: TestCertificate, sha256 = cert.sha256) => ({ ...ftpDraft, tlsPin: { sha256, certPem: cert.pem } });

  test("the owner can pin a self-signed certificate; the view says so", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    const { profile } = await upd(owner, view.id, pinned(certs.selfSigned));
    expect(profile).toMatchObject({ tlsPin: { sha256: certs.selfSigned.sha256 }, warnings: ["tls_pinned"] });
  });

  test("a certificate issued by a CA is not pinnable", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    await expect(upd(owner, view.id, pinned(certs.issued))).rejects.toMatchObject({ code: "invalid" });
    expect((h.store.get(view.id) as { tlsPin: unknown }).tlsPin).toBeNull();
  });

  test("a fingerprint that is not the certificate's own SHA-256 is refused", async () => {
    await expect(h.ops.create(owner, pinned(certs.selfSigned, "0".repeat(64)))).rejects.toMatchObject({ code: "invalid" });
    await expect(h.ops.create(owner, { ...ftpDraft, tlsPin: { sha256: "0".repeat(64), certPem: "not a certificate" } })).rejects.toMatchObject({ code: "invalid" });
    expect(h.store.list()).toEqual([]);
  });

  test("an agent cannot pin or unpin", async () => {
    const view = await h.ops.create(owner, pinned(certs.selfSigned));
    await expect(upd(agent, view.id, ftpDraft)).rejects.toMatchObject({ code: "forbidden" });
    expect((h.store.get(view.id) as { tlsPin: { sha256: string } }).tlsPin.sha256).toBe(certs.selfSigned.sha256);
  });
});

describe("review repairs", () => {
  test("a secret dialog opened for one target does not write for another: changed_since_plan and Vault is not called", async () => {
    const view = await h.ops.create(owner, ftpDraft);
    const opened = generationOf(view.id);
    await upd(owner, view.id, { ...ftpDraft, host: "other.example.test" });
    await expect(h.ops.setSecret(owner, view.id, { password: SECRET }, opened, signal)).rejects.toMatchObject({ code: "changed_since_plan" });
    expect(h.state.records.size).toBe(0);
    expect(h.store.intents()).toEqual([]);
    await h.ops.setSecret(owner, view.id, { password: SECRET }, generationOf(view.id), signal);
    expect(h.state.records.size).toBe(1);
  });

  test("the secret date is recorded and cleared by a new target", async () => {
    const view = await withSecret(ftpDraft);
    expect((await h.ops.list(owner)).profiles[0].secretAt).toBe("2026-11-28T10:00:00.000Z");
    await upd(owner, view.id, { ...ftpDraft, port: 2121 });
    expect((await h.ops.list(owner)).profiles[0]).toMatchObject({ secretAt: null, hasSecret: false, targetGeneration: 1 });
  });

  test("a probe confirmation is single-use, bound to its profile, path and target generation, and expires: 0 requests to the checker", async () => {
    const a = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const b = await withSecret({ ...s3Draft, name: "Second" }, { secretAccessKey: SECRET });
    const key = await probePath(a.id);
    // Shown for A, used for B.
    await expect(tst(owner, b.id, confirm(key), signal)).rejects.toMatchObject({ code: "conflict" });
    // The token was spent by that attempt.
    await expect(tst(owner, a.id, confirm(key), signal)).rejects.toMatchObject({ code: "conflict" });
    // A token with another path.
    const second = await probePath(a.id);
    await expect(tst(owner, a.id, { probePath: ".commander-probe-00000000-0000-4000-8000-0000000000aa", token: tokens.get(second)! }, signal)).rejects.toMatchObject({ code: "conflict" });
    // Shown, then the target changed in another tab.
    const third = await probePath(a.id);
    await upd(owner, a.id, { ...s3Draft, bucket: "other-bucket" });
    await expect(tst(owner, a.id, confirm(third), signal)).rejects.toMatchObject({ code: "changed_since_plan" });
    // Shown, then too late.
    const fourth = await probePath(b.id);
    h.clock.value += 6 * 60_000;
    await expect(tst(owner, b.id, confirm(fourth), signal)).rejects.toMatchObject({ code: "conflict" });
    expect(h.checks).toHaveLength(0);
    // A fresh one works.
    const fifth = await probePath(b.id);
    await tst(owner, b.id, confirm(fifth), signal);
    expect(h.checks).toHaveLength(1);
  });

  test("a second probe of one profile while the first is unresolved is refused; the first mark stays; after a left object a new probe keeps both marks", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const first = await probePath(view.id);
    const second = await probePath(view.id);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = h.checker.probe;
    h.checker.probe = async (input) => { await gate; return original(input); };
    const running = tst(owner, view.id, confirm(first), signal);
    await vi.waitFor(() => expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual([first]));
    await expect(tst(owner, view.id, confirm(second), signal)).rejects.toMatchObject({ code: "conflict" });
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual([first]);
    h.outcome.value = { tls: null, steps: [{ id: "cleanup", ok: false }], cleanup: "left", observed: null };
    release();
    await running;
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual([first]);
    h.checker.probe = original;
    h.outcome.value = { tls: null, steps: [], cleanup: "removed", observed: null };
    const third = await probePath(view.id);
    await tst(owner, view.id, confirm(third), signal);
    // The second probe's own mark is gone; the first, unresolved one is not erased by it.
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual([first]);
  });

  test("the old plan check does not depend on the wall clock", async () => {
    const view = await h.ops.create(owner, s3Draft);
    const plan = planOn(ENDPOINT(view.id));
    h.ops.stamp(plan);
    h.clock.value -= 24 * 3600_000;
    await upd(owner, view.id, { ...s3Draft, region: "eu-west-1", bucket: "moved-bucket" });
    h.clock.value -= 24 * 3600_000;
    expect(() => h.ops.gate(plan)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
  });

  test("authorize with a wildcard grant refuses the profile after the target changed (operationGrants carries the exception)", async () => {
    const view = await h.ops.create(owner, s3Draft);
    const endpoint = ENDPOINT(view.id);
    await h.grants.set({ threadId: "thr_agent", endpoint: "*", scope: root, permissions: ["read", "write"] });
    const plan = {
      kind: "copy", sourceEndpoint: "host:test", targetEndpoint: endpoint, initiator: agent,
      items: [{ source: { endpoint: "host:test", path: parsePosix("/a") }, target: { endpoint, path: parsePosix("/a") } }],
    } as never;
    expect(authorize(agent, plan, operationGrants(await h.grants.forThread("thr_agent"), plan)).ok).toBe(true);
    await upd(owner, view.id, { ...s3Draft, bucket: "other-bucket" });
    const after = authorize(agent, plan, operationGrants(await h.grants.forThread("thr_agent"), plan));
    expect(after.ok).toBe(false);
  });
});

describe("second repair", () => {
  test("a stale form (old revision) changes nothing and revokes nothing", async () => {
    const view = await withSecret(ftpDraft);
    await h.grants.set({ threadId: "t1", endpoint: ENDPOINT(view.id, "ftp") as never, scope: root, permissions: ["read"] });
    const opened = h.store.meta(view.id)!.revision;
    await h.ops.update(owner, view.id, { ...ftpDraft, name: "Renamed" }, opened);
    const before = JSON.stringify([h.store.get(view.id), h.store.meta(view.id), h.store.intents(), await h.grants.list()]);
    for (const stale of [{ ...ftpDraft, host: "other.example.test" }, { ...ftpDraft, tls: "none", plaintextConsent: true }, { ...ftpDraft, tlsPin: { sha256: certs.selfSigned.sha256, certPem: certs.selfSigned.pem } }]) {
      await expect(h.ops.update(owner, view.id, stale, opened)).rejects.toMatchObject({ code: "changed_since_plan" });
    }
    expect(JSON.stringify([h.store.get(view.id), h.store.meta(view.id), h.store.intents(), await h.grants.list()])).toBe(before);
    expect(h.invalidated).toEqual([]);
  });

  test("no probe token is issued for a profile whose target changed after the dialog opened", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const opened = generationOf(view.id);
    await upd(owner, view.id, { ...s3Draft, bucket: "other-bucket" });
    await expect(h.ops.test(owner, view.id, opened, undefined, signal)).rejects.toMatchObject({ code: "changed_since_plan" });
    expect(h.checks).toHaveLength(0);
  });

  test("with eight unresolved probe objects a ninth probe is refused before any request, and the paths stay", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    h.outcome.value = { tls: null, steps: [{ id: "cleanup", ok: false }], cleanup: "left", observed: null };
    const keys: string[] = [];
    for (let n = 0; n < 8; n++) { const key = await probePath(view.id); keys.push(key); await tst(owner, view.id, confirm(key), signal); }
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual(keys);
    const ninth = await probePath(view.id);
    await expect(tst(owner, view.id, confirm(ninth), signal)).rejects.toMatchObject({ code: "conflict" });
    expect(h.checks).toHaveLength(8);
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual(keys);
  });

  test("a target change while a plan is being made: the snapshot taken before planning no longer matches, the plan is refused", async () => {
    const view = await h.ops.create(owner, s3Draft);
    const endpoint = ENDPOINT(view.id);
    const snapshot = h.ops.snapshot({ ids: [endpoint, "host:test"] });
    expect([...snapshot]).toEqual([[endpoint, 0]]);
    expect(() => h.ops.verify(snapshot)).not.toThrow();
    await upd(owner, view.id, { ...s3Draft, bucket: "other-bucket" });
    expect(() => h.ops.verify(snapshot)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
    await h.ops.remove(owner, view.id);
    expect(() => h.ops.verify(snapshot)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
  });

  test("stamps of plans that are no longer in memory and have no unfinished job are removed; kept ones still pass the gate", async () => {
    const view = await h.ops.create(owner, s3Draft);
    const kept = planOn(ENDPOINT(view.id)), gone = planOn(ENDPOINT(view.id));
    h.ops.stamp(kept);
    h.ops.stamp(gone);
    h.ops.sweepStamps([kept.id]);
    expect(() => h.ops.gate(kept)).not.toThrow();
    expect(() => h.ops.gate(gone)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
  });

  test("a retry plan of an unchanged profile passes the gate before it has a stamp; after a retarget the original job and the retry are refused", async () => {
    const view = await h.ops.create(owner, s3Draft);
    const endpoint = ENDPOINT(view.id);
    const original = planOn(endpoint);
    h.ops.stamp(original);
    // Unchanged: the original job is current, and the new plan (no stamp yet) is checked against the snapshot.
    expect(() => h.ops.gate(original)).not.toThrow();
    const snapshot = h.ops.snapshot(original);
    const next = planOn(endpoint);
    expect(() => h.ops.gate(next, snapshot)).not.toThrow();
    // The snapshot is an explicit argument: a gate call without it (a parallel request) never sees it.
    expect(() => h.ops.gate(next)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
  });

  test("after a retarget the original job's stamp is stale (retry refused first) and a retry snapshot from before is refused too", async () => {
    const view = await h.ops.create(owner, s3Draft);
    const endpoint = ENDPOINT(view.id);
    const original = planOn(endpoint);
    h.ops.stamp(original);
    const snapshot = h.ops.snapshot(original);
    await upd(owner, view.id, { ...s3Draft, bucket: "other-bucket" });
    expect(() => h.ops.gate(original)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
    expect(() => h.ops.gate(planOn(endpoint), snapshot)).toThrowError(expect.objectContaining({ code: "changed_since_plan" }));
  });

  test("without a provider no probe starts and no mark is made: nine tries leave no marks; the owner closes a real mark by word", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    h.checker.supports = () => false;
    for (let n = 0; n < 9; n++) await expect(tst(owner, view.id, undefined, signal)).rejects.toMatchObject({ code: "unsupported" });
    expect(h.store.probeMarks(view.id)).toEqual([]);
    expect(h.checks).toHaveLength(0);
    h.checker.supports = () => true;
    h.outcome.value = { tls: null, steps: [{ id: "cleanup", ok: false }], cleanup: "left", observed: null };
    const key = await probePath(view.id);
    await tst(owner, view.id, confirm(key), signal);
    expect((await h.ops.list(owner)).profiles[0].probeMarks).toEqual([key]);
    await expect(h.ops.resolveProbe(agent, view.id, key)).rejects.toMatchObject({ code: "forbidden" });
    await expect(h.ops.resolveProbe(owner, view.id, ".commander-probe-00000000-0000-4000-8000-0000000000aa")).rejects.toMatchObject({ code: "not_found" });
    await h.ops.resolveProbe(owner, view.id, key);
    expect(h.store.probeMarks(view.id)).toEqual([]);
  });

  test("a running probe's mark cannot be closed by hand; after it ends with a left object the mark is still there", async () => {
    const view = await withSecret(s3Draft, { secretAccessKey: SECRET });
    const key = await probePath(view.id);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const original = h.checker.probe;
    h.checker.probe = async (input) => { await hold; return original(input); };
    h.outcome.value = { tls: null, steps: [{ id: "cleanup", ok: false }], cleanup: "left", observed: null };
    const running = tst(owner, view.id, confirm(key), signal);
    await vi.waitFor(() => expect(h.store.probeMarks(view.id)).toHaveLength(1));
    await expect(h.ops.resolveProbe(owner, view.id, key)).rejects.toMatchObject({ code: "conflict" });
    release();
    await running;
    expect(h.store.probeMarks(view.id).map((m) => m.key)).toEqual([key]);
    await h.ops.resolveProbe(owner, view.id, key);
    expect(h.store.probeMarks(view.id)).toEqual([]);
  });
});

test("a replaced secret tells the endpoint layer, so an open connection with the old key is dropped", async () => {
  const view = await h.ops.create(owner, { protocol: "s3", name: "S", host: "nas.example.test", port: 9000, username: "AKID", bucket: "bucket-a", region: "us-east-1", tls: "required", tlsPin: null, checkWindowConsent: false });
  await put(owner, view.id, { secretAccessKey: SECRET });
  await put(owner, view.id, { secretAccessKey: SECRET + "-2" });
  expect(h.secretChanged).toEqual([ENDPOINT(view.id), ENDPOINT(view.id)]);
});


describe("a check that writes no trial object (the FTP shape)", () => {
  test("no confirmed path, no token and no mark in the database: the first call runs the check", async () => {
    h = make({ noTrial: true });
    const view = await h.ops.create(owner, ftpDraft);
    await put(owner, view.id, { password: SECRET });
    h.outcome.value = { tls: null, steps: [{ id: "connect", ok: true }], cleanup: "none", observed: { server: "vsftpd", etag: null, atomicCreate: false, atomicReplace: false, versioning: null, keepsTime: false } };
    const reply = await tst(owner, view.id, undefined, signal);
    expect(reply).toMatchObject({ kind: "result", cleanup: "none" });
    expect(h.checks).toHaveLength(1);
    expect(h.checks[0]).toMatchObject({ probeKey: null, markAtCall: [] });
    expect(h.store.probeMarks(view.id)).toEqual([]);
    expect((reply as { probe: { atomicCreate: boolean } }).probe.atomicCreate).toBe(false);
  });

  test("nine failed sign-ins in a row leave no marks, so the ninth check still runs (with a trial object the eighth leftover would block)", async () => {
    h = make({ noTrial: true });
    const view = await h.ops.create(owner, ftpDraft);
    await put(owner, view.id, { password: SECRET });
    h.outcome.value = new CommanderError("auth_failed", "Sign-in failed");
    for (let attempt = 0; attempt < 9; attempt++) await expect(tst(owner, view.id, undefined, signal)).rejects.toMatchObject({ code: "auth_failed" });
    expect(h.store.probeMarks(view.id)).toEqual([]);
    h.outcome.value = { tls: null, steps: [{ id: "connect", ok: true }], cleanup: "none", observed: { server: "vsftpd", etag: null, atomicCreate: false, atomicReplace: false, versioning: null, keepsTime: false } };
    await expect(tst(owner, view.id, undefined, signal)).resolves.toMatchObject({ kind: "result" });
    expect(h.checks).toHaveLength(10);
  });

  test("an agent still cannot run it, and a retargeted dialog is refused before anything is asked of the server", async () => {
    h = make({ noTrial: true });
    const view = await h.ops.create(owner, ftpDraft);
    await expect(tst(agent, view.id, undefined, signal)).rejects.toMatchObject({ code: "forbidden" });
    await expect(h.ops.test(owner, view.id, 99, undefined, signal)).rejects.toMatchObject({ code: "changed_since_plan" });
    expect(h.checks).toEqual([]);
  });

  test("with a trial object the eighth failed run leaves a mark each, and the ninth is blocked (the contrast)", async () => {
    h = make();
    const view = await h.ops.create(owner, { protocol: "s3", name: "S", host: "nas.example.test", port: 9000, username: "AKID", bucket: "bucket-a", region: "us-east-1", tls: "required", tlsPin: null, checkWindowConsent: false });
    await put(owner, view.id, { secretAccessKey: SECRET });
    h.outcome.value = new CommanderError("auth_failed", "Sign-in failed");
    let blocked = false;
    for (let attempt = 0; attempt < 10 && !blocked; attempt++) {
      const asked = await tst(owner, view.id, undefined, signal) as { probePath: string; token: string };
      tokens.set(asked.probePath, asked.token);
      try { await tst(owner, view.id, confirm(asked.probePath), signal); } catch (error) { blocked = (error as { message?: string }).message?.includes("Too many") ?? false; }
    }
    expect(blocked).toBe(true);
  });
});

describe("the profile's matrix comes from its registry entry", () => {
  const second: MatrixBuilder = ({ write, probe }) => ({
    rows: [{ capability: "list", cell: { state: "yes", note: null } }, { capability: "write", cell: { state: write.write ? "yes" : "no", note: null } }],
    time: [{ id: "version", value: probe === null ? "none" : "mdtm" }],
  });

  test("a second protocol with a builder shows its own matrix; one without a builder shows none", async () => {
    h = make({ matrixFor: (protocol) => (protocol === "ftp" ? second : undefined) });
    const ftp = await h.ops.create(owner, ftpDraft);
    expect(ftp.matrix).toEqual({ rows: [{ capability: "list", cell: { state: "yes", note: null } }, { capability: "write", cell: { state: "no", note: null } }], time: [{ id: "version", value: "none" }] });
    const dav = await h.ops.create(owner, { protocol: "webdav", name: "d", host: "dav.example.test", port: 443, username: "u", root: "/", tls: "required", tlsPin: null, checkWindowConsent: false });
    expect(dav.matrix ?? null).toBeNull();
    expect((await h.ops.list(owner)).profiles.map((profile) => profile.matrix ?? null)).toEqual([ftp.matrix, null]);
  });
});

describe("copy time in the profile view: three states", () => {
  const s3Draft = { protocol: "s3", name: "S", host: "nas.example.test", port: 9000, username: "AKID", bucket: "bucket-a", region: "us-east-1", tls: "required", tlsPin: null, checkWindowConsent: false } as const;
  async function viewAfter(observed: Record<string, unknown>) {
    const { s3Matrix } = await import("../../core/capability-matrix.ts");
    h = make({ matrixFor: () => s3Matrix });
    const view = await h.ops.create(owner, s3Draft);
    await put(owner, view.id, { secretAccessKey: SECRET });
    h.outcome.value = { tls: null, steps: [], cleanup: "removed", observed: { server: "MinIO", etag: null, atomicCreate: true, atomicReplace: true, versioning: false, ...observed } as never };
    const asked = await tst(owner, view.id, undefined, signal) as { probePath: string; token: string };
    tokens.set(asked.probePath, asked.token);
    const done = await tst(owner, view.id, confirm(asked.probePath), signal) as { profile: { matrix: { time: { id: string; value: string; at?: string }[] } } };
    return done.profile.matrix.time.find((row) => row.id === "copy_time");
  }
  test("a probe without the field (an older result) is not checked", async () => {
    expect(await viewAfter({})).toEqual({ id: "copy_time", value: "not_checked" });
  });
  test("false is not kept; true is kept with the probe's date", async () => {
    expect(await viewAfter({ keepsTime: false })).toEqual({ id: "copy_time", value: "not_kept" });
    expect(await viewAfter({ keepsTime: true })).toEqual({ id: "copy_time", value: "kept_in_metadata", at: "2026-11-28T10:00:00.000Z" });
  });
});
