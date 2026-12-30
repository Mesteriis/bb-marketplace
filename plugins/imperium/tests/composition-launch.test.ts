// P3D-10: связывание участка пуска в настоящем корне — от допуска своего узла до вызова создания треда. Старт, сверка,
// preflight среды, идентичность, настройки пуска из базы, подготовка наблюдений и диспетчер настоящие; двойник — только хост BB.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakeBb } from "./support/fake-bb.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker, type StorageHost } from "./support/fake-storage-host.ts";
import { seedRevision, seedWork } from "./support/launch-world.ts";
import { OPEN_LAYERS, ownerChannel, ownerEvidence } from "./support/ops-kit.ts";
import { KDF, ownerKey, type Env } from "./support/assurance-kit.ts";
import { createFakeCrypto } from "./support/fake-crypto.ts";
import { transportSurfaces } from "./support/transport-surfaces.ts";
import { composeApplication, composeCapabilities } from "../src/composition/application.ts";
import { DEPARTMENT_TEMPLATES } from "../src/core/application/permissions/templates.ts";
import { launchPrepare } from "../src/composition/launch.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { startImperium, type OperationsContext } from "../src/adapters/bb/imperium-start.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import type { Application } from "../src/core/application/execute.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import type { SubjectBoundary } from "../src/core/application/transports/actor-resolution.ts";
import { giveOwnerKey } from "./support/owner-key.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { adoptMainThread } from "../src/core/orchestration/pipeline/main-thread.ts";
import { addCard, createRun, patchRun, saveVersion, startRun } from "../src/core/orchestration/pipeline/store.ts";
import { finishProjectMapCheck, waitForProjectMapCheck } from "../src/core/storage/project-map-brief.ts";
import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { saveProjectMap } from "../src/core/storage/project-map.ts";

afterAll(() => disposeStorageHosts());

/** Что в этом запуске у хоста не так. */
interface Broken {
  /** Чтения треда нет — режим «только чтение». */
  readonly noThreadRead?: boolean;
  /** Список host пуст — записи режима среды этого запуска не будет. */
  readonly noHosts?: boolean;
}

function createHost(storageHost: StorageHost = createStorageHost(), broken: Broken = {}, shared?: ReturnType<typeof createFakeBb>) {
  const fake = shared ?? createFakeBb({ clockStart: 100_000 });
  const disposers: (() => void | Promise<void>)[] = [];
  const { get: _get, ...withoutRead } = fake.sdk.threads;
  const sdk = {
    threads: broken.noThreadRead === true ? withoutRead : fake.sdk.threads,
    system: { config: async () => ({ serverId: "s1" }) },
    hosts: { list: async () => (broken.noHosts === true ? [] : [{ id: "h1" }]), providerCliStatus: async () => ({ "claude-code": { installed: true } }) },
    providers: { list: async () => [{ id: "claude-code", available: true }], models: async () => ({ models: [{ model: "claude-sonnet-5-5" }], modelLoadError: null }) },
    skills: { list: async () => ({ skills: [] }) },
  };
  const bb = {
    storage: storageHost.storage,
    settings: { define: () => storageHost.settings },
    log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    sdk,
    events: fake.bbEvents,
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(),
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, fake, storageHost,
    async unload() {
      for (const hook of disposers.splice(0).reverse()) await hook();
    },
  };
}

type Host = ReturnType<typeof createHost>;
const running: Host[] = [];
const host = (storageHost?: StorageHost, broken?: Broken, shared?: ReturnType<typeof createFakeBb>) => {
  const h = createHost(storageHost, broken, shared);
  running.push(h);
  return h;
};
afterEach(async () => {
  for (const h of running.splice(0)) await h.unload();
});

const sql = (h: Host) => createHostSql(h.storageHost.storage).port;
const channel = ownerChannel();
type Issuer = ReturnType<typeof ownerEvidence>;
const issuers = new WeakMap<Env, Issuer>();
const issuerOf = (env: Env): Issuer => issuers.get(env) ?? issuers.set(env, ownerEvidence(env)).get(env)!;
let commands = 0;
const OWNER_A2: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };

