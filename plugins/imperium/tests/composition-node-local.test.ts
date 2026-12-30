// P31-05b: участок допуска собственного узла вместе с корнем — старт, команда владельца, остановка, поздний ответ и пропажа
// ключа. Хранилище, миграции, подпись и файл ключа настоящие; двойник — только хост BB.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakeBb } from "./support/fake-bb.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker, type StorageHost } from "./support/fake-storage-host.ts";
import { OPEN_LAYERS, ownerChannel, ownerEvidence } from "./support/ops-kit.ts";
import { KDF, ownerKey, type Env } from "./support/assurance-kit.ts";
import { createFakeCrypto } from "./support/fake-crypto.ts";
import { composeApplication } from "../src/composition/application.ts";
import { nodeIdentity, nodeLocalSection, nodeLocalSectionFor } from "../src/composition/node-local.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { startImperium } from "../src/adapters/bb/imperium-start.ts";
import { createNodeIdentityStart } from "../src/adapters/bb/node-identity-start.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import type { Application } from "../src/core/application/execute.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import { giveOwnerKey } from "./support/owner-key.ts";
import type { AdapterResult } from "../src/core/ports/index.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { transportSurfaces } from "./support/transport-surfaces.ts";

afterAll(() => disposeStorageHosts());

function createHost(storageHost: StorageHost = createStorageHost()) {
  const fake = createFakeBb({ clockStart: 100_000 });
  const disposers: (() => void | Promise<void>)[] = [];
  const bb = {
    storage: storageHost.storage,
    settings: { define: () => storageHost.settings },
    log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    sdk: { threads: fake.sdk.threads, system: { config: async () => ({ serverId: "s1" }) }, hosts: { list: async () => [{ id: "h1" }] } },
    events: fake.bbEvents,
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(),
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, storageHost,
    async unload() {
      for (const hook of disposers.splice(0).reverse()) await hook();
    },
  };
}

type Host = ReturnType<typeof createHost>;
const running: Host[] = [];
const host = (storageHost?: StorageHost) => {
  const h = createHost(storageHost);
  running.push(h);
  return h;
};
afterEach(async () => {
  for (const h of running.splice(0)) await h.unload();
});

const sql = (h: Host) => createHostSql(h.storageHost.storage).port;
const nodeRows = (h: Host) => sql(h).all("SELECT node_id, cluster_id, role, admission, key_fingerprint FROM cluster_node");
const nodeId = (h: Host) => sql(h).get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
const channel = ownerChannel();
const OWNER_SETUP = channel.panel();
const OWNER_A2: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

/** Приложение и участки корня на хосте; `section` заменяет участок допуска узла. */
async function start(h: Host, env?: Env, section = nodeLocalSection) {
  let application: Application | undefined;
  const issuer = env === undefined ? undefined : ownerEvidence(env);
  const imperium = await startImperium(h.bb, {
    ...imperiumParts,
    reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "p" }) }),
    participants: [
      ...imperiumParts.participants.map((participant) => (participant === nodeLocalSection ? section : participant)),
      { section: "probe", transports: (ctx) => void (application = ctx.application) },
    ],
    ...(issuer === undefined ? {} : {
      compose: (deps) => composeApplication({ ...deps, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, ownerConfigured: () => true }),
    }),
  });
  let n = 0;
  const admit = (fingerprint: string) => {
    const envelope = {
      command_id: `01930000-0000-7000-8000-${String(++n + (env!.seq += 100)).padStart(12, "0")}`, name: "node.admit_local",
      scope: { node: nodeId(h) }, payload: { fingerprint }, issued_at: env!.clock.now, correlation_id: "c",
    };
    return application!.execute(envelope, issuer!.evidence(OWNER_A2, envelope));
  };
  return { imperium, admit };
}

/** Хост с настроенным ключом владельца и включённой настройкой «Операции владельца». */
async function owned() {
  const first = host();
  const seeded = await start(first);
  let ids = 0;
  const env: Env = {
    st: { port: sql(first) } as Env["st"], uow: createUnitOfWork(sql(first), () => null), crypto: createFakeCrypto(),
    clock: { now: Date.now() }, envMode: "P", seq: 0, newId: () => `own-${++ids}`, keys: new Map(),
  };
  const key = ownerKey(env);
  expect(seeded.imperium.status().outcome).toBe("ready");
  giveOwnerKey(env.uow, key.public_key, KDF, env.clock.now);
  await settle();
  await first.unload();
  return { storageHost: first.storageHost, env };
}

const ready = () => vi.waitFor(() => expect(nodeIdentity.diagnostics().identity).toBe("ready"));
const admittedSelf = () => vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));

