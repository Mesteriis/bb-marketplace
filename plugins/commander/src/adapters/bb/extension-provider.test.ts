import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { ConnectionProfile, ProfileDraft, parseSecretRef } from "../../core/connection-profile.ts";
import { ExtensionManifest } from "../../core/extension/manifest.ts";
import { ExtMethods } from "../../core/wire/extension-protocol.ts";
import { createProfileStore } from "./profile-store-sqlite.ts";
import { MIGRATIONS } from "./migrations.ts";
import { runProviderConformance } from "./testing/provider-conformance.ts";

const id = "00000000-0000-4000-8000-000000000001";
const profile = {
  protocol: "fixture-ro", name: "Fixture", host: "fixture.test", port: 443, username: "reader",
  tls: "required", tlsPin: null, plaintextConsent: false, config: { repository: "sample", depth: 2, hidden: false },
};
const manifest = {
  id: "test.fixture", name: "Fixture", author: "Fixtures", description: "Test provider", permissions: [], version: "1.0.0", api: "1", entry: { kind: "node", main: "index.mjs" },
  contributes: { providers: [{ kind: "fixture-ro", title: "Fixture", capabilities: {}, profileSchema: { access: { type: "secret" } } }] },
};

describe("extension provider profiles", () => {
  it("parses public profile fields and an extension reference", () => {
    expect(ProfileDraft.safeParse(profile).success).toBe(true);
    expect(parseSecretRef("cmdr:v1:fixture-ro:00000000-0000-4000-8000-000000000001:00000000000000000000000000000002"))
      .toEqual({ protocol: "fixture-ro", profileId: "00000000-0000-4000-8000-000000000001", generation: "00000000000000000000000000000002" });
  });

  it("rejects unsupported field types in a provider manifest", () => {
    const value = structuredClone(manifest);
    value.contributes.providers[0].profileSchema.access.type = "object";
    const valid = ExtensionManifest.safeParse(manifest);
    expect(valid.success).toBe(true);
    expect(ExtensionManifest.safeParse(value).success).toBe(false);
  });

  it("preserves all four built-in profiles and the S38 network shape alongside addressless profiles", () => {
    const db = new Database(":memory:");
    try {
      const legacy = MIGRATIONS.findIndex((migration) => migration.includes("CREATE TABLE IF NOT EXISTS connection_profiles"));
      for (const sql of MIGRATIONS.slice(0, legacy + 1)) db.exec(sql);
      const insert = db.prepare("INSERT INTO connection_profiles VALUES (?, ?, ?, 4, 5, NULL, NULL, '2026-11-30')");
      const base = {
        name: "Legacy", host: "fixture.test", port: 443, username: "reader", secretRef: null, probe: null,
        target: "0".repeat(64), checkWindowConsent: false, createdAt: "2026-11-30T00:00:00.000Z",
      };
      const legacyProfiles = [
        { ...base, protocol: "s3", id: "00000000-0000-4000-8000-000000000001", bucket: "bucket", region: "region", tls: "required", tlsPin: null },
        { ...base, protocol: "webdav", id: "00000000-0000-4000-8000-000000000002", root: "/files", tls: "required", tlsPin: null },
        { ...base, protocol: "smb", id: "00000000-0000-4000-8000-000000000003", domain: null, share: "data", signing: "required", encryption: "required", encryptionConsent: false },
        { ...base, protocol: "ftp", id: "00000000-0000-4000-8000-000000000004", root: "/", tls: "implicit", tlsPin: null, plaintextConsent: false },
      ];
      for (const stored of legacyProfiles) insert.run(stored.id, stored.protocol, JSON.stringify(stored));
      for (const sql of MIGRATIONS.slice(legacy + 1)) db.exec(sql);
      const store = createProfileStore(db);
      expect(store.list()).toEqual(legacyProfiles);
      expect(store.meta("00000000-0000-4000-8000-000000000001")).toEqual({ generation: 4, revision: 5, secretAt: null });
      const prior = {
        id: "00000000-0000-4000-8000-000000000005", protocol: "fixture-ro", name: "Legacy extension",
        host: "fixture.test", port: 443, username: "reader", tls: "required", tlsPin: null, plaintextConsent: false,
        config: {}, extensionId: "test.fixture", secretRef: null, target: "0".repeat(64), probe: null,
        createdAt: "2026-11-30T00:00:00.000Z",
      };
      db.prepare("INSERT INTO connection_profiles (id, protocol, json, created_at) VALUES (?, ?, ?, ?)")
        .run(prior.id, "fixture-ro", JSON.stringify(prior), "2026-11-30");
      const local = {
        id: "00000000-0000-4000-8000-000000000006", protocol: "fixture-ro", name: "Local fixture", address: "none",
        config: {}, extensionId: "test.fixture", secretRef: null, target: "0".repeat(64), probe: null,
        createdAt: "2026-11-30T00:00:00.000Z",
      };
      store.insert(ConnectionProfile.parse(local));
      expect(createProfileStore(db).list()).toEqual([...legacyProfiles, prior, local]);
      expect(store.meta("00000000-0000-4000-8000-000000000006")).toEqual({ generation: 0, revision: 0, secretAt: null });
    } finally { db.close(); }
  });

  it("accepts a lowercase leaf digest in a secret callback", () => {
    const request = ExtMethods["host.secret"].request;
    const params = { profileHandle: "profile", tlsLeafSha256: "a".repeat(64), tlsAuthorized: false };
    expect(request.safeParse({ type: "request", id: 1, method: "host.secret", params }).success).toBe(true);
    expect(request.safeParse({ type: "request", id: 1, method: "host.secret", params: { ...params, tlsLeafSha256: "A".repeat(64) } }).success).toBe(false);
  });
});

