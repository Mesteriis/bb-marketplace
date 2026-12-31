import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeReadOnlyPackage } from "./testing/extension-package.ts";
import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import type { BbPluginApi, PluginAgentToolContext } from "@get-bb/plugin-sdk";
import activate from "../../../server.ts";
import { OperationJob } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { createSqliteJobStore } from "./job-store-sqlite.ts";
import { MIGRATIONS } from "./migrations.ts";

const SECRET = "s3cr3t-fixture";
const client = { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal };
const plugin = { experimental_caller: { kind: "plugin", pluginId: "other" }, experimental_signal: new AbortController().signal };
const agent: PluginAgentToolContext = { threadId: "thr_agent", projectId: "project", signal: new AbortController().signal };
const root = parsePosix("/");
const s3 = {
  protocol: "s3", name: "Stand", host: "nas.example.test", port: 19000, username: "AKIDEXAMPLE", bucket: "test-bucket",
  region: "us-east-1", tls: "required", tlsPin: null, checkWindowConsent: false,
} as const;

/** The real activation with a fake BB: Vault is a Map behind callRpc; every other call and every host call is counted. */
async function backend(options: { primaryHost?: boolean; database?: string } = {}) {
  const db = new Database(options.database ?? ":memory:");
  const vault = new Map<string, string>();
  const calls = { vault: [] as string[], other: [] as string[], host: [] as string[] };
  const logs: string[] = [];
  const hub = { profiles: (): unknown => ({ profiles: [] }), ops: [] as string[] };
  let handlers: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>> = {};
  const tools = new Map<string, (input: unknown, ctx: PluginAgentToolContext) => Promise<{ content: { text: string }[] }>>();
  const kv = new Map<string, unknown>();
  const shutdown: (() => Promise<void>)[] = [];
  const serviceSignal = new AbortController();
  let service: Promise<void> | undefined;
  const events = vi.fn();
  activate({
    sdk: {
      system: { config: async () => ({ primaryHostId: options.primaryHost ? "test" : null }) },
      hosts: { list: async () => [{ id: "test", name: "Test host" }] },
      plugins: {
        callRpc: async (call: { pluginId: string; method: string; input: { ref?: string; secret?: string }; outputSchema: { parse(value: unknown): unknown } }) => {
          if (call.pluginId === "makosh-credential-vault") {
            calls.vault.push(call.method);
            if (call.method === "experimental_put") { vault.set(call.input.ref!, call.input.secret!); return call.outputSchema.parse({ stored: true }); }
            if (call.method === "experimental_get") return call.outputSchema.parse({ secret: vault.get(call.input.ref!) ?? null });
            if (call.method === "experimental_remove") return call.outputSchema.parse({ removed: vault.delete(call.input.ref!) });
          }
          calls.other.push(call.method);
          if (call.method === "hub_sftp_profiles") return call.outputSchema.parse(hub.profiles());
          if (call.method === "hub_sftp_open") return call.outputSchema.parse({ channelId: "11111111-1111-4111-8111-111111111111", generation: "0".repeat(32) });
          if (call.method === "hub_sftp_op") {
            hub.ops.push((call.input as { op: string }).op);
            if ((call.input as { op: string }).op === "realpath") return call.outputSchema.parse({ op: "realpath", path: { text: "/" } });
            throw new Error("unavailable");
          }
          if (call.method === "hub_sftp_close") return call.outputSchema.parse({ closed: true });
          throw new Error("unavailable");
        },
      },
    },
    hosts: { experimental_client: () => ({ call: async (method: string) => { calls.host.push(method); throw new Error("unexpected host call"); } }) },
    storage: {
      database: () => db,
      migrate: (_db: Database.Database, statements: string[]) => statements.forEach((sql) => db.exec(sql)),
      kv: { get: async (key: string) => kv.get(key), set: async (key: string, value: unknown) => { kv.set(key, value); } },
    },
    rpc: { register: (_contract: unknown, methods: typeof handlers) => { handlers = methods; } },
    realtime: { publish: events },
    log: { error: (message: string) => logs.push(message), warn: (message: string) => logs.push(message) },
    background: { service: (_name: string, task: { start(signal: AbortSignal): Promise<void> }) => { service = task.start(serviceSignal.signal); void service.catch(() => {}); } },
    onDispose: (hook: () => Promise<void>) => shutdown.push(hook),
    agents: { configure() {}, registerTool: (tool: { name: string; execute: typeof tools extends Map<string, infer V> ? V : never }) => tools.set(tool.name, tool.execute) },
    cli: { register: () => {} },
  } as unknown as BbPluginApi);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const rpc = (name: string, input: unknown, ctx: unknown = client) => handlers[name](input, ctx);
  const tool = async (name: string, input: unknown): Promise<unknown> => JSON.parse((await tools.get(name)!(input, agent)).content[0].text);
  const total = () => calls.vault.length + calls.other.length + calls.host.length;
  return {
    db, hub, rpc, tool, tools, calls, logs, vault, kv, total, events,
    async dispose() {
      serviceSignal.abort();
      for (const hook of shutdown) await hook();
      await service?.catch(() => {});
      db.close();
    },
  };
}

