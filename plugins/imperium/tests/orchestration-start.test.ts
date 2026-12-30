// P3D-01 (T182, T203); лежит в tests/: адаптеры не импортируют композицию, а проводка берёт registerStorage из неё.
// проводка запуска — хранилище → порядок старта → журнал хоста; дескрипторы секретов едины.
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { createStorageHost, disposeStorageHosts, retainForWorker } from "./support/fake-storage-host.ts";
import { createReadyGate } from "../src/core/orchestration/dispatcher/startup.ts";
import { registerStorage } from "../src/composition/storage.ts";
import { startOrchestration, startProbeRetry, type StorageStarter, type OrchestrationBb } from "../src/adapters/bb/orchestration-start.ts";
import { createSensitiveSnapshot } from "../src/adapters/bb/sensitive-snapshot.ts";
import { startModeOf } from "../src/core/capabilities/start-mode.ts";
import { cleanerOf } from "../src/core/storage/sanitizer.ts";
import type { UnitOfWork } from "../src/core/storage/unit-of-work.ts";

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
  return { bb, logs, defined, calls, hooks, settings: h.settings };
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

  it("секреты, уборка и резервные копии объявляются одним вызовом", async () => {
    const { bb, defined, hooks } = setup();
    const r = await startOrchestration(bb, hooks, registerStorage);
    expect(defined).toHaveLength(1);
    const secrets = {
      mcp_token: { type: "string", label: "Токен MCP", secret: true },
      node_transport_token: { type: "string", label: "Токен транспорта между узлами", secret: true },
    };
    expect(r.descriptors).toEqual(secrets);
    expect(defined[0]).toEqual({
      ...secrets,
      tidyFinishedRuns: { type: "boolean", label: "Убирать треды законченных заявок", default: true },
      ideasDirectory: { type: "string", label: "Каталог «Идеи»", default: "" },
      backupDaily: { type: "boolean", label: "Создавать резервную копию ежедневно", default: true },
      backupPath: { type: "string", label: "Каталог резервных копий", description: "Абсолютный путь вне каталога плагина. Пустое поле оставляет каталог по умолчанию.", default: "" },
      backupKeep: { type: "number", label: "Сколько резервных копий хранить", default: 7, experimental_schema: expect.any(Object) },
    });
    for (const [setting, descriptor] of Object.entries(r.descriptors)) expect((defined[0] as Record<string, unknown>)[setting]).toBe(descriptor);
    expect(await r.secrets.status()).toEqual({ ok: true, value: { mcp_token: "unset", node_transport_token: "unset" } });
  });

  it("копия перед обновлением не сделана: журнал хоста называет код отказа", async () => {
    const { bb, logs, hooks } = setup();
    const refused: typeof registerStorage = (...args) => {
      const started = registerStorage(...args);
      return started.ok ? { ...started, value: { ...started.value, backup: { status: "failed", code: "contains_secret" } } } : started;
    };
    await startOrchestration(bb, hooks, refused);
    expect(logs).toContain("warn:Копия базы перед обновлением не сделана: contains_secret");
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

describe("предварительный карантин до запуска хранилища (P3D-01c)", () => {
  const spy = (seen: unknown[]): StorageStarter => (bb, register, quarantine) => (seen.push(quarantine), registerStorage(bb, register, quarantine));

  it("первый запуск и повтор без причины — в хранилище идёт null", async () => {
    const { bb, hooks } = setup();
    const seen: unknown[] = [];
    await startOrchestration(bb, hooks, spy(seen));
    hooks.gate.reset();
    await startOrchestration(bb, hooks, spy(seen));
    expect(seen).toEqual([null, null]);
  });

  it("проверка, которая бросила, — не «причин нет»: в хранилище идёт meta_unreadable", async () => {
    let broken = true;
    const { bb, hooks, logs } = setup();
    const database = bb.storage.database.bind(bb.storage);
    (bb.storage as { database: unknown }).database = () => {
      if (broken) {
        broken = false;
        throw new Error("секрет");
      }
      return database();
    };
    const seen: unknown[] = [];
    await startOrchestration(bb, hooks, spy(seen));
    expect(seen).toEqual(["meta_unreadable"]);
    expect(logs.join("\n")).not.toContain("секрет");
  });

  it("чужое зеркало при непустой базе — причина instance_mismatch передана в запуск хранилища, исход quarantined", async () => {
    const { bb, hooks, calls } = setup();
    await startOrchestration(bb, hooks, registerStorage);
    hooks.gate.reset();
    calls.length = 0;
    await bb.storage.kv.set("imperium.persist_gen", { instance_uuid: "другой", gen: 0 });
    const seen: unknown[] = [];
    const r = await startOrchestration(bb, hooks, spy(seen));
    expect(seen).toEqual(["instance_mismatch"]);
    expect(r.outcome).toMatchObject({ status: "quarantined", reason: "instance_mismatch" });
    expect(calls).toEqual([]);
  });
});

describe("режим запуска (T427): литералы", () => {
  const b2 = (available: boolean, detail: string) => [{ surface: "B2", available, detail }] as never;
  it.each([
    ["таймаут зонда", { storageReady: true, probe: { status: "timeout" as const }, rows: [] }, "safe", "blocked.capability_unknown"],
    ["отказ зонда", { storageReady: true, probe: { status: "failed" as const }, rows: b2(true, "found") }, "safe", "blocked.capability_unknown"],
    ["зонд ещё идёт", { storageReady: true, probe: { status: "pending" as const }, rows: [] }, "safe", "blocked.capability_unknown"],
    ["B2 нет у хоста", { storageReady: true, probe: { status: "ok" as const }, rows: b2(false, "absent") }, "read_only", "blocked.threads_read_missing"],
    ["B2 отклонён хостом", { storageReady: true, probe: { status: "ok" as const }, rows: b2(false, "host_rejected") }, "read_only", "blocked.threads_read_missing"],
    ["зонд B2 не удался", { storageReady: true, probe: { status: "ok" as const }, rows: b2(false, "probe_failed") }, "safe", "blocked.capability_unknown"],
    ["B2 найден", { storageReady: true, probe: { status: "ok" as const }, rows: b2(true, "found") }, "normal", null],
    ["строки B2 нет", { storageReady: true, probe: { status: "ok" as const }, rows: [] }, "safe", "blocked.capability_unknown"],
    ["нет хранилища", { storageReady: false, probe: { status: "ok" as const }, rows: b2(true, "found") }, "safe", "blocked.storage_missing"],
  ])("%s → %s", (_name, facts, mode, blockKey) => {
    expect(startModeOf(facts)).toEqual({ mode, blockKey });
  });

  it("режим выбирает ядро: в адаптерах нет ни имени режима только чтения, ни ключей блокировки", () => {
    const adapters = new URL("../src/adapters/bb/", import.meta.url);
    const sources = readdirSync(adapters).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    expect(sources.filter((file) => /(^|[^a-z_])read_only|blocked\./.test(readFileSync(new URL(file, adapters), "utf8")))).toEqual([]);
  });
});

describe("повтор зонда (T427): интервалы на внедрённых часах", () => {
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  const harness = (statuses: ("ok" | "failed" | "timeout")[]) => {
    const delays: number[] = [];
    const applied: string[] = [];
    let next: (() => void) | undefined;
    let cancelled = 0;
    const retry = startProbeRetry({
      clock: { schedule: (delay, run) => (delays.push(delay), (next = run), () => void (cancelled += 1)) },
      probe: async () => ({ status: statuses.shift() ?? "failed", rows: [] }),
      apply: (facts) => void applied.push(facts.status),
    });
    return { delays, applied, retry, cancelled: () => cancelled, fire: async () => (next!(), await settle()) };
  };

  it("отказы: 5 с, 15 с, 60 с, затем каждые 300 с; успех повтор останавливает; каждый исход применяется", async () => {
    const t = harness(["timeout", "failed", "failed", "failed", "failed", "ok"]);
    await settle();
    for (let i = 0; i < 5; i += 1) await t.fire();
    expect(t.delays).toEqual([5_000, 15_000, 60_000, 300_000, 300_000]);
    expect(t.applied).toEqual(["timeout", "failed", "failed", "failed", "failed", "ok"]);
  });

  it("отказ сборки самого зонда — отказ зонда: режим применён, повтор назначен", async () => {
    const delays: number[] = [];
    const applied: string[] = [];
    startProbeRetry({
      clock: { schedule: (delay) => (delays.push(delay), () => undefined) },
      probe: async () => { throw new Error("сборка"); },
      apply: (facts) => void applied.push(facts.status),
    });
    await settle();
    expect([applied, delays]).toEqual([["failed"], [5_000]]);
  });

  it("stop() снимает назначенный повтор, поздний исход зонда режим не меняет", async () => {
    const t = harness(["failed", "ok"]);
    await settle();
    t.retry.stop();
    expect(t.cancelled()).toBe(1);
    await t.fire();
    expect(t.applied).toEqual(["failed"]);
  });
});

describe("P7-08b: снимок известных значений при старте", () => {
  const start = async (over: { settings?: unknown; storage?: ReturnType<typeof setup> } = {}) => {
    const s = over.storage ?? setup();
    let uow: UnitOfWork | undefined;
    const capture: StorageStarter = (bb, register, quarantine, sanitizer) => {
      const started = registerStorage(bb, register, quarantine, sanitizer);
      if (started.ok) uow = started.value.uow;
      return started;
    };
    const bb = over.settings === undefined ? s.bb : { ...s.bb, settings: { define: () => over.settings as never } };
    const sensitive = createSensitiveSnapshot();
    const started = await startOrchestration(bb, { ...s.hooks, sensitive }, capture);
    return { ...s, started, sensitive, uow: uow! };
  };
  const cleaned = (uow: UnitOfWork, text: string) => {
    const run = uow.run((tx) => cleanerOf(tx)!.text(text));
    return run.ok ? run.value : `${run.error.code}/${run.error.reason}`;
  };

  it("значения настроек известны до регистрации обработчиков; запись через порт и панель действует сразу", async () => {
    const s = setup();
    await s.settings.experimental_set({ mcp_token: "SECRET-CANARY-1" });
    const seen: string[] = [];
    s.hooks.registerHandlers = () => void seen.push("register");
    const h = await start({ storage: s });
    expect(h.sensitive.loaded()).toBe(true);
    expect(cleaned(h.uow, "a SECRET-CANARY-1")).toBe("a credential_ref:mcp_token");
    expect((await h.started.secrets.port.writeSecret("node_transport_token", "SECRET-CANARY-2")).ok).toBe(true);
    expect(cleaned(h.uow, "SECRET-CANARY-2")).toBe("credential_ref:node_transport_token");
    await s.settings.experimental_set({ mcp_token: "SECRET-CANARY-3" });
    expect(cleaned(h.uow, "SECRET-CANARY-3 SECRET-CANARY-1")).toBe("credential_ref:mcp_token [redacted]");
  });

  it("ключ узла читается только при key_state = ok", async () => {
    const h = await start();
    expect(h.sensitive.known()).toEqual([]);
    expect(h.sensitive.loaded()).toBe(true);
  });

  it("настройки не читаются: старт идёт, свободный текст не записывается, в журнале хоста нет текста ошибки", async () => {
    const h = await start({ settings: { get: () => Promise.reject(new Error("SECRET-CANARY-1")), experimental_set: async () => ({}) } });
    expect(h.started.outcome.status).toBe("ready");
    expect(h.sensitive.loaded()).toBe(false);
    expect(cleaned(h.uow, "обычный")).toBe("invalid_argument/sensitive_payload");
    expect(h.logs.join("\n")).not.toContain("SECRET");
  });

  it("строка причины отказа миграции в журнале хоста проходит очистку", async () => {
    const s = setup();
    const sensitive = createSensitiveSnapshot();
    await startOrchestration(s.bb, { ...s.hooks, sensitive }, failing({ name: "AKIA" + "A1B2C3D4E5F6G7H8" }));
    expect(s.logs.filter((line) => line.includes("Раннер миграций"))).toEqual(["error:Раннер миграций: исключение name=[redacted]"]);
  });
});