it("plans the prepared-data cases without any write conformance cases", async () => {
  const { planConformance } = await import("./testing/provider-conformance.ts");
  const plan = planConformance({
    caps: ["list", "stat", "read", "seek"], caseSensitive: true, tls: false,
    readOnlyFixture: {
      capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" },
      directories: [], missing: { segments: [{ t: "missing" }] }, reads: [],
    },
  });
  expect(plan.run.map(({ name }) => name)).toEqual([
    "probe capabilities", "lists fixture pages and advances the cursor", "stats fixture entries and missing paths", "reads fixture byte ranges",
  ]);
});

const root = { segments: [] };
const alpha = { segments: [{ t: "alpha.txt" }] };
const signal = new AbortController().signal;

async function installedReadOnly(runtime: { idleMs: number; clock: import("./extension-host.ts").Clock } | undefined = undefined) {
  const { extensionFixture, writeReadOnlyPackage } = await import("./testing/extension-package.ts");
  const { createExtensionStore } = await import("./extension-store.ts");
  const { join } = await import("node:path");
  const fixture = extensionFixture(runtime?.idleMs, undefined, runtime?.clock);
  const store = createExtensionStore({ db: fixture.db, dataDir: fixture.data, host: fixture.host });
  await store.install(writeReadOnlyPackage(join(fixture.root, "provider")), signal);
  const ext = await store.enable("test.fixture");
  return { ...fixture, ext, store, writeReadOnlyPackage };
}