type Backend = Awaited<ReturnType<typeof backend>>;
async function endpointOf(bb: Backend, draft: Record<string, unknown> = s3) {
  const view = await bb.rpc("profile_create", draft) as { id: string };
  return { id: view.id, endpoint: draft.protocol + ":" + view.id };
}
const metadataGrant = (endpoint: string) => ({ grant: { threadId: "thr_agent", endpoint, scope: root, permissions: ["observe", "read"] } });
const dirRef = (endpoint: string) => ({ ref: { endpoint, path: root } });

test("an owner creates a profile, enters the secret and lists it; the secret reaches only Vault", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    await expect(bb.rpc("profile_set_secret", { id, secret: { secretAccessKey: SECRET }, generation: 0 })).resolves.toEqual({});
    const listed = await bb.rpc("profile_list", {});
    expect(listed).toMatchObject({ profiles: [{ id, protocol: "s3", hasSecret: true, host: "nas.example.test" }] });
    await expect(bb.rpc("endpoints_list", {})).resolves.toMatchObject({
      endpoints: expect.arrayContaining([{ id: endpoint, provider: "s3", hostId: null, label: "Stand", machine: "nas.example.test:19000", readOnly: true, caseSensitive: true }]),
    });
    // The value is in Vault once, wrapped, and nowhere else the test can read.
    expect([...bb.vault.values()].join()).toContain(SECRET);
    const dump = (bb.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[])
      .map((table) => bb.db.prepare(`SELECT * FROM "${table}"`).all());
    expect(JSON.stringify([dump, listed, bb.logs, [...bb.kv.values()]])).not.toContain(SECRET);
  } finally { await bb.dispose(); }
});

test("a failing Vault returns auth_failed (credential unavailable) and the reply carries no secret", async () => {
  const bb = await backend();
  try {
    const { id } = await endpointOf(bb);
    const original = bb.vault.set.bind(bb.vault);
    bb.vault.set = () => { throw new Error("locked " + SECRET); };
    const error = await bb.rpc("profile_set_secret", { id, secret: { secretAccessKey: SECRET }, generation: 0 }).then(() => null, (reason: unknown) => reason) as { code: string; message: string };
    bb.vault.set = original;
    expect(error.code).toBe("conflict");
    expect(JSON.parse(error.message)).toEqual({ code: "auth_failed", message: "Credential Vault is unavailable", retryable: true, reason: "credential_unavailable" });
    expect(JSON.stringify([error, bb.logs])).not.toContain(SECRET);
  } finally { await bb.dispose(); }
});

