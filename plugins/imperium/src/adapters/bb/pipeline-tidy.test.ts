import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakeBb } from "../../../tests/support/fake-bb.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { loseArchiveReply, sdkWithTidyCascade, seedTidy } from "../../../tests/support/tidy-fixtures.ts";
import { createDispatcher } from "../../core/orchestration/dispatcher/dispatcher.ts";
import { adapterError } from "../../core/ports/index.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { createOutboxRepository, enqueue } from "../../core/storage/outbox.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { tidyArchiveCheck } from "./pipeline-tidy.ts";
import { reconcileTidy } from "./tidy-reconcile.ts";
import { createThreadsAdapter } from "./threads.ts";

type BB = TransportsContext["bb"];
type Cascade = BB["sdk"]["threads"]["experimental_listCascade"];
const ROOT = "thr_fake_1";
const CHILD = "thr_fake_2";

let storage: TestStorage;
beforeEach(() => {
  storage = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  storage.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding', 'p', 'n', 'bb-p', 'active', 1, 1, 'seed')");
});
afterEach(() => storage.close());

const response = (cascadeThreadIds: unknown) => ({ threads: [{ threadId: ROOT, cascadeThreadIds }] });
const controls = new Set(["threads.archive", "threads.spawn", "threads.send", "threads.stop", "threads.delete"]);

interface Case {
  readonly title: string;
  readonly read?: () => unknown;
  readonly child?: "чужой" | "ничей" | "владелец писал";
  readonly expected: readonly string[];
}

const cases: readonly Case[] = [
  { title: "метода нет", expected: [] },
  { title: "исключение чтения", read: () => { throw new Error("чтение не удалось"); }, expected: [] },
  { title: "ответ без threads", read: () => ({}), expected: [] },
  { title: "ответ с лишним полем", read: () => ({ ...response([]), incomplete: true }), expected: [] },
  { title: "элемент ответа с лишним полем", read: () => ({ threads: [{ threadId: ROOT, cascadeThreadIds: [], incomplete: true }] }), expected: [] },
  { title: "зависимые треды не массив", read: () => response(CHILD), expected: [] },
  { title: "зависимый тред без строкового id", read: () => response([ROOT, 7]), expected: [] },
  { title: "строки для треда нет", read: () => ({ threads: [] }), expected: [] },
  { title: "строка другого треда", read: () => ({ threads: [{ threadId: CHILD, cascadeThreadIds: [] }] }), expected: [] },
  { title: "зависимый из другой заявки", read: () => response([ROOT, CHILD]), child: "чужой", expected: [] },
  { title: "зависимый вне заявок", read: () => response([ROOT, CHILD]), child: "ничей", expected: [] },
  { title: "в свой зависимый писал владелец", read: () => response([ROOT, CHILD]), child: "владелец писал", expected: [] },
  { title: "свой id в каскаде повторяется", read: () => response([ROOT, ROOT]), expected: [] },
  { title: "своего id нет в пустом каскаде", read: () => response([]), expected: ["threads.archive"] },
  { title: "каскад пуст", read: () => response([ROOT]), expected: ["threads.archive"] },
];

function prepareThreads(fake: ReturnType<typeof createFakeBb>, child: Case["child"]) {
  const parent = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium" });
  fake.controls.confirmStop(parent);
  seedTidy(storage, "run", "done", parent);
  if (child === undefined) return;
  const dependent = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium", lifecycleOwnerThreadId: parent });
  fake.controls.confirmStop(dependent);
  if (child === "чужой") seedTidy(storage, "other", "done", dependent);
  if (child === "владелец писал") {
    seedTidy(storage, "run", "done", dependent, "n", "verify", "run-thr_fake_1");
    fake.controls.writeAsOwner(dependent);
  }
}

it.each(cases)("$title", async ({ read, child, expected }) => {
  const fake = createFakeBb();
  prepareThreads(fake, child);
  const uow = createUnitOfWork(storage.port, () => null);
  const checked = vi.fn(async (_args: Parameters<Cascade>[0]) => read?.());
  const sdk = sdkWithTidyCascade(fake, read === undefined ? undefined : checked);
  const bb = { sdk, pluginId: "imperium" } as unknown as BB;
  const dispatcher = createDispatcher({
    uow, outbox: createOutboxRepository(uow), clock: fake.clock, isReady: () => true, safeMode: () => null, recoverStops: () => {},
    threads: createThreadsAdapter(sdk, tidyArchiveCheck({ bb, uow, nodeId: "n", enabled: async () => true, now: fake.clock.now })),
    federation: { sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "нет связи") }) },
  });
  const queued = uow.run((tx) => enqueue(tx, {
    id: "one", kind: "thread.archive", effectClass: "idempotent", dedupeKey: "pipeline:tidy:delivery:thr_fake_1",
    payload: { threadId: "thr_fake_1", campaignId: "run" }, createdAt: fake.clock.now(), createdBy: "pipeline",
  }));
  expect(queued.ok).toBe(true);
  dispatcher.start();
  try {
    expect(await dispatcher.tick()).toMatchObject({ claimed: 1 });
    expect(fake.calls.map(({ method }) => method).filter((method) => controls.has(method))).toEqual(expected);
    if (read !== undefined) expect(checked.mock.calls).toEqual([[{ action: "archive", threadIds: ["thr_fake_1"], signal: expect.any(AbortSignal) }]]);
    else expect(checked.mock.calls).toEqual([]);
  } finally {
    dispatcher.stop();
  }
});

it("после обрыва ответа архивирование сверяется по прежнему треду и не повторяется", async () => {
  const fake = createFakeBb();
  prepareThreads(fake, undefined);
  const uow = createUnitOfWork(storage.port, () => null);
  const sdk = sdkWithTidyCascade(fake, async () => response([ROOT]));
  const bb = { sdk: loseArchiveReply(sdk), pluginId: "imperium" } as unknown as BB;
  const dispatcher = createDispatcher({
    uow, outbox: createOutboxRepository(uow), clock: fake.clock, isReady: () => true, safeMode: () => null, recoverStops: () => {},
    threads: createThreadsAdapter(bb.sdk, tidyArchiveCheck({ bb, uow, nodeId: "n", enabled: async () => true, now: fake.clock.now })),
    federation: { sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "нет связи") }) },
  });
  expect(uow.run(tx => enqueue(tx, {
    id: "archive-once", kind: "thread.archive", effectClass: "idempotent", dedupeKey: `pipeline:tidy:delivery:${ROOT}`,
    payload: { threadId: ROOT, campaignId: "run" }, createdAt: fake.clock.now(), createdBy: "pipeline",
  }))).toMatchObject({ ok: true });
  dispatcher.start();
  try { expect(await dispatcher.tick()).toMatchObject({ unknown: 1 }); }
  finally { dispatcher.stop(); }
  expect(storage.port.get("SELECT state FROM outbox WHERE id = 'archive-once'")).toEqual({ state: "unknown" });
  fake.clock.advance(120_000);
  const restarted = createUnitOfWork(storage.port, () => null);
  await reconcileTidy({ ...bb, sdk: sdk as unknown as BB["sdk"] }, restarted, fake.clock.now);
  expect(storage.port.get("SELECT state FROM outbox WHERE id = 'archive-once'")).toEqual({ state: "done" });
  expect(fake.calls.filter(({ method }) => method === "threads.archive")).toHaveLength(1);
});
