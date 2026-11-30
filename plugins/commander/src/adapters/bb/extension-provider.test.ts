import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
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

  it("reopens a legacy database with its profile metadata and admits extension kinds", () => {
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
      db.prepare("INSERT INTO connection_profiles (id, protocol, json, created_at) VALUES (?, 'fixture-ro', '{}', '2026-11-30')").run("fixture");
      expect(store.meta("fixture")).toEqual({ generation: 0, revision: 0, secretAt: null });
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

async function installedReadOnly() {
  const { extensionFixture, writeReadOnlyPackage } = await import("./testing/extension-package.ts");
  const { createExtensionStore } = await import("./extension-store.ts");
  const { join } = await import("node:path");
  const fixture = extensionFixture();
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
  if (!("config" in base)) throw new Error("expected extension profile");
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
