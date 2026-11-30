import { runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ConnectionProfile, writeAccess } from "../../core/connection-profile.ts";
import { OperationJob } from "../../core/model.ts";
import { createSqliteJobStore } from "./job-store-sqlite.ts";
import { MIGRATIONS } from "./migrations.ts";
import { createProfileStore } from "./profile-store-sqlite.ts";

const ID = "5b568675-f842-4a96-83e0-78ae53d96024";
const OTHER = "6b568675-f842-4a96-83e0-78ae53d96024";
const REF = "cmdr:v1:s3:" + ID + ":0123456789abcdef0123456789abcdef";
const REF2 = "cmdr:v1:s3:" + ID + ":fedcba9876543210fedcba9876543210";
const AT = "2026-11-28T10:00:00.000Z";
const profile = (patch: Partial<Record<string, unknown>> = {}) => ConnectionProfile.parse({
  id: ID, protocol: "s3", name: "Stand", host: "127.0.0.1", port: 19000, username: "AKIDEXAMPLE", secretRef: null,
  target: "a".repeat(64), createdAt: AT, probe: null, bucket: "test-bucket", region: "us-east-1", tls: "required",
  tlsPin: null, checkWindowConsent: false, ...patch,
});

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  runPluginStorageMigrations(db, MIGRATIONS);
});
afterEach(() => db.close());

test("migration 11 is the eleventh and adds connection_profiles and credential_deletions", () => {
  expect(MIGRATIONS).toHaveLength(17);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all();
  expect(tables).toContain("connection_profiles");
  expect(tables).toContain("credential_deletions");
  const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  expect(columns("credential_deletions")).toEqual(["ref", "created_at"]);
});

test("after a restart the proof that the server keeps the time of a copy is read from the stored fresh probe", () => {
  const probe = { at: AT, target: "a".repeat(64), server: "MinIO", etag: null, atomicCreate: true, atomicReplace: true, versioning: false, keepsTime: true };
  createProfileStore(db).insert(profile({ probe }));
  // A new store over the same database: nothing is kept in memory.
  const reopened = createProfileStore(db).get(ID)!;
  expect(writeAccess(reopened).keepsTime).toBe(true);
  // The owner moved the profile to another target: the probe goes with it, and so does the proof.
  expect(writeAccess({ ...reopened, target: "b".repeat(64) }).keepsTime).toBeUndefined();
});

test("insert, get and list return the stored profile", () => {
  const store = createProfileStore(db);
  expect(store.list()).toEqual([]);
  store.insert(profile());
  expect(store.get(ID)).toEqual(profile());
  expect(store.list()).toEqual([profile()]);
  expect(store.get(OTHER)).toBeNull();
});

test("a WebDAV profile stored before checkWindowConsent existed is read with no consent; the other protocols' stored shapes still read", () => {
  const store = createProfileStore(db);
  const old = {
    id: ID, protocol: "webdav", name: "Old", host: "dav.example.test", port: 443, username: "u", secretRef: null, target: "b".repeat(64),
    createdAt: AT, probe: null, root: "/files", tls: "required", tlsPin: null,
  };
  db.prepare("INSERT INTO connection_profiles (id, protocol, json, created_at) VALUES (?, ?, ?, ?)").run(ID, "webdav", JSON.stringify(old), AT);
  expect(store.get(ID)).toMatchObject({ protocol: "webdav", checkWindowConsent: false });
  expect(store.list().map((item) => item.id)).toEqual([ID]);
  // s3, ftp and smb were stored with their own fields from the start (S24): their shapes read unchanged.
  const stored = { id: OTHER, protocol: "s3", name: "S", host: "s3.example.test", port: 443, username: "AK", secretRef: null, target: "c".repeat(64), createdAt: AT, probe: null, bucket: "bucket-a", region: "us-east-1", tls: "required", tlsPin: null, checkWindowConsent: true };
  db.prepare("INSERT INTO connection_profiles (id, protocol, json, created_at) VALUES (?, ?, ?, ?)").run(OTHER, "s3", JSON.stringify(stored), AT);
  expect(store.get(OTHER)).toMatchObject({ protocol: "s3", checkWindowConsent: true });
});