test("another plugin cannot call any profile method, and nothing is stored", async () => {
  const bb = await backend();
  try {
    const owner = await endpointOf(bb);
    for (const [name, input] of [
      ["profile_list", {}],
      ["profile_create", { ...s3, name: "Evil" }],
      ["profile_create", { protocol: "ftp", name: "x", host: "h", port: 21, username: "u", tls: "none", tlsPin: null, plaintextConsent: true, checkWindowConsent: true }],
      ["profile_update", { id: owner.id, profile: { ...s3, checkWindowConsent: true }, revision: 0 }],
      ["profile_remove", { id: owner.id }],
      ["profile_set_secret", { id: owner.id, secret: { secretAccessKey: SECRET }, generation: 0 }],
      ["profile_test", { id: owner.id, generation: 0 }],
    ] as [string, unknown][]) {
      await expect(bb.rpc(name, input, plugin)).rejects.toMatchObject({ code: "forbidden" });
    }
    expect(bb.db.prepare("SELECT count(*) FROM connection_profiles").pluck().get()).toBe(1);
    expect(bb.vault.size).toBe(0);
  } finally { await bb.dispose(); }
});

test("an agent has no profile tool, and its tools reveal no host, secretRef or tlsPin of a granted profile", async () => {
  const bb = await backend();
  try {
    expect([...bb.tools.keys()].filter((name) => /profile|secret|probe|test/.test(name))).toEqual([]);
    const { id, endpoint } = await endpointOf(bb);
    await bb.rpc("profile_set_secret", { id, secret: { secretAccessKey: SECRET }, generation: 0 });
    await bb.rpc("agent_grants_set", metadataGrant(endpoint));
    const listed = await bb.tool("commander_endpoints", {}) as { endpoints: { id: string }[] };
    expect(listed.endpoints.map((item) => item.id)).toContain(endpoint);
    const text = JSON.stringify(listed);
    for (const hidden of ["nas.example.test", "cmdr:v1", "tlsPin", "secretRef", "AKIDEXAMPLE", "test-bucket", "19000"]) expect(text).not.toContain(hidden);
  } finally { await bb.dispose(); }
});

test("an agent without a grant neither lists the profile nor reaches it by its UUID: forbidden and 0 network requests", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    await bb.rpc("profile_set_secret", { id, secret: { secretAccessKey: SECRET }, generation: 0 });
    const listed = await bb.tool("commander_endpoints", {}) as { endpoints: { id: string }[] };
    expect(listed.endpoints.map((item) => item.id)).not.toContain(endpoint);
    const before = bb.total();
    await expect(bb.tool("commander_list", dirRef(endpoint))).resolves.toMatchObject({ code: "forbidden" });
    await expect(bb.tool("commander_stat", dirRef(endpoint))).resolves.toMatchObject({ code: "forbidden" });
    expect(bb.total()).toBe(before);
  } finally { await bb.dispose(); }
});

test("old grant endpoint \"*\" and a changed bucket with the same host and port: direct agent call forbidden, 0 requests until the owner grants again", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    await bb.rpc("profile_set_secret", { id, secret: { secretAccessKey: SECRET }, generation: 0 });
    await bb.rpc("agent_grants_set", metadataGrant("*"));
    // Before: the wildcard grant reaches the profile, and the profile has no provider yet.
    await expect(bb.tool("commander_list", dirRef(endpoint))).resolves.toMatchObject({ code: expect.any(String) });
    expect(await bb.tool("commander_list", dirRef(endpoint))).not.toMatchObject({ code: "forbidden" });
    expect(((await bb.tool("commander_endpoints", {})) as { endpoints: { id: string }[] }).endpoints.map((e) => e.id)).toContain(endpoint);

    const result = await bb.rpc("profile_update", { id, profile: { ...s3, bucket: "other-bucket" }, revision: 1 }) as { retargeted: boolean; profile: { hasSecret: boolean } };
    expect(result).toMatchObject({ retargeted: true, profile: { hasSecret: false } });

    const before = bb.total();
    await expect(bb.tool("commander_list", dirRef(endpoint))).resolves.toMatchObject({ code: "forbidden" });
    await expect(bb.tool("commander_stat", dirRef(endpoint))).resolves.toMatchObject({ code: "forbidden" });
    expect(bb.total()).toBe(before);
    expect(((await bb.tool("commander_endpoints", {})) as { endpoints: { id: string }[] }).endpoints.map((e) => e.id)).not.toContain(endpoint);
    // The wildcard row is still the owner's to see; it just does not reach this profile.
    await expect(bb.rpc("agent_grants_list", {})).resolves.toMatchObject({ grants: [{ endpoint: "*" }] });

    // The owner grants again (the same wildcard row): the agent reaches the endpoint again (and meets "unsupported").
    await bb.rpc("agent_grants_set", metadataGrant("*"));
    expect(await bb.tool("commander_list", dirRef(endpoint))).not.toMatchObject({ code: "forbidden" });
  } finally { await bb.dispose(); }
});