describe("участок в корне", () => {
  it("корень подключает участок; старт создаёт ключ и допускает свой узел, следующий старт — допуск действует", async () => {
    expect(imperiumParts.participants).toContain(nodeLocalSection);
    const { storageHost, env } = await owned();
    const h = host(storageHost);
    const { imperium, admit } = await start(h, env);
    expect(imperium.status().outcome).toBe("ready");
    await ready();
    const fingerprint = nodeIdentity.diagnostics().fingerprint!;
    // Свой узел допущен при старте (D1181): команда уже не нужна.
    await admittedSelf();
    expect(admit("b".repeat(64))).toMatchObject({ error: { code: "fingerprint_mismatch" } });
    expect(nodeRows(h)).toEqual([{ node_id: nodeId(h), cluster_id: nodeIdentity.diagnostics().instanceUuid, role: "controller", admission: "admitted", key_fingerprint: fingerprint }]);
    expect(nodeIdentity.diagnostics()).toMatchObject({ admission: "admitted", admitted: true });
    expect(admit(fingerprint)).toMatchObject({ error: { code: "already_admitted" } });
    await h.unload();
    const next = host(storageHost);
    await start(next, env);
    await ready();
    expect(nodeIdentity.diagnostics()).toMatchObject({ fingerprint, admission: "admitted", admitted: true });
  });

  it("ключ одиночного узла пропал: перевыпуск и тот же допуск с новым ключом, без карантина (D1181)", async () => {
    const { storageHost, env } = await owned();
    const h = host(storageHost);
    await start(h, env);
    await admittedSelf();
    const fingerprint = nodeIdentity.diagnostics().fingerprint!;
    await h.unload();
    rmSync(join(storageHost.filesDir!, "node.key"));
    const next = host(storageHost);
    const after = await start(next, env);
    expect(after.imperium.status()).toMatchObject({ outcome: "ready", storage_safe_mode: null });
    await admittedSelf();
    const renewed = nodeIdentity.diagnostics().fingerprint!;
    expect(renewed).not.toBe(fingerprint);
    expect(nodeRows(next)).toEqual([expect.objectContaining({ admission: "admitted", key_fingerprint: renewed })]);
    // Смена ключа — новая ревизия строки, и событие называет её.
    expect(sql(next).all("SELECT rev FROM cluster_node")).toEqual([{ rev: 2 }]);
    const events = sql(next).all<{ entity_refs_json: string }>("SELECT entity_refs_json FROM event WHERE action = 'node.admit_local' ORDER BY seq");
    expect(events.map((event) => (JSON.parse(event.entity_refs_json) as { rev: number }[])[0]!.rev)).toEqual([1, 2]);
  });

  it("(8) ключ пропал у члена кластера: первый же старт — безопасный режим key_missing, команда получает safe_mode, следующий — карантин", async () => {
    const { storageHost, env } = await owned();
    const h = host(storageHost);
    await start(h, env);
    await admittedSelf();
    const fingerprint = nodeIdentity.diagnostics().fingerprint!;
    // Своя строка чужого кластера — членство.
    sql(h).run("UPDATE cluster_node SET cluster_id = 'c-other'");
    await h.unload();
    rmSync(join(storageHost.filesDir!, "node.key"));
    const next = host(storageHost);
    const after = await start(next, env);
    expect(after.imperium.status()).toMatchObject({ outcome: "safe_mode", reason: "key_missing", held: true });
    expect(nodeIdentity.diagnostics()).toMatchObject({ identity: "key_missing", fingerprint: null, admission: "quarantined", admitted: false });
    // Чтение работает, запуск закрыт: выдачи и сверки нет.
    expect(nodeRows(next)).toHaveLength(1);
    expect(await after.imperium.tick()).toMatchObject({ skipped: "not_started", claimed: 0 });
    expect(after.admit(fingerprint)).toMatchObject({ error: { code: "safe_mode" } });
    await next.unload();
    const later = host(storageHost);
    const again = await start(later, env);
    expect(again.imperium.status()).toMatchObject({ outcome: "quarantined", reason: "key_missing" });
    expect(nodeIdentity.diagnostics()).toMatchObject({ identity: "key_missing", admitted: false });
  });
});

/** Участок с задержанным ответом хранилища ключа. */
function held() {
  let answer!: () => void;
  const read = new Promise<AdapterResult<string | null>>((resolve) => (answer = () => resolve({ ok: true, value: null })));
  let writes = 0;
  const identity = createNodeIdentityStart({
    createKeys: () => ({ readNodeKey: () => read, writeNodeKey: async () => ((writes += 1), { ok: true, value: undefined }) }),
  });
  return { identity, section: nodeLocalSectionFor(identity), answer: () => answer(), writes: () => writes };
}
const keyRows = (h: Host) => sql(h).all("SELECT fingerprint FROM node_key");

describe("(9) поздний ответ", () => {
  it("старт не ждёт хранилище ключа: команда — временный отказ; остановка до ответа — ни состояния, ни записи", async () => {
    const { storageHost, env } = await owned();
    const before = keyRows(host(storageHost)).length;
    sql(host(storageHost)).run("DELETE FROM node_key");
    sql(host(storageHost)).run("DELETE FROM cluster_node");
    const h = host(storageHost);
    const slow = held();
    const { imperium, admit } = await start(h, env, slow.section);
    expect(before).toBe(1);
    expect(imperium.status().outcome).toBe("ready");
    expect(slow.identity.diagnostics()).toMatchObject({ identity: "pending", fingerprint: null });
    expect(admit("a".repeat(64))).toMatchObject({ error: { code: "node_identity_pending", retryable: true } });
    await h.unload();
    slow.answer();
    await settle();
    expect(slow.identity.diagnostics().identity).toBe("pending");
    expect([slow.writes(), keyRows(h).length, nodeRows(h).length]).toEqual([0, 0, 0]);
  });

  it("ответ прежнего запуска после нового старта отброшен", async () => {
    const { storageHost, env } = await owned();
    const slow = held();
    const h = host(storageHost);
    await start(h, env, slow.section);
    await h.unload();
    const next = host(storageHost);
    await start(next, env);
    await ready();
    const fingerprint = nodeIdentity.diagnostics().fingerprint;
    slow.answer();
    await settle();
    expect(slow.identity.diagnostics().identity).toBe("pending");
    expect(slow.writes()).toBe(0);
    expect(nodeIdentity.diagnostics().fingerprint).toBe(fingerprint);
  });
});