runProviderConformance("extension over fd 3", async () => {
  const { ext, host } = await installedReadOnly();
  const { extensionProtocolEntry } = await import("./extension-provider.ts");
  const entry = extensionProtocolEntry(ext, ext.manifest.contributes.providers![0], host);
  let registered = ConnectionProfile.parse({
    ...profile, config: {}, id, extensionId: "test.fixture", target: "0".repeat(64),
    secretRef: null, createdAt: "2026-11-30T00:00:00.000Z", probe: null,
  });
  async function probe(signal_ : AbortSignal) {
    const outcome = await entry.checker.probe({ profile: registered, signal: signal_, secret: null, probeKey: null });
    if (!outcome.observed?.extensionCapabilities) throw new Error("Probe provided no capabilities");
    registered = { ...registered, probe: { ...outcome.observed, at: "2026-11-30T00:00:00.000Z", target: "0".repeat(64) } };
    return outcome.observed.extensionCapabilities;
  }
  await probe(signal);
  const provider = entry.createProvider({
    id: "fixture-ro:00000000-0000-4000-8000-000000000001", uuid: id, profile: registered,
    profiles: { profile: () => registered, async secret() { throw new Error("Unexpected Vault read"); } },
  });
  return {
    provider, probe, root, requests: () => host.journal(ext.id).length,
    gate: { hold: () => { throw new Error("The prepared-data cases do not hold requests"); } },
    async close() { provider.close(); },
  };
}, {
  caps: ["list", "stat", "read", "seek"], caseSensitive: true, tls: false,
  readOnlyFixture: {
    capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" },
    directories: [{ path: root, entries: [
      { name: { t: "alpha.txt" }, kind: "file", size: "6" },
      { name: { t: "beta.txt" }, kind: "file", size: "6" },
    ] }],
    missing: { segments: [{ t: "missing" }] },
    reads: [
      { path: alpha, offset: "2", length: 3, base64: "Y2Rl" },
      { path: alpha, offset: "5", length: 4, base64: "Zg==" },
    ],
  },
});

