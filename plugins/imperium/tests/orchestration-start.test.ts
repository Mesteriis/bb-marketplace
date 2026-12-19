// P3D-01 (T182, T203); лежит в tests/: адаптеры не импортируют композицию, а проводка берёт registerStorage из неё.
// проводка запуска — хранилище → порядок старта → журнал хоста; дескрипторы секретов едины.
import { afterAll, describe, expect, it } from "vitest";
import { createStorageHost, disposeStorageHosts, retainForWorker } from "./support/fake-storage-host.ts";
import { createReadyGate } from "../src/core/orchestration/dispatcher/startup.ts";
import { registerStorage } from "../src/composition/storage.ts";
import { SECRET_LABELS, startOrchestration, type StorageStarter, type OrchestrationBb } from "../src/adapters/bb/orchestration-start.ts";

afterAll(() => disposeStorageHosts());

const setup = (storageOver: Partial<OrchestrationBb["storage"]> = {}) => {
  const h = createStorageHost();
  const logs: string[] = [];
  const defined: unknown[] = [];
  const bb: OrchestrationBb = {
    storage: Object.assign(h.storage, storageOver) as OrchestrationBb["storage"],
    settings: { define: (d) => (defined.push(d), h.settings) },
    log: { error: (m) => void logs.push(`error:${m}`), warn: (m) => void logs.push(`warn:${m}`) },
  };
  const calls: string[] = [];
  const hooks = {
    gate: createReadyGate(),
    registerHandlers: () => void calls.push("register_handlers"),
    reconcile: { attempts: async () => void calls.push("reconcile:attempts"), artifacts: async () => void calls.push("reconcile:artifacts") },
  };
  retainForWorker([h, bb, hooks]);
  return { bb, logs, defined, calls, hooks };
};

const failing = (cause: unknown): StorageStarter => () => ({
  ok: false,
  error: { code: "migration_failed", message: "не вышло", reason: "runner_exception", cause: cause as never },
});

describe("запись причины отказа миграции в журнал хоста (R2-S1, R-01 1(б))", () => {
  const logLine = async (cause: unknown): Promise<string[]> => {
    const { bb, logs, hooks } = setup();
    await startOrchestration(bb, hooks, failing(cause));
    return logs.filter((l) => l.includes("Раннер миграций"));
  };

  it("допустимые name и code проходят как есть", async () => {
    expect(await logLine({ name: "SqliteError", code: "SQLITE_CORRUPT" })).toEqual(["error:Раннер миграций: исключение name=SqliteError code=SQLITE_CORRUPT"]);
    expect(await logLine({ name: "TypeError" })).toEqual(["error:Раннер миграций: исключение name=TypeError"]);
  });

  it("посторонний текст, перевод строки и длинная строка в журнал не попадают: name → Error, code опускается", async () => {
    const long = "A".repeat(65);
    expect(await logLine({ name: "S3CR3T пароль", code: "S3CR3T пароль" })).toEqual(["error:Раннер миграций: исключение name=Error"]);
    expect(await logLine({ name: "Err\nINJECT", code: "SQLITE\nINJECT" })).toEqual(["error:Раннер миграций: исключение name=Error"]);
    expect(await logLine({ name: long, code: long })).toEqual(["error:Раннер миграций: исключение name=Error"]);
    expect(await logLine({ name: "SqliteError", code: "sqlite_lower" })).toEqual(["error:Раннер миграций: исключение name=SqliteError"]);
    expect(await logLine({ name: 5, code: { text: "S3CR3T" } })).toEqual(["error:Раннер миграций: исключение name=Error"]);
  });

  it("границы: 64 символа проходят, 65 — нет", async () => {
    const ok64 = "A".repeat(64);
    expect(await logLine({ name: ok64, code: ok64 })).toEqual([`error:Раннер миграций: исключение name=${ok64} code=${ok64}`]);
    expect(await logLine({ name: "A".repeat(65) })).toEqual(["error:Раннер миграций: исключение name=Error"]);
  });

  it("нет cause (отказ без исключения раннера) — строки про раннер нет", async () => {
    expect(await logLine(undefined)).toEqual([]);
  });
});

describe("startOrchestration", () => {
  it("успех: ready, обработчики и сверка вызваны после миграций, журнал хоста пуст", async () => {
    const { bb, logs, calls, hooks } = setup();
    const r = await startOrchestration(bb, hooks, registerStorage);
    expect(r.outcome).toMatchObject({ status: "ready", steps: ["open_db", "migrate", "load_identity", "register_handlers", "reconcile"] });
    expect(calls).toEqual(["register_handlers", "reconcile:attempts", "reconcile:artifacts"]);
    expect(hooks.gate.isReady()).toBe(true);
    expect(logs).toEqual([]);
  });

  it("отказ раннера: ready нет, обработчики не регистрируются, текст исключения в журнал не попадает", async () => {
    const boom = Object.assign(new Error("секрет-в-тексте-исключения"), { name: "SqliteError", code: "SQLITE_BUSY" });
    const broken = new Proxy({}, { get: () => () => { throw boom; } });
    const { bb, logs, calls, hooks } = setup({ database: (() => broken) as never });
    const r = await startOrchestration(bb, hooks, registerStorage);
    expect(r.outcome).toMatchObject({ status: "failed", step: "migrate", error: { code: "migration_failed", reason: "runner_exception" } });
    expect(calls).toEqual([]);
    expect(hooks.gate.isReady()).toBe(false);
    expect(logs).toEqual([
      "error:Раннер миграций: исключение name=SqliteError code=SQLITE_BUSY",
      "error:Запуск остановлен на шаге migrate: migration_failed/runner_exception",
    ]);
    expect(logs.join("\n")).not.toContain("секрет-в-тексте-исключения");
  });

  it("проводка секретов: объект дескрипторов, отданный в bb.settings.define, тот же, что у адаптера секретов", async () => {
    const { bb, defined, hooks } = setup();
    const r = await startOrchestration(bb, hooks, registerStorage);
    expect(defined).toHaveLength(1);
    expect(defined[0]).toBe(r.descriptors);
    expect(r.descriptors).toEqual({
      mcp_token: { type: "string", label: SECRET_LABELS.mcp_token, secret: true },
      node_transport_token: { type: "string", label: SECRET_LABELS.node_transport_token, secret: true },
    });
    expect(await r.secrets.status()).toEqual({ ok: true, value: { mcp_token: "unset", node_transport_token: "unset" } });
  });

  it("карантин: в журнал хоста идёт предупреждение с причиной, ready нет", async () => {
    const { bb, logs, hooks } = setup();
    await startOrchestration(bb, hooks, registerStorage);
    hooks.gate.reset();
    await bb.storage.kv.set("imperium.persist_gen", { instance_uuid: "другой", gen: 0 });
    const r = await startOrchestration(bb, hooks, registerStorage);
    expect(r.outcome).toMatchObject({ status: "quarantined", reason: "instance_mismatch" });
    expect(logs.at(-1)).toBe("warn:Запуск остановлен: quarantined (instance_mismatch); изменения отключены до решения владельца");
  });
});