test("save rewrites the profile, bumps the target generation, clears the secret date and queues the old refs in one step", () => {
  const store = createProfileStore(db);
  store.insert(profile({ secretRef: REF }));
  expect(store.meta(ID)).toEqual({ generation: 0, revision: 0, secretAt: null });
  store.save(profile({ secretRef: REF }), { secretAt: AT });
  expect(store.meta(ID)).toEqual({ generation: 0, revision: 1, secretAt: AT });
  store.save(profile({ secretRef: null, host: "127.0.0.2" }), { bumpGeneration: true, secretAt: null, deleteRefs: [REF], at: AT });
  expect(store.get(ID)).toMatchObject({ host: "127.0.0.2", secretRef: null });
  expect(store.meta(ID)).toEqual({ generation: 1, revision: 2, secretAt: null });
  store.save(profile({ secretRef: null }), {});
  expect(store.meta(ID)).toEqual({ generation: 1, revision: 3, secretAt: null });
  expect(store.intents()).toEqual([{ ref: REF, createdAt: AT }]);
});

test("a repeated intent for one ref is kept once, and completing it removes only that ref", () => {
  const store = createProfileStore(db);
  store.insert(profile());
  store.save(profile(), { deleteRefs: [REF, REF2], at: AT });
  store.save(profile(), { deleteRefs: [REF], at: "2026-11-28T11:00:00.000Z" });
  expect(store.intents()).toEqual([{ ref: REF, createdAt: AT }, { ref: REF2, createdAt: AT }]);
  store.completeIntent(REF);
  expect(store.intents()).toEqual([{ ref: REF2, createdAt: AT }]);
});

test("save can drop the pending-create intent of the ref it activates", () => {
  const store = createProfileStore(db);
  store.insert(profile({ secretRef: REF }));
  store.addIntent(REF2, AT);
  store.save(profile({ secretRef: REF2 }), { deleteRefs: [REF], dropIntents: [REF2], at: AT });
  expect(store.intents()).toEqual([{ ref: REF, createdAt: AT }]);
  expect(store.get(ID)).toMatchObject({ secretRef: REF2 });
});

test("remove deletes the row and queues its ref; the profile is gone for get and meta", () => {
  const store = createProfileStore(db);
  store.insert(profile({ secretRef: REF }));
  store.remove(ID, [REF], AT);
  expect(store.get(ID)).toBeNull();
  expect(store.meta(ID)).toBeNull();
  expect(store.intents()).toEqual([{ ref: REF, createdAt: AT }]);
});

test("probe marks are kept by key: a second one never overwrites the first; removing one leaves the other", () => {
  const store = createProfileStore(db);
  store.insert(profile());
  expect(store.probeMarks(ID)).toEqual([]);
  const first = { key: ".commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11", owner: "owner", profileId: ID, at: AT } as const;
  const second = { key: ".commander-probe-1b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11", owner: "owner", profileId: ID, at: AT } as const;
  store.addProbeMark(ID, first);
  store.addProbeMark(ID, second);
  expect(store.probeMarks(ID)).toEqual([first, second]);
  store.removeProbeMark(ID, first.key);
  expect(store.probeMarks(ID)).toEqual([second]);
  store.removeProbeMark(ID, second.key);
  expect(store.probeMarks(ID)).toEqual([]);
});

test("plan stamps hold the target generation of a plan per endpoint and go with the profile", () => {
  const store = createProfileStore(db);
  store.insert(profile());
  store.stamp("p1", "s3:" + ID, 0);
  store.stamp("p1", "s3:" + ID, 2);
  expect(store.stampOf("p1", "s3:" + ID)).toBe(2);
  expect(store.stampOf("p2", "s3:" + ID)).toBeNull();
  store.remove(ID, [], AT);
  expect(store.stampOf("p1", "s3:" + ID)).toBeNull();
});

test("a damaged row is not listed and is not a profile", () => {
  const store = createProfileStore(db);
  store.insert(profile());
  db.prepare("UPDATE connection_profiles SET json = ? WHERE id = ?").run("{", ID);
  expect(store.list()).toEqual([]);
  expect(store.get(ID)).toBeNull();
});

