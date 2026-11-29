// End to end for FTP: a profile entered by the owner, its check (profile_test), then the endpoint layer builds the provider
// from the registry and a copy goes through. Everything between the profile store and the wire is real; the server is the fake.
import Database from "better-sqlite3";
import { runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";
import { afterEach, expect, it } from "vitest";
import type { SecretEnvelope } from "../../core/connection-profile.ts";
import type { Initiator } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { createAgentGrants } from "./agent-grants.ts";
import { createEndpoints } from "./endpoints.ts";
import { ftpProtocol } from "./ftp-endpoint.ts";
import { MIGRATIONS } from "./migrations.ts";
import { createProfileOperations } from "./profile-ops.ts";
import { createProfileStore } from "./profile-store-sqlite.ts";
import { createProtocolRegistry } from "./protocol-registry.ts";
import { startFakeFtpServer, type FakeFtpServer } from "./testing/fake-ftp-server.ts";
import { VaultError, type VaultClient } from "./vault-client.ts";

const owner: Initiator = { kind: "owner" };
const signal = new AbortController().signal;
const servers: FakeFtpServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

function operations() {
  const db = new Database(":memory:");
  runPluginStorageMigrations(db, MIGRATIONS);
  const store = createProfileStore(db);
  const records = new Map<string, SecretEnvelope>();
  const vault: VaultClient = {
    async put(ref, envelope) { records.set(ref, envelope); },
    async get(ref) { const found = records.get(ref); if (!found) throw new VaultError("credential_missing"); return found; },
    async remove(ref) { records.delete(ref); },
  };
  const kv = new Map<string, unknown>();
  const registry = createProtocolRegistry([ftpProtocol]);
  let n = 0;
  const ops = createProfileOperations({
    store, vault, grants: createAgentGrants({ get: async (key: string) => kv.get(key), set: async (key: string, value: unknown) => { kv.set(key, value); } } as never),
    checker: registry.checker, now: () => new Date("2026-11-29T10:00:00Z"),
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, generation: () => String(++n).padStart(32, "0"),
    onInvalidate: async () => {}, onChange: () => {}, log: () => {},
  });
  return { ops, store, registry };
}

it("profile → check (no write, pin offered) → pin → endpoint from the registry → a copy, with the consent, lands on the server", async () => {
  const fake = await startFakeFtpServer({ files: { "/media/a.txt": { data: "abc" } } });
  servers.push(fake);
  const { ops, store, registry } = operations();
  const view = await ops.create(owner, {
    protocol: "ftp", name: "FTP", host: "127.0.0.1", port: fake.port, username: "fixture-user", root: "/", tls: "explicit", tlsPin: null,
    plaintextConsent: false, checkWindowConsent: true,
  });
  await ops.setSecret(owner, view.id, { password: "fixture-password" }, store.meta(view.id)!.generation, signal);

  // The check, without a pin: the certificate is offered, nothing is written, no credential was sent.
  const generation = store.meta(view.id)!.generation;
  const confirm = await ops.test(owner, view.id, generation, undefined, signal);
  if (confirm.kind !== "confirm") throw new Error("expected a confirmation");
  const first = await ops.test(owner, view.id, generation, { probePath: confirm.probePath, token: confirm.token }, signal);
  if (first.kind !== "result") throw new Error("expected a result");
  expect(first.tls?.sha256).toBe(fake.pin);
  expect(first.steps).toEqual([{ id: "tls", ok: false }]);
  expect(first.cleanup).toBe("none");
  expect(fake.credentials() + fake.logins()).toBe(0);

  // The owner pins that certificate; the second check passes, still writing nothing.
  await ops.update(owner, view.id, {
    protocol: "ftp", name: "FTP", host: "127.0.0.1", port: fake.port, username: "fixture-user", root: "/", tls: "explicit",
    tlsPin: { sha256: fake.pin, certPem: fake.certPem }, plaintextConsent: false, checkWindowConsent: true,
  }, store.meta(view.id)!.revision);
  const again = await ops.test(owner, view.id, store.meta(view.id)!.generation, undefined, signal);
  if (again.kind !== "confirm") throw new Error("expected a confirmation");
  const second = await ops.test(owner, view.id, store.meta(view.id)!.generation, { probePath: again.probePath, token: again.token }, signal);
  if (second.kind !== "result") throw new Error("expected a result");
  expect(second.steps.map((step) => step.id)).toContain("list_root");
  expect(second.probe).toMatchObject({ atomicCreate: false, atomicReplace: false });
  expect(fake.commands().map((command) => command.split(" ")[0])).not.toEqual(expect.arrayContaining(["STOR", "MKD", "DELE", "RNTO"]));

  // The endpoint layer: the provider comes from the registry, reads the profile and the secret at use.
  const bb = { hosts: { experimental_client: () => ({ call: async () => { throw new Error("no host"); } }) }, sdk: { hosts: { list: async () => [] }, plugins: { callRpc: async (call: { outputSchema: { parse(value: unknown): unknown } }) => call.outputSchema.parse({ profiles: [] }) } } };
  const endpoints = createEndpoints(bb as never, () => null, {
    views: ops.endpointViews, has: ops.has, profile: ops.profile, secret: ops.secretFor, registry,
  });
  await endpoints.prepare([`ftp:${view.id}`], signal);
  const provider = endpoints.provider(`ftp:${view.id}`);
  expect([...provider.capabilities].sort()).toEqual(["list", "mkdir", "read", "remove", "rename", "seek", "stat", "write"]);
  const names = (await provider.list(parsePosix("/media"), { cursor: null, limit: 10 }, signal)).entries.map((entry) => entry.name);
  expect(names).toEqual([{ t: "a.txt" }]);
  const target = parsePosix("/media/b.txt");
  const session = await provider.openWrite(target, { tempName: { t: ".b.part" }, size: "3" }, signal);
  await session.write(0n, new TextEncoder().encode("xyz"), signal);
  await session.commit({ replace: false, expectTarget: null }, signal);
  expect(fake.read("/media/b.txt")?.toString()).toBe("xyz");
  await endpoints.close();
});