async function start(h: Host, env?: Env, reconcile = imperiumParts.reconcile) {
  let application: Application | undefined;
  let storage: OperationsContext["storage"] | undefined;
  const issuer = env === undefined ? undefined : issuerOf(env);
  let boundary: SubjectBoundary | undefined;
  const imperium = await startImperium(h.bb, {
    ...imperiumParts,
    reconcile,
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "p" }) }),
    participants: [...imperiumParts.participants, { section: "probe", operations: (ctx) => void (storage = ctx.storage), transports: (ctx) => ((application = ctx.application), void (boundary = ctx.boundary)) }],
    ...(issuer === undefined ? {} : {
      compose: (deps) => composeApplication({ ...deps, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, ownerConfigured: () => true }),
    }),
  });
  const signed = (name: string, over: Record<string, unknown>) => {
    const envelope = { command_id: `01930000-0000-7000-8000-${String(++commands).padStart(12, "0")}`, name, scope: {}, payload: {}, issued_at: env!.clock.now, correlation_id: "c", ...over };
    return { envelope, evidence: issuer!.evidence(OWNER_A2, envelope as never) };
  };
  return { imperium, signed, application: () => application!, storage: () => storage!, boundary: () => boundary! };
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
  await first.unload();
  return { storageHost: first.storageHost, env };
}

describe("пуск в настоящем корне", () => {
  it("узел допущен сам → настройки → attempt.start → один вызов создания треда с явными окружением и режимом", async () => {
    const { storageHost, env } = await owned();
    const h = host(storageHost);
    const run = await start(h, env);
    expect(run.imperium.status()).toMatchObject({ outcome: "ready", mode: "normal" });
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
    const node = nodeIdentity.diagnostics().nodeId!;
    const seeded = run.storage().uow.run((tx) => {
      seedWork(tx, node);
      for (const [key, value] of [["launch.allowed_projects", ["bbp1"]], ["launch.attested_providers", ["claude-code"]]] as const) {
        tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key, JSON.stringify(value)]);
      }
    });
    expect(seeded.ok).toBe(true);
    await vi.waitFor(() => expect(sql(h).all("SELECT 1 FROM host_environment")).toHaveLength(1));
    const command = run.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 });
    expect(await launchPrepare.execute(command.envelope, command.evidence)).toMatchObject({ status: "ok", new_rev: 7 });
    await run.imperium.tick();
    const spawned = h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => call.args);
    expect(spawned).toEqual([expect.objectContaining({
      projectId: "bbp1", permissionMode: "accept-edits",
      environment: { type: "host", hostId: "h1", workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
    })]);
    expect(sql(h).all("SELECT state FROM remote_dispatch")).toEqual([{ state: "bound" }]);
    expect(sql(h).all("SELECT state FROM assignment")).toEqual([{ state: "active" }]);
    // P6A-12, проверка (16): корень подаёт пуску права — в снимке действия ревизии по слоям, а не пустой перечень.
    const [{ requested_json: requested }] = sql(h).all<{ requested_json: string }>("SELECT requested_json FROM effective_agent_config") as [{ requested_json: string }];
    expect((JSON.parse(requested) as { permissions: string[] }).permissions).toEqual(["result.report", "task.update"]);
    // P3D-11: граница субъекта самого корня получает порт идентификатора — инструмент из треда попытки уже не производный.
    const [{ actor_id: actorId }] = sql(h).all<{ actor_id: string }>("SELECT actor_id FROM executor_identity") as [{ actor_id: string }];
    const [{ thread_id: threadId }] = sql(h).all<{ thread_id: string }>("SELECT thread_id FROM execution_attempt") as [{ thread_id: string }];
    const issued = run.boundary().evidence("tool", { threadId, provider: "claude-code" });
    expect(issued.ok).toBe(true);
    const established = run.storage().uow.run((tx) => (issued.ok ? run.boundary().establish(tx, issued.evidence) : undefined));
    expect(established).toMatchObject({ ok: true, value: { ok: true, subject: { actor: { id: actorId, id_permanent: true, assurance: "A1attested" } } } });
    expect(actorId).toMatch(/^exec:/);
  });
});