test("a removed profile: its endpoint disappears, its grants are gone, the endpoint is not found", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    await bb.rpc("profile_set_secret", { id, secret: { secretAccessKey: SECRET }, generation: 0 });
    await bb.rpc("agent_grants_set", metadataGrant(endpoint));
    await bb.rpc("profile_remove", { id });
    const endpoints = await bb.rpc("endpoints_list", {}) as { endpoints: { id: string }[] };
    expect(endpoints.endpoints.map((item) => item.id)).not.toContain(endpoint);
    await expect(bb.rpc("agent_grants_list", {})).resolves.toEqual({ grants: [] });
    await expect(bb.rpc("endpoint_home", { endpoint })).rejects.toMatchObject({ code: "not_found" });
    // The Vault removal was queued, then repeated after the call.
    await vi.waitFor(() => expect(bb.vault.size).toBe(0));
    expect(bb.db.prepare("SELECT count(*) FROM credential_deletions").pluck().get()).toBe(0);
  } finally { await bb.dispose(); }
});

function queuedJob(endpoint: string, createdAt: string): OperationJob {
  const ref = { endpoint, path: { segments: [{ t: "a" }] } };
  return OperationJob.parse({
    id: "223e4567-e89b-42d3-a456-426614174000",
    plan: {
      id: "123e4567-e89b-42d3-a456-426614174000", kind: "delete", createdAt, initiator: { kind: "agent", threadId: "thr_agent" },
      sourceEndpoint: endpoint, targetEndpoint: null, targetDir: null,
      items: [{ source: ref, target: null, kind: "file", fingerprint: { size: "1", mtimeNs: null }, expectTarget: null }],
      conflictPolicy: "ask", route: "same-endpoint", verify: "size", totalBytes: "1", digest: "a".repeat(64),
    },
    state: "pending", awaitsOwner: true, currentItem: null, pendingConflict: null,
    progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "1" },
    items: [{ outcome: "pending", error: null }], error: null, createdAt, updatedAt: createdAt,
  });
}

test("a plan made before the target changed is not approved: changed_since_plan, and the job did not run", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    const job = queuedJob(endpoint, "2020-01-01T00:00:00.000Z");
    await createSqliteJobStore(bb.db).create(job);
    bb.db.prepare("INSERT INTO plan_stamps (plan_id, endpoint, generation) VALUES (?, ?, 0)").run(job.plan.id, endpoint);
    await bb.rpc("profile_update", { id, profile: { ...s3, host: "other.example.test" }, revision: 0 });
    await expect(bb.rpc("plan_approve", { jobId: job.id, digest: "a".repeat(64) })).rejects.toMatchObject({
      code: "conflict", message: expect.stringContaining("changed_since_plan"),
    });
    expect(bb.db.prepare("SELECT state FROM jobs WHERE id = ?").pluck().get(job.id)).toBe("pending");
    expect(bb.calls.host).toEqual([]);
  } finally { await bb.dispose(); }
});

test("a queued plan on a removed profile is not approved: not_found", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    const job = queuedJob(endpoint, "2020-01-01T00:00:00.000Z");
    await createSqliteJobStore(bb.db).create(job);
    await bb.rpc("profile_remove", { id });
    await expect(bb.rpc("plan_approve", { jobId: job.id, digest: "a".repeat(64) })).rejects.toMatchObject({ code: "not_found" });
  } finally { await bb.dispose(); }
});