it("refuses a credential callback from a different extension with a foreign handle", async () => {
  const { root: dir, host, ext, store, writeReadOnlyPackage } = await installedReadOnly();
  const { join } = await import("node:path");
  await store.install(writeReadOnlyPackage(join(dir, "other"), "other-ro", "test.other"), signal);
  const other = await store.enable("test.other");
  let allow: () => void;
  let admitted: () => void;
  const pending = new Promise<void>((resolve) => { admitted = resolve; });
  const release = new Promise<void>((resolve) => { allow = resolve; });
  const expected = { capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" } };
  const original = host.call(ext, "provider.probe", {
    provider: { kind: "fixture-ro", profileHandle: "original-live-handle", config: { testSecret: true } },
  }, signal, { serve: { async secret() {
    admitted();
    await release;
    return new TextEncoder().encode(JSON.stringify({ token: "fixture-vault-token" }));
  } } });
  try {
    await Promise.race([pending, original]);
    let reads = 0;
    await expect(host.call(other, "provider.probe", { provider: {
      kind: "other-ro", profileHandle: "other-live-handle", config: { testSecret: true, foreignHandle: "original-live-handle" },
    } }, signal, { serve: { secret() { reads++; return new Uint8Array([0]); } } })).resolves.toEqual(expected);
    expect(reads).toBe(0);
  } finally { allow!(); }
  await expect(original).resolves.toEqual(expected);
});

it("reserves a kind even when another installation races for it", async () => {
  const { extensionFixture, writeReadOnlyPackage } = await import("./testing/extension-package.ts");
  const { createExtensionStore } = await import("./extension-store.ts");
  const { join } = await import("node:path");
  const { root: dir, db, data, host } = extensionFixture();
  const store = createExtensionStore({ db, dataDir: data, host });
  const results = await Promise.allSettled([
    store.install(writeReadOnlyPackage(join(dir, "first")), signal),
    store.install(writeReadOnlyPackage(join(dir, "second"), "fixture-ro", "test.other"), signal),
  ]);
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  expect(results.find(({ status }) => status === "rejected")).toMatchObject({ reason: { code: "already_exists" } });
  expect(store.list()).toHaveLength(1);
});

it.each([
  { name: "matching pin", tls: "required", pin: "a", consent: false, authorized: false, secretReads: 1 },
  { name: "wrong pin", tls: "required", pin: "b", consent: false, authorized: false, secretReads: 0 },
  { name: "self-signed without a pin", tls: "required", pin: null, consent: false, authorized: false, secretReads: 0 },
  { name: "open channel without consent", tls: "none", pin: null, consent: false, authorized: false, secretReads: 0 },
  { name: "open channel with consent", tls: "none", pin: null, consent: true, authorized: false, secretReads: 1 },
] as const)("enforces $name before requesting a Vault secret over fd 3", async ({ tls, pin, consent, authorized, secretReads }) => {
  const { ext, host } = await installedReadOnly();
  const { extensionProtocolEntry } = await import("./extension-provider.ts");
  const entry = extensionProtocolEntry(ext, ext.manifest.contributes.providers![0], host);
  const base = ConnectionProfile.parse({
    ...profile, id, extensionId: "test.fixture", target: "0".repeat(64),
    createdAt: "2026-11-30T00:00:00.000Z", probe: null, secretRef: null,
    config: { testSecret: true, authorized },
  });
  if (!("config" in base) || base.address === "none") throw new Error("expected network extension profile");
  let reads = 0;
  const result = entry.checker.probe({
    profile: { ...base, tls, tlsPin: pin ? { certPem: "fixture", sha256: pin.repeat(64) } : null, plaintextConsent: consent },
    signal, secret: null, probeKey: null,
    async getSecret() { reads++; return { fields: { token: "fixture-vault-token" } }; },
  });
  if (secretReads === 1) await expect(result).resolves.toMatchObject({ observed: { extensionCapabilities: { seek: "yes" } } });
  else await expect(result).rejects.toMatchObject({ code: "connection_failed", reason: "tls_rejected" });
  expect(reads).toBe(secretReads);
});

it.each([
  { name: "missing TLS evidence", config: { attest: false }, pin: "a", tls: "required", accepted: false },
  { name: "wrong leaf", config: { leaf: "b" }, pin: "a", tls: "required", accepted: false },
  { name: "matching leaf", config: { authorized: false }, pin: "a", tls: "required", accepted: true },
  { name: "untrusted chain", config: { authorized: false }, pin: null, tls: "required", accepted: false },
  { name: "plaintext with no consent", config: {}, pin: null, tls: "none", accepted: false },
] as const)("enforces $name even when no secret is requested", async ({ config, pin, tls, accepted }) => {
  const { ext, host } = await installedReadOnly();
  const { extensionProtocolEntry } = await import("./extension-provider.ts");
  const entry = extensionProtocolEntry(ext, ext.manifest.contributes.providers![0], host);
  const registered = ConnectionProfile.parse({
    ...profile, config, id, extensionId: "test.fixture", target: "0".repeat(64),
    secretRef: null, createdAt: "2026-11-30T00:00:00.000Z", probe: null,
    tlsPin: pin ? { certPem: "fixture", sha256: pin.repeat(64) } : null,
  });
  if (!("config" in registered) || registered.address === "none") throw new Error("expected network extension profile");
  const connection = entry.createProvider({
    uuid: id, id: "fixture-ro:00000000-0000-4000-8000-000000000001",
    profile: { ...registered, tls }, profiles: { profile: () => registered, async secret() { throw new Error("Unexpected Vault read"); } },
  });
  try {
    const result = connection.list(root, { cursor: null, limit: 1 }, signal);
    if (accepted) await expect(result).resolves.toMatchObject({ entries: [{ name: { t: "alpha.txt" } }], cursor: "1" });
    else await expect(result).rejects.toMatchObject({ code: "connection_failed", reason: "tls_rejected" });
  } finally { connection.close(); }
});

it("binds a lease to the installed revision and refuses it after release", async () => {
  const { root: dir, store, writeReadOnlyPackage } = await installedReadOnly();
  const { join } = await import("node:path");
  const old = store.provider("fixture-ro")!;
  const lease = store.acquire(old.id, old.providerRevision);
  try {
    await store.update(old.id, writeReadOnlyPackage(join(dir, "next"), "fixture-ro", old.id, "2.0.0"), signal);
    expect(() => store.acquire(old.id, old.providerRevision)).toThrow(/Extension request failed/);
  } finally { await lease.release(); }
  await expect(lease.call("provider.probe", {}, signal)).rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
});

it.each(["update", "rollback", "disable"] as const)("holds the running copy's provider during %s", async (change) => {
  const { randomUUID } = await import("node:crypto");
  const { join } = await import("node:path");
  const { createEndpoints } = await import("./endpoints.ts");
  const { createProtocolRegistry } = await import("./protocol-registry.ts");
  const { extensionProtocolEntry } = await import("./extension-provider.ts");
  const { JobRunner } = await import("../../core/job-runner.ts");
  const { buildPlan } = await import("../../core/planner.ts");
  const { MemoryJobStore } = await import("../../core/testing/memory-job-store.ts");
  const { FakeProvider } = await import("../../core/testing/fake-provider.ts");
  const { root: dir, host, store, writeReadOnlyPackage } = await installedReadOnly();
  const registered = ConnectionProfile.parse({
    ...profile, config: {}, id, extensionId: "test.fixture", target: "0".repeat(64), secretRef: null,
    createdAt: "2026-11-30T00:00:00.000Z", probe: null,
  });
  const endpoint = "fixture-ro:00000000-0000-4000-8000-000000000001";
  const entered = Promise.withResolvers<void>(), continueRead = Promise.withResolvers<void>();
  const registry = createProtocolRegistry([], {
    kinds: () => ["fixture-ro"],
    get() {
      const ext = store.provider("fixture-ro")!;
      const entry = extensionProtocolEntry(ext, ext.manifest.contributes.providers![0], {
        call: (ref, method, params, signal, options) => store.callVersion(ref.id, ref.version, method, params, signal, options),
        acquire: () => store.acquire(ext.id, ext.providerRevision),
      });
      const create = entry.createProvider;
      entry.createProvider = (env) => {
        const provider = create(env);
        const read = provider.read;
        provider.read = async (...args) => { entered.resolve(); await continueRead.promise; return read(...args); };
        return provider;
      };
      return entry;
    },
  });
  const endpoints = createEndpoints({ hosts: { experimental_client: () => ({}) } } as never, undefined, {
    views: () => [], has: (key) => key === endpoint, profile: () => registered, registry,
    async secret() { throw new Error("Unexpected Vault read"); },
  });
  const target = new FakeProvider("host:target");
  const jobs = new MemoryJobStore();
  const deps = {
    provider: (key: string) => key === endpoint ? endpoints.provider(key) : target,
    protectedPathsFor: () => [], limits: { maxItems: 10, maxDepth: 10 },
    now: () => new Date("2026-11-30T00:00:00.000Z"), uuid: randomUUID,
  };
  const runner = new JobRunner({
    ...deps, store: jobs, onEvent() {},
    withConnections: (action: () => Promise<void>) => endpoints.withConnections ? endpoints.withConnections(action) : action(),
  });
  try {
    if (change === "rollback") await store.update("test.fixture", writeReadOnlyPackage(join(dir, "next"), "fixture-ro", "test.fixture", "2.0.0"), signal);
    const plan = await buildPlan({
      kind: "copy", sources: [{ endpoint, path: alpha }], targetDir: { endpoint: "host:target", path: root },
      newName: null, conflictPolicy: "ask", verify: "size", initiator: { kind: "owner" },
    }, deps, signal);
    const job = await runner.submit(plan);
    await entered.promise;
    if (change === "update") await store.update("test.fixture", writeReadOnlyPackage(join(dir, "next"), "fixture-ro", "test.fixture", "2.0.0"), signal);
    else if (change === "rollback") await store.rollback("test.fixture");
    else await store.disable("test.fixture");
    if (change !== "disable") await endpoints.provider(endpoint).stat(alpha, signal);
    continueRead.resolve();
    if (change === "disable") {
      await vi.waitFor(async () => expect(await jobs.get(job.id)).toMatchObject({
        state: "failed", items: [{ outcome: "failed", code: "extension_failed", reason: "disabled" }],
      }));
      return;
    }
    await vi.waitFor(async () => expect((await jobs.get(job.id))?.state).toBe("completed"));
    const lines = host.journal("test.fixture");
    const [oldVersion, newVersion] = change === "rollback" ? ["2.0.0", "1.0.0"] : ["1.0.0", "2.0.0"];
    expect(lines.some(({ version, text }) => version === oldVersion && text.includes("provider.read"))).toBe(true);
    expect(lines.some(({ version, text }) => version === newVersion && text.includes("provider.stat"))).toBe(true);
    await vi.waitFor(() => expect(host.state("test.fixture", oldVersion)).toBe("stopped"));
  } finally {
    continueRead.resolve();
    await runner.shutdown();
    await endpoints.close();
  }
});

it("accepts a secret callback only on its leased package revision during update", async () => {
  const { root: dir, store, writeReadOnlyPackage } = await installedReadOnly();
  const { join } = await import("node:path");
  const old = store.provider("fixture-ro")!;
  const lease = store.acquire(old.id, old.providerRevision);
  const getSecret = vi.fn(() => new TextEncoder().encode(JSON.stringify({ token: "fixture-vault-token" })));
  const params = { provider: { kind: "fixture-ro", profileHandle: "same-handle", config: { testSecret: true } } };
  const options = { serve: { providerRevision: old.providerRevision, secret: getSecret } };
  try {
    await store.update(old.id, writeReadOnlyPackage(join(dir, "next"), "fixture-ro", old.id, "2.0.0"), signal);
    const next = store.provider("fixture-ro")!;
    await expect(store.callVersion(next.id, next.version, "provider.probe", params, signal, options))
      .rejects.toMatchObject({ code: "auth_failed" });
    expect(getSecret).not.toHaveBeenCalled();
    await expect(lease.call("provider.probe", params, signal, options))
      .resolves.toMatchObject({ capabilities: { seek: "yes" } });
    expect(getSecret).toHaveBeenCalledTimes(1);
  } finally { await lease.release(); }
  await expect(lease.call("provider.probe", params, signal, options)).rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
  expect(getSecret).toHaveBeenCalledTimes(1);
});

it("does not revive a revoked lease when the same revision is enabled again", async () => {
  const { store } = await installedReadOnly();
  const installed = store.provider("fixture-ro")!;
  const lease = store.acquire(installed.id, installed.providerRevision);
  const params = { provider: { kind: "fixture-ro", profileHandle: "old", config: {} } };
  try {
    await store.disable(installed.id);
    await store.enable(installed.id);
    await expect(lease.call("provider.probe", params, signal)).rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
  } finally { await lease.release(); }
});

it("stops an idle revision after a job and a list even while its endpoint stays cached", async () => {
  const { createEndpoints } = await import("./endpoints.ts");
  const { createProtocolRegistry } = await import("./protocol-registry.ts");
  const { extensionProtocolEntry } = await import("./extension-provider.ts");
  const timers = new Map<symbol, { due: number; run(): void }>();
  let now = 0;
  const advance = (ms: number) => {
    now += ms;
    for (const [key, task] of [...timers]) if (task.due <= now) { timers.delete(key); task.run(); }
  };
  const { store, host } = await installedReadOnly({
    idleMs: 200, clock: { after(ms, run) {
      const key = Symbol();
      timers.set(key, { due: now + ms, run });
      return () => { timers.delete(key); };
    } },
  });
  const installed = store.provider("fixture-ro")!;
  const entry = extensionProtocolEntry(installed, installed.manifest.contributes.providers![0], {
    call: (ref, method, params, signal, options) => store.callVersion(ref.id, ref.version, method, params, signal, options),
    acquire: () => store.acquire(installed.id, installed.providerRevision),
  });
  const saved = ConnectionProfile.parse({
    ...profile, config: {}, id, extensionId: "test.fixture", target: "0".repeat(64), secretRef: null,
    createdAt: "2026-11-30T00:00:00.000Z", probe: null,
  });
  const endpoint = "fixture-ro:00000000-0000-4000-8000-000000000001";
  const endpoints = createEndpoints({ hosts: { experimental_client: () => ({}) } } as never, undefined, {
    views: () => [], has: (key) => key === endpoint, profile: () => saved,
    registry: createProtocolRegistry([entry]), async secret() { throw new Error("Unexpected Vault read"); },
  });
  try {
    const cached = endpoints.provider(endpoint);
    const list = (provider: ReturnType<typeof endpoints.provider>) => provider.list(root, { cursor: null, limit: 1 }, signal);
    await expect(list(cached)).resolves.toMatchObject({ cursor: "1" });
    await endpoints.withConnections(async () => {
      await expect(list(endpoints.provider(endpoint))).resolves.toMatchObject({ cursor: "1" });
      advance(200);
      expect(host.state("test.fixture", "1.0.0")).toBe("ready");
    });
    advance(199);
    expect(host.state("test.fixture", "1.0.0")).toBe("ready");
    advance(1);
    await vi.waitFor(() => expect(host.state("test.fixture", "1.0.0")).toBe("stopped"));
    expect(endpoints.provider(endpoint)).toBe(cached);
  } finally { await endpoints.close(); }
});

it("finishes only a list admitted before update on the old revision, including its secret callback", async () => {
  const { join } = await import("node:path");
  const { extensionProtocolEntry } = await import("./extension-provider.ts");
  const { store, host, root: dir, writeReadOnlyPackage } = await installedReadOnly();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let vaultReads = 0;
  const saved = ConnectionProfile.parse({
    ...profile, config: { listSecret: true }, id, extensionId: "test.fixture", target: "0".repeat(64),
    secretRef: "cmdr:v1:fixture-ro:00000000-0000-4000-8000-000000000001:00000000000000000000000000000001",
    createdAt: "2026-11-30T00:00:00.000Z", probe: null,
  });
  const get = () => {
    const installed = store.provider("fixture-ro")!;
    return extensionProtocolEntry(installed, installed.manifest.contributes.providers![0], {
      call: (ref, method, params, signal, options) => store.callVersion(ref.id, ref.version, method, params, signal, options),
      acquire: () => store.acquire(installed.id, installed.providerRevision),
    }).createProvider({
      id: "fixture-ro:00000000-0000-4000-8000-000000000001", uuid: id, profile: saved,
      profiles: { profile: () => saved, async secret() {
        if (++vaultReads === 1) { started.resolve(); await release.promise; }
        return { fields: { token: "fixture-vault-token" } };
      } },
    });
  };
  const old = get();
  const pending = old.list(root, { cursor: null, limit: 1 }, signal);
  void pending.catch(() => {});
  try {
    await Promise.race([started.promise, pending]);
    await store.update("test.fixture", writeReadOnlyPackage(join(dir, "next"), "fixture-ro", "test.fixture", "2.0.0"), signal);
    const fresh = get();
    try {
      await expect(old.list(root, { cursor: null, limit: 1 }, signal)).rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
      await expect(fresh.list(root, { cursor: null, limit: 1 }, signal)).resolves.toMatchObject({ cursor: "1" });
    } finally { fresh.close(); }
    release.resolve();
    await expect(pending).resolves.toMatchObject({ cursor: "1" });
    expect(vaultReads).toBe(2);
    await vi.waitFor(() => expect(host.state("test.fixture", "1.0.0")).toBe("stopped"));
    // fd 3 replies can arrive before stderr. Closing both processes also
    // flushes any bytes still buffered by the secret filter.
    await host.shutdown();
    expect(host.journal("test.fixture").filter(({ text }) => text.includes("provider.list")).map(({ version }) => version).sort())
      .toEqual(["1.0.0", "2.0.0"]);
  } finally {
    release.resolve();
    await pending.catch(() => {});
    old.close();
  }
});

it("reads a provider manifest without address as network", () => {
  expect(ExtensionManifest.parse(manifest).contributes.providers?.[0]).toMatchObject({ address: "network" });
});

it("accepts an addressless draft and rejects every network field", () => {
  const value = { protocol: "fixture-ro", name: "Local fixture", address: "none", config: { repository: "/fixture" } };
  expect(ProfileDraft.safeParse(value)).toMatchObject({ success: true, data: value });
  for (const [key, field] of Object.entries({
    host: "fixture.test", port: 443, username: "reader", tls: "required", tlsPin: null, plaintextConsent: false,
  })) {
    expect(ProfileDraft.safeParse({ ...value, [key]: field }).success).toBe(false);
  }
});