/** База с допущенным узлом, посеянной задачей и настройками пуска; `spoil` портит её перед следующим стартом. */
async function admitted() {
  const { storageHost, env } = await owned();
  const h = host(storageHost);
  const run = await start(h, env);
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  const node = nodeIdentity.diagnostics().nodeId!;
  const seeded = run.storage().uow.run((tx) => {
    seedWork(tx, node);
    for (const [key, value] of [["launch.allowed_projects", ["bbp1"]], ["launch.attested_providers", ["claude-code"]]] as const) {
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key, JSON.stringify(value)]);
    }
  });
  expect(seeded.ok).toBe(true);
  await vi.waitFor(() => expect(sql(h).all("SELECT 1 FROM host_environment")).toHaveLength(1));
  return { storageHost, env, h, run };
}

async function attemptStart(run: Awaited<ReturnType<typeof start>>) {
  const command = run.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 });
  return launchPrepare.execute(command.envelope, command.evidence);
}
const untouched = (h: Host) => expect(sql(h).all("SELECT id FROM execution_attempt")).toEqual([]);

describe("что корень подаёт пуску", () => {
  it("узел не допущен → node_not_local: предикат допуска подключён", async () => {
    const { h, run } = await admitted();
    sql(h).run("UPDATE cluster_node SET admission = 'pending'");
    expect(await attemptStart(run)).toMatchObject({ error: { code: "node_not_local" } });
    untouched(h);
  });

  it("сверка этого запуска не пройдена → not_ready", async () => {
    const first = await admitted();
    await first.h.unload();
    const h = host(first.storageHost);
    const run = await start(h, first.env, { attempts: async () => { throw new Error("сверка упала"); }, artifacts: async () => undefined });
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().identity).toBe("ready"));
    expect(await attemptStart(run)).toMatchObject({ error: { code: "not_ready", retryable: true } });
    untouched(h);
  });

  it("чтения тредов нет → threads_read_missing", async () => {
    const first = await admitted();
    await first.h.unload();
    const h = host(first.storageHost, { noThreadRead: true });
    const run = await start(h, first.env);
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().identity).toBe("ready"));
    expect(await attemptStart(run)).toMatchObject({ error: { code: "threads_read_missing", retryable: true } });
    untouched(h);
  });

  it("журнал не прошёл проверку → journal_down", async () => {
    const first = await admitted();
    await first.h.unload();
    sql(first.h).run("DROP TRIGGER event_no_update");
    sql(first.h).run("UPDATE event SET hash = 'подмена' WHERE seq = (SELECT min(seq) FROM event)");
    const h = host(first.storageHost);
    const run = await start(h, first.env);
    expect(run.imperium.status().journal).toBe("down");
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().identity).toBe("ready"));
    expect(await attemptStart(run)).toMatchObject({ error: { code: "journal_down", retryable: true } });
    untouched(h);
  });

  it("D749: запись среды host есть только от прошлого запуска → preflight_unverified", async () => {
    const first = await admitted();
    await first.h.unload();
    const h = host(first.storageHost, { noHosts: true });
    const run = await start(h, first.env);
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().identity).toBe("ready"));
    expect(sql(h).all("SELECT host_id FROM host_environment")).toEqual([{ host_id: "h1" }]);
    expect(await attemptStart(run)).toMatchObject({ error: { code: "preflight_unverified" } });
    untouched(h);
  });
});