test("migration 11 leaves earlier tables as they were", () => {
  const db = new Database(":memory:");
  MIGRATIONS.forEach((sql) => db.exec(sql));
  expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('jobs','checkpoints','archives','scan_jobs')").pluck().all()).toHaveLength(4);
  db.close();
});

test("a stale form changes nothing: an old address, plaintextConsent or an old pin is refused, grants stay, 0 changes", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    await bb.rpc("agent_grants_set", metadataGrant(endpoint));
    // Another tab changes the address: the revision is now 1.
    await bb.rpc("profile_update", { id, profile: { ...s3, host: "b.example.test" }, revision: 0 });
    const rows = () => JSON.stringify(bb.db.prepare("SELECT json, revision, target_generation FROM connection_profiles").all());
    const before = rows();
    const grantsBefore = await bb.rpc("agent_grants_list", {});
    for (const stale of [
      { ...s3, host: "nas.example.test" },
      { ...s3, host: "b.example.test", checkWindowConsent: true },
      { ...s3, host: "b.example.test", tlsPin: { sha256: "a".repeat(64), certPem: "x" } },
    ]) {
      await expect(bb.rpc("profile_update", { id, profile: stale, revision: 0 })).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("changed_since_plan") });
    }
    expect(rows()).toBe(before);
    expect(await bb.rpc("agent_grants_list", {})).toEqual(grantsBefore);
    expect(bb.vault.size).toBe(0);
  } finally { await bb.dispose(); }
});


function failedJob(endpoint: string) {
  const job = queuedJob(endpoint, "2020-01-01T00:00:00.000Z");
  return OperationJob.parse({ ...job, state: "failed", awaitsOwner: false, items: [{ outcome: "failed", error: null }] });
}

test("job_retry on an unchanged profile is not refused as changed; after a retarget it is changed_since_plan with no provider call", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    const job = failedJob(endpoint);
    await createSqliteJobStore(bb.db).create(job);
    bb.db.prepare("INSERT INTO plan_stamps VALUES (?, ?, 0)").run(job.plan.id, endpoint);
    const unchanged = await bb.rpc("job_retry", { jobId: job.id }).then(() => "", (error: Error) => error.message);
    expect(unchanged).not.toContain("changed_since_plan");
    await bb.rpc("profile_update", { id, profile: { ...s3, bucket: "other-bucket" }, revision: 0 });
    const hostBefore = bb.calls.host.length, otherBefore = bb.calls.other.length;
    await expect(bb.rpc("job_retry", { jobId: job.id })).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("changed_since_plan") });
    expect(bb.calls.host.length).toBe(hostBefore);
    expect(bb.calls.other.length).toBe(otherBefore);
  } finally { await bb.dispose(); }
});

// --- S25: F4 does not open a network profile ---

test("F4 on a network profile endpoint is unsupported: nothing is created, read or sent", async () => {
  // A primary editor host exists, so the refusal comes from the endpoint and not from a missing host.
  const bb = await backend({ primaryHost: true });
  try {
    const { endpoint } = await endpointOf(bb);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const failure = await Promise.resolve(bb.rpc("edit_open", { ref: { endpoint, path: parsePosix("/a.txt") } }))
      .then(() => null, (error: unknown) => error as { code?: string; message?: string });
    expect(failure).not.toBeNull();
    // The refusal is the pair unsupported, not a missing host, not a forbidden grant, not a crash.
    expect(JSON.parse(failure!.message!)).toMatchObject({ code: "unsupported" });
    // Endpoint preparation only lists the SFTP profiles of Remote Hub; no secret is read and nothing else is called.
    expect([...new Set(bb.calls.other)]).toEqual(["hub_sftp_profiles"]);
    // Only the editor's own startup sweep ever reached the host; F4 itself created and read nothing.
    expect(bb.calls.host.filter((method) => method !== "editSweep")).toEqual([]);
    expect(bb.calls.vault).toEqual([]);
  } finally {
    await bb.dispose();
  }
});