test("stage-two-a job rows written at ten migrations load after migration 11", async () => {
  const old = new Database(":memory:");
  try {
    runPluginStorageMigrations(old, MIGRATIONS.slice(0, 10));
    const store = createSqliteJobStore(old);
    const job: OperationJob = OperationJob.parse({
      id: "223e4567-e89b-42d3-a456-426614174000",
      plan: {
        id: "123e4567-e89b-42d3-a456-426614174000", kind: "mkdir", createdAt: AT, initiator: { kind: "owner" },
        sourceEndpoint: null, targetEndpoint: "host:test",
        targetDir: { endpoint: "host:test", path: { segments: [] } },
        items: [{ source: null, target: { endpoint: "host:test", path: { segments: [{ t: "d" }] } }, kind: "dir", fingerprint: null, expectTarget: "absent" }],
        conflictPolicy: "ask", route: "same-endpoint", verify: "size", totalBytes: "0", digest: "a".repeat(64),
      },
      state: "pending", awaitsOwner: false, currentItem: null, pendingConflict: null,
      progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "0" },
      items: [{ outcome: "pending", error: null }], error: null, createdAt: AT, updatedAt: AT,
    });
    await store.create(job);
    expect(old.prepare("SELECT id FROM _bb_migrations ORDER BY id").pluck().all()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    runPluginStorageMigrations(old, MIGRATIONS);
    expect(old.prepare("SELECT id FROM _bb_migrations ORDER BY id").pluck().all()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(await createSqliteJobStore(old).get(job.id)).toEqual(job);
  } finally {
    old.close();
  }
});

test("the ninth unresolved probe mark is refused and all eight paths stay", () => {
  const store = createProfileStore(db);
  store.insert(profile());
  const mark = (n: number) => ({ key: `.commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a0${n}`, owner: "owner", profileId: ID, at: AT }) as const;
  for (let n = 1; n <= 8; n++) store.addProbeMark(ID, mark(n));
  expect(() => store.addProbeMark(ID, mark(9))).toThrow();
  expect(store.probeMarks(ID).map((m) => m.key)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => mark(n).key));
});

test("sweepStamps keeps plans in memory and plans of stored jobs of any state, drops the rest", async () => {
  const store = createProfileStore(db);
  const jobs = createSqliteJobStore(db);
  const plan = (id: string, state: "pending" | "completed") => OperationJob.parse({
    id: "3" + id.slice(1), plan: { id, kind: "mkdir", createdAt: AT, initiator: { kind: "owner" }, sourceEndpoint: null, targetEndpoint: "host:test",
      targetDir: { endpoint: "host:test", path: { segments: [] } },
      items: [{ source: null, target: { endpoint: "host:test", path: { segments: [{ t: "d" }] } }, kind: "dir", fingerprint: null, expectTarget: "absent" }],
      conflictPolicy: "ask", route: "same-endpoint", verify: "size", totalBytes: "0", digest: "a".repeat(64) },
    state, awaitsOwner: false, currentItem: null, pendingConflict: null, progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "0" },
    items: [{ outcome: "pending", error: null }], error: null, createdAt: AT, updatedAt: AT,
  });
  await jobs.create(plan("40000000-0000-4000-8000-000000000001", "pending"));
  await jobs.create(plan("40000000-0000-4000-8000-000000000002", "completed"));
  for (const id of ["1", "2", "3", "4"]) store.stamp("40000000-0000-4000-8000-00000000000" + id, "s3:" + ID, 0);
  // A damaged stored plan must not stop the sweep.
  db.prepare("INSERT INTO jobs (id, plan_json, state, progress_json, items_json, created_at, updated_at, initiator_kind) VALUES (?, '{', 'pending', '{}', '[]', ?, ?, 'owner')").run("50000000-0000-4000-8000-000000000001", AT, AT);
  store.sweepStamps(["40000000-0000-4000-8000-000000000003"]);
  expect(db.prepare("SELECT plan_id FROM plan_stamps ORDER BY plan_id").pluck().all()).toEqual(["40000000-0000-4000-8000-000000000001", "40000000-0000-4000-8000-000000000002", "40000000-0000-4000-8000-000000000003"]);
});