describe("P3D-03g: ответ на пуск потерян, тред найден сверкой", () => {
  it("попытка снова в работе, исполнитель этого треда сдаёт result.report", async () => {
    const first = await admitted();
    first.h.fake.faults.nextSpawn("lose-response");
    expect(await attemptStart(first.run)).toMatchObject({ status: "ok" });
    await first.run.imperium.tick();
    expect(sql(first.h).all("SELECT state FROM remote_dispatch")).toEqual([{ state: "unknown" }]);
    expect(sql(first.h).all("SELECT execution_state FROM execution_attempt")).toEqual([{ execution_state: "unknown" }]);
    await first.h.unload();

    // Тот же хост BB: тред, созданный первым вызовом, на месте. Двойник знает только свой host, поэтому фильтр по нему снят.
    const fake = first.h.fake;
    const list = fake.sdk.threads.list.bind(fake.sdk.threads);
    fake.sdk.threads.list = (args) => list({ ...args, hostId: undefined } as never);
    const h = host(first.storageHost, undefined, fake);
    // Без подмены границы теста: после рестарта нужны только команды исполнителя.
    const run = await start(h);
    await vi.waitFor(() => expect(sql(h).all("SELECT state FROM remote_dispatch")).toEqual([{ state: "bound" }]));
    expect(sql(h).all("SELECT execution_state FROM execution_attempt")).toEqual([{ execution_state: "dispatching" }]);

    const threadId = sql(h).get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt")!.thread_id;
    const rev = sql(h).get<{ rev: number }>("SELECT rev FROM task WHERE id = 't1'")!.rev;
    const report = { command_id: "01930000-0000-7000-8000-0000000003ff", name: "result.report", scope: { task: "t1" }, payload: { result: "pass" }, expected_rev: rev, issued_at: first.env.clock.now, correlation_id: "c" };
    const tool = run.boundary().evidence("tool", { threadId, provider: "claude-code" });
    if (!tool.ok) throw new Error(tool.error.code);
    expect(run.application().execute(report, tool.evidence)).toMatchObject({ status: "ok" });
    expect(fake.calls.filter((call) => call.method === "threads.spawn")).toHaveLength(1);
  });
});

describe("P6A-12 и P3B-12: исполнитель с настоящим шаблоном mechanicus", () => {
  it("поручение обещает оба инструмента, и оба вызова через настоящий корень проходят", async () => {
    const { storageHost, env, h, run } = await admitted();
    const assigned = run.storage().uow.run((tx) => {
      seedRevision(tx, { id: "pr-mechanicus", set: { "authority.permissions": DEPARTMENT_TEMPLATES.mechanicus.base.map((action) => ({ action })) } });
      tx.run("UPDATE assignment SET profile_revision_id = 'pr-mechanicus' WHERE id = 'as1'");
    });
    expect(assigned.ok).toBe(true);
    expect(await attemptStart(run)).toMatchObject({ status: "ok" });
    await run.imperium.tick();
    const [{ prompt }] = h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => call.args) as [{ prompt: string }];
    expect([prompt.includes("imperium_result_report"), prompt.includes("imperium_task_transition")]).toEqual([true, true]);
    const [{ thread_id: threadId }] = sql(h).all<{ thread_id: string }>("SELECT thread_id FROM execution_attempt") as [{ thread_id: string }];
    await h.unload();

    // Настоящий корень без подмен: его граница субъекта, загрузчик прав и операции. Сверка с хостом здесь не предмет.
    const real = host(storageHost);
    let application: Application | undefined;
    let boundary: SubjectBoundary | undefined;
    await startImperium(real.bb, {
      ...imperiumParts,
      reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
      participants: [...imperiumParts.participants, { section: "executor", transports: (ctx) => ((application = ctx.application), void (boundary = ctx.boundary)) }],
    });
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().identity).toBe("ready"));
    const call = (name: string, payload: object, expected_rev: number) => {
      const issued = boundary!.evidence("tool", { threadId, provider: "claude-code" });
      if (!issued.ok) throw new Error("свидетельство не выдано");
      return application!.execute({
        command_id: `01930000-0000-7000-8000-${String(++commands).padStart(12, "0")}`, name, scope: { task: "t1" }, payload, issued_at: env.clock.now,
        correlation_id: "c-executor", expected_rev,
      }, issued.evidence);
    };
    expect(call("result.report", { result: "pass", summary: "сделано" }, 7)).toMatchObject({ status: "ok" });
    expect(call("task.transition", { to: "review" }, 7)).toMatchObject({ status: "ok", new_rev: 8 });
    expect(sql(real).all("SELECT phase FROM task WHERE id = 't1'")).toEqual([{ phase: "review" }]);
  });
});