test("a SHA-256 sync, compare or checksum on an S3 profile without a confirmed estimate is refused, with 0 reads and 0 requests", async () => {
  const bb = await backend();
  try {
    const { id, endpoint } = await endpointOf(bb);
    await bb.rpc("profile_set_secret", { id, secret: { secretAccessKey: SECRET }, generation: 0 });
    const vaultBefore = bb.calls.vault.length;
    const sides = { left: { endpoint, path: root }, right: { endpoint, path: parsePosix("/x") } };
    await expect(bb.rpc("sync_create", { ...sides, direction: "left-to-right", by: "sha256", includeDeletes: false }))
      .rejects.toMatchObject({ message: expect.stringContaining("estimate") });
    await expect(bb.rpc("scan_start", { kind: "dirs", ...sides, by: "sha256", mtimeToleranceMs: 0, limit: 10 }))
      .rejects.toMatchObject({ message: expect.stringContaining("estimate") });
    await expect(bb.rpc("scan_start", { kind: "checksum", ref: sides.left }))
      .rejects.toMatchObject({ message: expect.stringContaining("estimate") });
    // The secret was never fetched (no connection was prepared) and only the endpoint list was asked for: no read, no request.
    expect(bb.calls.vault.length).toBe(vaultBefore);
    expect([...new Set(bb.calls.other)]).toEqual(["hub_sftp_profiles"]);
    expect(bb.calls.host).toEqual([]);
  } finally { await bb.dispose(); }
});

test("Remote Hub's list is empty on one call and complete on the next: a SHA-256 scan on its SFTP endpoint is refused either way, and nothing is read", async () => {
  const bb = await backend();
  try {
    const sftpId = "5b568675-f842-4a96-83e0-78ae53d96024";
    let answering = false;
    bb.hub.profiles = () => (!answering ? { profiles: [] }
      : { profiles: [{ id: sftpId, name: "web", group: null, host: "h.example.test", port: 22, user: "u", authType: "key", consent: "granted", level: "write", hostKey: "trusted", needsConfig: false }] });
    const ref = { endpoint: "sftp:" + sftpId, path: root };
    // The list failed: the endpoint is not found and nothing is opened.
    await expect(bb.rpc("scan_start", { kind: "checksum", ref })).rejects.toMatchObject({ code: "not_found" });
    expect(bb.hub.ops).toEqual([]);
    // The list works: what was prepared is SFTP, so the estimate is required before any read.
    answering = true;
    await expect(bb.rpc("scan_start", { kind: "checksum", ref })).rejects.toMatchObject({ message: expect.stringContaining("estimate") });
    expect(bb.hub.ops.filter((op) => op !== "realpath")).toEqual([]);
  } finally { await bb.dispose(); }
});

