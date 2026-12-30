// P7-08b (D873): что в продукте пишет в базу до создания очистителя. Очиститель появляется вместе с единицей работы
// (`storage-start.ts`); до неё пишут только миграции — постоянные тексты из кода без параметров, свободному тексту взяться негде.
import { afterAll, describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createArtifactDir } from "../../src/adapters/bb/artifact-dir.ts";
import { createNodeKeyStore } from "../../src/adapters/bb/credential-store.ts";
import { startImperium, type OperationsContext } from "../../src/adapters/bb/imperium-start.ts";
import { imperiumParts } from "../../src/composition/root.ts";
import { putInbox } from "../../src/core/storage/inbox.ts";
import { MIGRATIONS } from "../../src/core/storage/migrations/index.ts";
import { createFakeBb } from "../support/fake-bb.ts";
import { transportSurfaces } from "../support/transport-surfaces.ts";
import { createStorageHost, disposeStorageHosts, type StorageHost } from "../support/fake-storage-host.ts";

const journal = vi.hoisted(() => [] as string[]);
/** Очиститель, отмечающий обращение до снимка: без списка значений «обычный текст» не проверить. */
const noting = vi.hoisted(() => <T extends { text(value: unknown): unknown; record(value: unknown): unknown; dirty(value: unknown): boolean }>(real: T): T => {
  const note = (): void => void (real.dirty("проверка") && journal.push("очистка без снимка"));
  return {
    ...real,
    text: (value: unknown) => (note(), real.text(value)),
    record: (value: unknown) => (note(), real.record(value)),
    dirty: (value: unknown) => (note(), real.dirty(value)),
  };
});
vi.mock("../../src/core/storage/unit-of-work.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/core/storage/unit-of-work.ts")>();
  return {
    ...real,
    createUnitOfWork: (...args: Parameters<typeof real.createUnitOfWork>) => {
      const [port, newId, sanitizer] = args;
      journal.push(sanitizer === undefined ? "единица работы без очистителя" : "единица работы с очистителем");
      return real.createUnitOfWork(port, newId, sanitizer === undefined ? undefined : noting(sanitizer));
    },
  };
});

afterAll(() => disposeStorageHosts());

const WRITES = /^\s*(insert|update|delete|replace|create|alter|drop)\b/i;

/** Хост, записывающий в `journal` всякую запись в базу: миграции — целиком, прочее — текст оператора и число параметров. */
function watched(host: StorageHost, live: () => boolean) {
  const real = host.storage.database();
  type Db = typeof real;
  const statement = (sql: string) => {
    const prepared = real.prepare(sql);
    return new Proxy(prepared, {
      get(target, key) {
        const member = Reflect.get(target, key) as unknown;
        if (typeof member !== "function") return member;
        return (...params: unknown[]) => {
          if (live() && (key === "run" || key === "get" || key === "all") && WRITES.test(sql)) journal.push(`запись: ${sql} [параметров: ${params.length}]`);
          return Reflect.apply(member, target, params);
        };
      },
    });
  };
  const database = new Proxy(real, {
    get(target, key) {
      if (key === "prepare") return statement;
      const member = Reflect.get(target, key) as unknown;
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        if (live() && key === "exec" && WRITES.test(String(args[0]))) journal.push(`запись: ${String(args[0])} [параметров: 0]`);
        return Reflect.apply(member, target, args);
      };
    },
  }) as Db;
  return {
    ...host.storage,
    database: () => database,
    migrate: (_db: unknown, statements: readonly string[]) => {
      journal.push(...statements.map((sql) => (MIGRATIONS.includes(sql) ? "миграция" : `миграция вне списка: ${sql}`)));
      return host.storage.migrate(real as never, statements as never);
    },
  };
}

async function start(host: StorageHost): Promise<string[]> {
  journal.length = 0;
  const fake = createFakeBb({ clockStart: 100_000 });
  const disposers: (() => void | Promise<void>)[] = [];
  // Зонд режима может дописать после выгрузки: эти записи принадлежат прошлому запуску и в журнал следующего не идут.
  let live = true;
  const bb = {
    storage: watched(host, () => live), settings: { define: () => host.settings }, sdk: fake.sdk,
    log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(),
  } as unknown as BbPluginApi;
  // Корень как есть: приём событий и настоящая сверка тоже пишут только после снимка.
  const handle = await startImperium(bb, imperiumParts);
  expect(handle.status()).toMatchObject({ outcome: "ready", mode: "normal" });
  await handle.tick();
  for (const hook of disposers.reverse()) await hook();
  live = false;
  return [...journal];
}

const before = (log: readonly string[]) => log.slice(0, log.findIndex((line) => line.startsWith("единица работы")));
const units = (log: readonly string[]) => log.filter((line) => line.startsWith("единица работы"));

describe("порядок старта: до очистителя — только миграции", () => {
  it("пустая база и повторный старт", async () => {
    const host = createStorageHost();
    const first = await start(host);
    expect(units(first)).toEqual(["единица работы с очистителем"]);
    expect([...new Set(before(first))]).toEqual(["миграция"]);
    expect(before(first)).toHaveLength(MIGRATIONS.length);
    // Проверка самой проверки: после единицы работы записи в журнале видны.
    expect(first.filter((line) => line.startsWith("запись: INSERT INTO event")).length).toBeGreaterThan(0);

    const second = await start(host);
    expect(units(second)).toEqual(["единица работы с очистителем"]);
    expect(before(second).filter((line) => line !== "миграция")).toEqual([]);
    // Всякий свободный текст пишется уже со снимком значений: ни одного обращения к очистителю раньше него.
    expect([...first, ...second].filter((line) => line === "очистка без снимка")).toEqual([]);
  });
});

// P31-05b создаёт ключ узла уже после загрузки снимка: список значений обязан узнать его без очереди эффектов.
describe("ключ узла, созданный этим стартом, известен очистителю", () => {
  it("запись с ключом маскируется сразу после его создания", async () => {
    const host = createStorageHost();
    const fake = createFakeBb({ clockStart: 100_000 });
    const disposers: (() => void | Promise<void>)[] = [];
    const bb = {
      storage: host.storage, settings: { define: () => host.settings }, sdk: fake.sdk,
      log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
      onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(),
    } as unknown as BbPluginApi;
    let storage: OperationsContext["storage"] | undefined;
    const handle = await startImperium(bb, {
      ...imperiumParts, registerHandlers: () => undefined, reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
      participants: [...imperiumParts.participants, { section: "probe", operations: (ctx) => void (storage = ctx.storage) }],
    });
    expect(handle.status()).toMatchObject({ outcome: "ready" });
    const keys = createNodeKeyStore({ dir: createArtifactDir(host.storage), keyState: () => "ok" });
    const key = await vi.waitFor(async () => {
      const read = await keys.readNodeKey();
      if (!read.ok || read.value === null) throw new Error("ключа ещё нет");
      return read.value;
    });
    const written = storage!.uow.run((tx) => {
      putInbox(tx, { id: "i-key", source: "bb", sourceKey: "bb:k:t:1", payload: { body: `вот ${key}` }, receivedTs: 1 });
      return tx.get<{ payload_json: string }>("SELECT payload_json FROM inbox WHERE id = 'i-key'")!.payload_json;
    });
    expect(written).toEqual({ ok: true, value: JSON.stringify({ body: "вот credential_ref:node_key" }) });
    for (const hook of disposers.reverse()) await hook();
  });
});