it("пуск из корня сохраняет обязательное поручение и помечает справку с другой привязки", async () => {
  const { storageHost, env } = await owned();
  const h = host(storageHost);
  const run = await start(h, env);
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  const node = nodeIdentity.diagnostics().nodeId!;
  const by = { actor: "owner", now: env.clock.now };
  const parent = h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: "imperium" });
  const captured = "1234567890123456789012345678901234567890";
  const seeded = run.storage().uow.run(tx => {
    tx.run("INSERT OR IGNORE INTO project (id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')");
    seedWork(tx, node);
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b2','p1',?,'bbp2','active',1,1,'seed')", [node]);
    for (const [key, value] of [["launch.allowed_projects", ["bbp1"]], ["launch.attested_providers", ["claude-code"]]] as const) {
      tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')", [key, JSON.stringify(value)]);
    }
    const { definition } = developmentPipeline(family => ({ provider_id: "claude-code", model_id: family === "opus" ? "claude-opus-5-5" : "claude-sonnet-5-5" }));
    expect(saveVersion(tx, { id: "ordinary", name: "Обычная работа", base_version: 0,
      definition: { ...definition, stages: [definition.stages[0]!, definition.stages.at(-1)!] },
    }, by)).toEqual({ ok: true, version: 1 });
    createRun(tx, { campaign_id: "c1", pipeline_id: "ordinary", branch: "imperium/c1" }, by);
    expect(startRun(tx, "c1", by)).toBe(true);
    adoptMainThread(tx, by, "c1", parent);
    patchRun(tx, "c1", { prompt: "п".repeat(8000) }, by);
    addCard(tx, { task_id: "t1", campaign_id: "c1", stage_key: "dev-requirements", kind: "work", plan_key: null, role: null, label: null,
      what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    saveProjectMap(tx, { projectId: "p1", runId: "intro", bindingId: "b2", sourceKey: projectSourceKey({ type: "local_path", hostId: "h1", path: "/srv/bbp2" }), commit: captured, now: by.now, map: {
      overview: "~".repeat(6000), howTo: { build: "a".repeat(1850), run: null, check: null, install: null }, external: [], unread: [], parts: [],
    } });
    waitForProjectMapCheck(tx, "c1", by.now);
    expect(finishProjectMapCheck(tx, "c1", true, by.now)).toBe(true);
  });
  expect(seeded).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(sql(h).all("SELECT 1 FROM host_environment")).toHaveLength(1));
  const command = run.signed("attempt.start", { scope: { campaign: "c1", task: "t1" }, payload: {}, expected_rev: 6 });
  const automation = composeCapabilities(issuerOf(env).subjects.boundary).pipeline();
  if (!automation.ok) throw new Error("Не выдано свидетельство конвейера");
  const launched = await launchPrepare.execute(command.envelope, automation.evidence);
  expect(launched.error).toBeUndefined();
  expect(launched).toMatchObject({ status: "ok", new_rev: 7 });
  await run.imperium.tick();
  const [spawned] = h.fake.calls.filter(call => call.method === "threads.spawn").map(call => call.args as { projectId: string; prompt: string });
  expect(spawned?.projectId).toBe("bbp1");
  expect(spawned?.prompt).toContain("п".repeat(8000));
  expect(spawned?.prompt).toContain("Коммит: 1234567890123456789012345678901234567890 · не проверено");
  expect(spawned?.prompt.includes("~".repeat(6000))).toBe(false);
});