test("extension profiles use Vault, expose probe capabilities and survive disable and removal", async () => {
  const temp = mkdtempSync(join(tmpdir(), "commander-s38-"));
  const bb = await backend({ database: join(temp, "db.sqlite") });
  try {
    const source = writeReadOnlyPackage(join(temp, "source"));
    const inspection = await bb.rpc("extension_inspect", { source }) as { token: string };
    await bb.rpc("extension_install", { token: inspection.token });
    await bb.rpc("extension_enable", { id: "test.fixture" });
    expect(await bb.rpc("profile_list", {})).toMatchObject({ extensionProtocols: [{ kind: "fixture-ro", title: "Fixture" }] });
    const { id, endpoint } = await endpointOf(bb, {
      protocol: "fixture-ro", name: "Fixture", host: "fixture.test", port: 443, username: "reader",
      tls: "required", tlsPin: null, plaintextConsent: false, config: { testSecret: true, echoSecret: true },
    });
    await bb.rpc("profile_set_secret", { id, generation: 0, secret: { fields: { token: "fixture-vault-token" } } });
    expect(bb.calls.vault).toEqual(["experimental_put"]);
    const row = bb.db.prepare("SELECT json FROM connection_profiles WHERE id = ?").get(id) as { json: string };
    expect(JSON.parse(row.json)).toMatchObject({ protocol: "fixture-ro", extensionId: "test.fixture", config: { testSecret: true, echoSecret: true } });
    expect(row.json.includes("fixture-vault-token")).toBe(false);
    await expect(bb.rpc("profile_test", { id, generation: 0 })).resolves.toMatchObject({
      kind: "result", cleanup: "none", profile: { matrix: { rows: expect.arrayContaining([
        { capability: "write", cell: { state: "no", note: null } },
        { capability: "seek", cell: { state: "yes", note: null } },
      ]) } },
    });
    expect(bb.calls.vault).toEqual(["experimental_put", "experimental_get"]);
    const list = { ref: { endpoint, path: { segments: [] } }, cursor: null, limit: 1 };
    await expect(bb.rpc("dir_list", list)).resolves.toMatchObject({ entries: [{ name: { t: "alpha.txt" } }], cursor: "1" });
    const journal = await bb.rpc("extension_journal", { id: "test.fixture" });
    await expect(bb.rpc("plan_create", {
      kind: "mkdir", sources: [], targetDir: list.ref, newName: { t: "denied" }, conflictPolicy: "ask", verify: "size",
    })).rejects.toThrow(/read.only|только.*чтени/i);
    expect(await bb.rpc("extension_journal", { id: "test.fixture" })).toEqual(journal);
    const next = await bb.rpc("extension_inspect", { source: writeReadOnlyPackage(join(temp, "next"), "next-ro", "test.fixture", "2.0.0") }) as { token: string };
    await bb.rpc("extension_update", { id: "test.fixture", token: next.token });
    await expect(bb.rpc("profile_list", {})).resolves.toMatchObject({
      profiles: [{ id, extensionState: "disabled", hasSecret: true }], extensionProtocols: [{ kind: "next-ro" }],
    });
    await bb.rpc("extension_rollback", { id: "test.fixture" });
    await expect(bb.rpc("dir_list", list)).resolves.toMatchObject({ cursor: "1" });
    await bb.rpc("extension_disable", { id: "test.fixture" });
    const filteredJournal = JSON.stringify(await bb.rpc("extension_journal", { id: "test.fixture" }));
    expect(filteredJournal.includes("fixture-vault-token")).toBe(false);
    expect(filteredJournal.includes("out=[hidden secret]")).toBe(true);
    await expect(bb.rpc("profile_list", {})).resolves.toMatchObject({ profiles: [{ id, extensionState: "disabled", hasSecret: true }] });
    const failure = await bb.rpc("dir_list", list).catch((error: Error) => JSON.parse(error.message));
    expect(failure).toMatchObject({ code: "extension_failed", reason: "disabled" });
    await bb.rpc("extension_remove", { id: "test.fixture" });
    await expect(bb.rpc("profile_list", {})).resolves.toMatchObject({ profiles: [{ id, extensionState: "disabled", hasSecret: true }] });
  } finally {
    await bb.dispose();
    rmSync(temp, { recursive: true, force: true });
  }
});

test("runs a profile without a network address and rejects host.tls for that profile", async () => {
  const temp = mkdtempSync(join(tmpdir(), "commander-s38b-"));
  const bb = await backend({ database: join(temp, "db.sqlite") });
  const draft = { protocol: "fixture-ro", name: "Локальный каталог", address: "none", config: {} };
  try {
    const source = writeReadOnlyPackage(join(temp, "local"), "fixture-ro", "test.fixture", "1.0.0", "none");
    const inspection = await bb.rpc("extension_inspect", { source }) as { token: string };
    await bb.rpc("extension_install", { token: inspection.token });
    await bb.rpc("extension_enable", { id: "test.fixture" });
    await expect(bb.rpc("profile_create", { ...draft, host: "fixture.test" })).rejects.toMatchObject({ code: "invalid" });
    const { id, endpoint } = await endpointOf(bb, draft);
    await expect(bb.rpc("profile_list", {})).resolves.toMatchObject({
      profiles: [{ id, address: "none" }], extensionProtocols: [{ kind: "fixture-ro", address: "none" }],
    });
    await expect(bb.rpc("endpoints_list", {})).resolves.toMatchObject({
      endpoints: expect.arrayContaining([expect.objectContaining({ id: endpoint, machine: "Локальный каталог" })]),
    });
    const list = { ref: { endpoint, path: root }, cursor: null, limit: 1 };
    await expect(bb.rpc("dir_list", list)).resolves.toMatchObject({ entries: [{ name: { t: "alpha.txt" } }], cursor: "1" });
    const secretOnly = await endpointOf(bb, { ...draft, config: { testSecret: true } });
    await bb.rpc("profile_set_secret", { id: secretOnly.id, generation: 0, secret: { fields: { token: "fixture-vault-token" } } });
    await expect(bb.rpc("profile_test", { id: secretOnly.id, generation: 0 })).resolves.toMatchObject({ kind: "result" });
    expect(bb.calls.vault).toEqual(["experimental_put", "experimental_get"]);
    const wrong = await endpointOf(bb, { ...draft, config: { forceTls: true } });
    const failure = await bb.rpc("dir_list", { ...list, ref: { ...list.ref, endpoint: wrong.endpoint } })
      .catch((error: Error) => JSON.parse(error.message));
    expect(failure).toMatchObject({ code: "extension_failed", reason: "protocol_error" });
  } finally {
    await bb.dispose();
    rmSync(temp, { recursive: true, force: true });
  }
});

test("keeps incompatible address profiles across update and rollback until the owner repairs the draft", async () => {
  const temp = mkdtempSync(join(tmpdir(), "commander-s38b-update-"));
  const bb = await backend({ database: join(temp, "db.sqlite") });
  const local = { protocol: "fixture-ro", name: "Fixture", address: "none", config: {} };
  const network = {
    protocol: "fixture-ro", name: "Fixture", host: "fixture.test", port: 443, username: "reader",
    tls: "required", tlsPin: null, plaintextConsent: false, config: {},
  };
  const inspect = async (source: ReturnType<typeof writeReadOnlyPackage>) => (await bb.rpc("extension_inspect", { source }) as { token: string }).token;
  const list = (endpoint: string) => bb.rpc("dir_list", { ref: { endpoint, path: root }, cursor: null, limit: 1 });
  const failureOf = (promise: Promise<unknown>) => promise.catch((error: Error) => JSON.parse(error.message));
  try {
    const first = writeReadOnlyPackage(join(temp, "local"), "fixture-ro", "test.fixture", "1.0.0", "none", false);
    await bb.rpc("extension_install", { token: await inspect(first) });
    await bb.rpc("extension_enable", { id: "test.fixture" });
    const oldLocal = await endpointOf(bb, local);
    await expect(bb.rpc("profile_set_secret", { id: oldLocal.id, generation: 0, secret: { fields: {} } })).rejects.toMatchObject({ code: "invalid" });
    expect(bb.calls.vault).toEqual([]);
    const next = writeReadOnlyPackage(join(temp, "network"), "fixture-ro", "test.fixture", "2.0.0", "network", false);
    await bb.rpc("extension_update", { id: "test.fixture", token: await inspect(next) });
    expect(await failureOf(list(oldLocal.endpoint))).toMatchObject({ code: "extension_failed", reason: "incompatible" });
    await expect(bb.rpc("profile_list", {})).resolves.toMatchObject({
      profiles: [{ id: oldLocal.id, address: "none", extensionState: "incompatible", addressMismatch: true }],
    });
    const newNetwork = await endpointOf(bb, network);
    await bb.rpc("extension_rollback", { id: "test.fixture" });
    expect(await failureOf(list(newNetwork.endpoint))).toMatchObject({ code: "extension_failed", reason: "incompatible" });
    await expect(list(oldLocal.endpoint)).resolves.toMatchObject({ cursor: "1" });
    await expect(bb.rpc("profile_update", { id: newNetwork.id, revision: 0, profile: local })).resolves.toMatchObject({
      retargeted: true, profile: { id: newNetwork.id, address: "none", targetGeneration: 1 },
    });
    await expect(list(newNetwork.endpoint)).resolves.toMatchObject({ cursor: "1" });
  } finally {
    await bb.dispose();
    rmSync(temp, { recursive: true, force: true });
  }
});
