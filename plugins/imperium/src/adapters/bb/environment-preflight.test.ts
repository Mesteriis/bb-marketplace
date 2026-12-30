// P3C-10: запуск preflight после старта — порядок, параллельность, пределы, отказы и остановка. Двойник SDK, настоящая транзакция.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { StorageBusyError } from "../../core/storage/sql-port.ts";
import { createUnitOfWork, type UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { readCurrentEnvironment } from "../../core/application/view/environment-read.ts";
import { COLLECT_LIMIT_MS, createEnvironmentPreflight, type PreflightContext, type PreflightOptions } from "./environment-preflight.ts";
import type { EnvironmentProbe, EnvironmentProbeDeps } from "./environment-probe.ts";

type Raw = Record<string, unknown>;
const UNVERIFIED = ["write_probe_not_performed", "bb_code_dir_unverified", "os_user_unverified", "nested_paths_unverified"] as const;
const REASONS = ["probe_unavailable", "g2_unverified", "same_server", "platform_not_linux"];
const MARKER = "SECRET-MARKER-77";
const LINE = (code: string) => `Preflight среды: сбор не выполнен (${code})`;

let st: TestStorage;
let uow: UnitOfWork;
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  process.off("unhandledRejection", onUnhandled);
  st.close();
});

/** Даёт выполниться всем готовым продолжениям. */
const flush = () => vi.advanceTimersByTimeAsync(0);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

interface Sdk {
  readonly hosts?: () => Promise<unknown>;
  readonly config?: () => Promise<unknown>;
}

const sdkDouble = (answers: Sdk = {}) => {
  const used = { client: 0, hostCalls: 0, plugins: 0, threads: 0 };
  const order: string[] = [];
  const log: string[] = [];
  const disposers: (() => void)[] = [];
  const line = (message: string) => void log.push(message);
  const bb = {
    pluginId: "imperium",
    server: { experimental_dataDir: "/srv/bb" },
    hosts: {
      experimental_client: () => {
        used.client += 1;
        return { call: async () => ((used.hostCalls += 1), { method: "unavailable" }) };
      },
    },
    sdk: {
      system: { config: answers.config ?? (async () => ({ serverId: "s1" })) },
      hosts: { list: () => (order.push("hosts.list"), (answers.hosts ?? (async () => [{ id: "h1" }]))()) },
      plugins: { list: async () => ((used.plugins += 1), { plugins: [] }) },
      get threads() {
        used.threads += 1;
        return {};
      },
    },
    onDispose: (hook: () => void) => {
      order.push("onDispose");
      disposers.push(hook);
    },
    log: { debug: line, info: line, warn: line, error: line },
  };
  return { bb: bb as unknown as PreflightContext["bb"], used, order, log, dispose: () => disposers.forEach((hook) => hook()) };
};

const context = (bb: PreflightContext["bb"], bootId = "b1", storage: PreflightContext["storage"] = { uow }): PreflightContext => ({
  bb, storage, nodeId: "n1", bootId, clock: { now: () => 1000 },
});

/** Двойник пробы: сбор отвечает по команде теста, методы порта считаются и до заполнения порта бросают. */
const probes = (fill: "on_answer" | "before_answer" = "on_answer") => {
  const collects: { hostId: string; answer: ReturnType<typeof deferred<void>> }[] = [];
  const made: EnvironmentProbeDeps[] = [];
  const calls: string[] = [];
  const createProbe = (deps: EnvironmentProbeDeps): EnvironmentProbe => {
    made.push(deps);
    let collected = false;
    const fact = <T>(name: string, value: T): T => {
      calls.push(name);
      if (!collected) throw new Error("not collected");
      return value;
    };
    return {
      async collect(hostId) {
        const answer = deferred<void>();
        collects.push({ hostId, answer });
        collected = fill === "before_answer";
        await answer.promise;
        collected = true;
        return { hostId, unverified: UNVERIFIED, reasons: [] as never, permissions: [], unanswered: [] };
      },
      topology: (hostId) => fact("topology", { imperiumServerId: "s1", agentServerId: "s1", imperiumHosts: [hostId], agentHostId: hostId }),
      probeFiles: () => fact("files", { method: "unavailable" as const }),
      probeCredentials: () => fact("creds", { state: "unavailable" as const }),
      probeEnforced: () => fact("enforced", false),
      platform: () => fact("platform", { controller: "darwin" as const, agent: "unknown" as const }),
    };
  };
  return { createProbe, collects, made, calls };
};

const start = (sdk = sdkDouble(), options: PreflightOptions = {}, ctx: PreflightContext = context(sdk.bb)) => {
  const preflight = createEnvironmentPreflight({ controllerPlatform: "darwin", ...options });
  preflight.transports(ctx);
  return { preflight, sdk };
};

const rows = () => st.port.all<Raw>("SELECT * FROM host_environment ORDER BY host_id");
const events = () =>
  st.port
    .all<{ result: string; correlation_id: string; payload_json: string }>("SELECT result, correlation_id, payload_json FROM event ORDER BY seq")
    .map((e) => ({ result: e.result, correlation: e.correlation_id, payload: JSON.parse(e.payload_json) as Raw }));
const view = (over: Raw = {}) => ({
  current: true, hostId: "h1", envMode: "P", isolation: "gateway_only", method: "unavailable", evidenceLevel: "none", hostProbe: "disabled", at: 1000,
  reasons: REASONS, unverified: UNVERIFIED, ...over,
});

describe("(1) сквозной литерал: настоящий адаптер пробы", () => {
  it("функция участка возвращается раньше сбора; после ответа — строка П, одно событие, диагностика", async () => {
    const config = deferred<unknown>();
    const sdk = sdkDouble({ config: () => config.promise });
    const preflight = createEnvironmentPreflight({ controllerPlatform: "darwin" });
    expect(preflight.transports(context(sdk.bb))).toBeUndefined();
    await flush();
    expect([rows(), events()]).toEqual([[], []]);
    expect(preflight.diagnostics()).toEqual({ pending: true, hosts: [], node: null });

    config.resolve({ serverId: "s1" });
    await flush();
    expect(rows()).toEqual([
      {
        node_id: "n1", host_id: "h1", provider: null, env_mode: "P", isolation: "gateway_only", topology_checked: 0, method: "unavailable",
        evidence_level: "none", at: 1000, created_at: 1000, updated_at: 1000, created_by: "environment-preflight",
      },
    ]);
    expect(events()).toEqual([
      {
        result: "ok", correlation: "b1",
        payload: {
          node_id: "n1", host_id: "h1", env_mode: "P", isolation: "gateway_only", topology_checked: false, method: "unavailable",
          evidence_level: "none", host_probe: "disabled", reasons: REASONS, unverified: UNVERIFIED, permissions: [], unanswered: [],
        },
      },
    ]);
    expect(preflight.diagnostics()).toEqual({ pending: false, hosts: [view()], node: null });
    expect(sdk.used).toEqual({ client: 0, hostCalls: 0, plugins: 0, threads: 0 });
    expect(sdk.log).toEqual([]);
  });

  it("до запуска участка диагностика пуста и ждёт", () => {
    expect(createEnvironmentPreflight().diagnostics()).toEqual({ pending: true, hosts: [], node: null });
  });

  it("(6) адаптеру пробы подано hostProbe disabled, пробный тред не подан", async () => {
    const double = probes();
    start(sdkDouble(), { createProbe: double.createProbe });
    await flush();
    expect(double.made[0]).toMatchObject({ hostProbe: "disabled", controllerPlatform: "darwin" });
    expect(double.made.every((deps) => deps.threadProbe === undefined)).toBe(true);
  });
});

describe("(2), (3) порядок по host и отказ сбора", () => {
  it("(2) preflight не читает порт до завершения сбора", async () => {
    const double = probes();
    start(sdkDouble(), { createProbe: double.createProbe });
    await flush();
    expect(double.collects.map((c) => c.hostId)).toEqual(["h1"]);
    expect(double.calls).toEqual([]);
    double.collects[0]!.answer.resolve();
    await flush();
    expect(double.calls).toEqual(["topology", "files", "creds", "enforced", "platform"]);
    expect(events().map((e) => e.result)).toEqual(["ok"]);
  });

  const failed = (code: string) => ({
    result: code, correlation: "b1",
    payload: expect.objectContaining({
      env_mode: "P", isolation: "gateway_only", host_probe: "disabled", unverified: [], permissions: [], unanswered: [],
      reasons: expect.arrayContaining([code, "g2_unverified", "probe_failed:files"]),
    }),
  });

  it("(3) сбор отклонён: строка П, код без текста ошибки", async () => {
    const double = probes();
    const { sdk, preflight } = start(sdkDouble(), { createProbe: double.createProbe });
    await flush();
    double.collects[0]!.answer.reject(new Error(MARKER));
    await flush();
    expect(rows()).toMatchObject([{ host_id: "h1", env_mode: "P", isolation: "gateway_only" }]);
    expect(events()).toEqual([failed("collect_failed")]);
    expect(sdk.log).toEqual([LINE("collect_failed")]);
    expect(JSON.stringify([st.port.all("SELECT * FROM event"), sdk.log])).not.toContain(MARKER);
    expect(preflight.diagnostics().pending).toBe(false);
  });

  it("(3) порт, заполненный до отказа сбора, не читается: считается по пустому", async () => {
    const double = probes("before_answer");
    start(sdkDouble(), { createProbe: double.createProbe });
    await flush();
    double.collects[0]!.answer.reject(new Error(MARKER));
    await flush();
    expect(events()).toEqual([failed("collect_failed")]);
  });

  it("(3) сбор молчит дольше 30 000 мс: collect_timeout; поздний ответ записей не добавляет", async () => {
    const double = probes();
    const { sdk } = start(sdkDouble(), { createProbe: double.createProbe });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(events()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(COLLECT_LIMIT_MS).toBe(30_000);
    expect(events()).toEqual([failed("collect_timeout")]);
    double.collects[0]!.answer.resolve();
    await flush();
    expect(events()).toHaveLength(1);
    expect(sdk.log).toEqual([LINE("collect_timeout")]);
  });
});

/** Хранилище, у которого запись бросает, как занятая база (`StorageBusyError`) или драйвер. */
const throwing = (error: Error): PreflightContext["storage"] => ({
  uow: {
    run: () => {
      throw error;
    },
    read: uow.read,
  },
});
const NOT_WRITTEN = (code: string) => `Preflight среды: запись не выполнена (${code})`;

describe("(5), (7) сбой записи и неожиданный сбой старт не останавливают", () => {
  it("(5) событие не записалось: строки нет, одна строка журнала с кодом", async () => {
    st.port.run(`CREATE TRIGGER no_event BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, '${MARKER}'); END`);
    const { sdk, preflight } = start();
    await flush();
    expect(rows()).toEqual([]);
    expect(sdk.log).toEqual([NOT_WRITTEN("constraint_violation")]);
    expect(preflight.diagnostics()).toEqual({ pending: false, hosts: [], node: null, writeFailure: "constraint_violation" });
  });

  it.each([
    ["занятая база", new StorageBusyError(), "storage_busy"],
    ["ошибка драйвера", new Error(MARKER), "storage_error"],
  ])("T1382-r1: событие уровня узла не записалось (%s): сбор завершён, код вместо вечного ожидания", async (_name, error, code) => {
    const sdk = sdkDouble({ hosts: async () => [] });
    const { preflight } = start(sdk, {}, context(sdk.bb, "b1", throwing(error)));
    await flush();
    expect(preflight.diagnostics()).toEqual({ pending: false, hosts: [], node: null, writeFailure: code });
    expect(sdk.log).toEqual([LINE("hosts_list_empty"), NOT_WRITTEN(code)]);
    expect(JSON.stringify(sdk.log)).not.toContain(MARKER);
  });

  it("T1382-r1: запись host не прошла во втором запуске: прежняя запись — история, для решений записи нет", async () => {
    const preflight = createEnvironmentPreflight();
    preflight.transports(context(sdkDouble().bb, "b1"));
    await flush();
    const sdk = sdkDouble();
    preflight.transports(context(sdk.bb, "b2", throwing(new StorageBusyError())));
    await flush();
    expect(preflight.diagnostics()).toMatchObject({ pending: false, hosts: [{ hostId: "h1", current: false }], writeFailure: "storage_busy" });
    expect(uow.read((reader) => readCurrentEnvironment(reader, "n1", "b2", "h1"))).toBeNull();
    expect(sdk.log).toEqual([NOT_WRITTEN("storage_busy")]);
  });

  it("T1382-r1: новый запуск не наследует код прежнего отказа записи", async () => {
    const preflight = createEnvironmentPreflight();
    preflight.transports(context(sdkDouble().bb, "b1", throwing(new StorageBusyError())));
    await flush();
    preflight.transports(context(sdkDouble().bb, "b2"));
    await flush();
    expect(preflight.diagnostics()).toEqual({ pending: false, hosts: [view()], node: null });
  });

  it("(7) участок не бросает, даже если хост отверг обработчик остановки", async () => {
    const sdk = sdkDouble();
    const bb = { ...sdk.bb, sdk: sdk.bb.sdk, onDispose: () => { throw new Error(MARKER); } } as PreflightContext["bb"];
    expect(() => createEnvironmentPreflight().transports(context(bb))).not.toThrow();
    await flush();
    expect(events()).toEqual([]);
    expect(sdk.log).toEqual([LINE("preflight_failed")]);
  });
});

describe("T1382-r1: создание пробы бросило — событие по host, как при отклонённом сборе", () => {
  it("строка П и событие collect_failed по этому host; другой host записан как обычно; текста ошибки нет", async () => {
    const double = probes();
    const createProbe = (deps: EnvironmentProbeDeps): EnvironmentProbe => {
      const hosts = deps.readHosts!() as readonly { id: string }[];
      if (double.made.length === 0 && hosts.length === 2) {
        double.made.push(deps);
        throw new Error(MARKER);
      }
      return double.createProbe(deps);
    };
    const sdk = sdkDouble({ hosts: async () => [{ id: "h1" }, { id: "h2" }] });
    const { preflight } = start(sdk, { createProbe });
    await flush();
    double.collects[0]!.answer.resolve();
    await flush();
    expect(events().map((e) => [e.payload.host_id, e.result])).toEqual([["h1", "collect_failed"], ["h2", "ok"]]);
    expect(events()[0]!.payload).toMatchObject({
      env_mode: "P", isolation: "gateway_only", unverified: [], permissions: [], unanswered: [],
      reasons: expect.arrayContaining(["collect_failed", "g2_unverified", "probe_failed:files"]),
    });
    expect(rows().map((r) => r.host_id)).toEqual(["h1", "h2"]);
    expect(sdk.log).toEqual([LINE("collect_failed")]);
    expect(JSON.stringify([st.port.all("SELECT * FROM event"), sdk.log])).not.toContain(MARKER);
    expect(preflight.diagnostics().pending).toBe(false);
  });
});

describe("(8) несколько host", () => {
  it("сборы идут одновременно; порядок ответов не важен; повтор идентификатора — одна запись", async () => {
    const double = probes();
    const sdk = sdkDouble({ hosts: async () => [{ id: "h1" }, { id: "h2" }, { id: "h1" }] });
    const { preflight } = start(sdk, { createProbe: double.createProbe });
    await flush();
    expect(double.collects.map((c) => c.hostId)).toEqual(["h1", "h2"]);
    double.collects[1]!.answer.resolve();
    await flush();
    expect(events().map((e) => e.payload.host_id)).toEqual(["h2"]);
    expect(preflight.diagnostics().pending).toBe(true);
    double.collects[0]!.answer.resolve();
    await flush();
    expect(events().map((e) => e.payload.host_id)).toEqual(["h2", "h1"]);
    expect(rows().map((r) => r.host_id)).toEqual(["h1", "h2"]);
    expect(preflight.diagnostics().pending).toBe(false);
  });
});

describe("(8) один снимок списка host на запуск: настоящий адаптер пробы", () => {
  it("два host: hosts.list у SDK — 1, system.config — 2; топология каждого — из снимка", async () => {
    const used = { hosts: 0, config: 0 };
    const sdk = sdkDouble({
      hosts: async () => ((used.hosts += 1), [{ id: "h1" }, { id: "h2" }]),
      config: async () => ((used.config += 1), { serverId: "s1" }),
    });
    start(sdk);
    await flush();
    expect(used).toEqual({ hosts: 1, config: 2 });
    expect(events().map((e) => e.payload.reasons)).toEqual([REASONS, REASONS]);
  });

  it("диагностика нового запуска показывает прежнюю запись историей до своей записи", async () => {
    const double = probes();
    const preflight = createEnvironmentPreflight({ createProbe: double.createProbe });
    preflight.transports(context(sdkDouble().bb, "b1"));
    await flush();
    double.collects[0]!.answer.resolve();
    await flush();
    preflight.transports(context(sdkDouble().bb, "b2"));
    await flush();
    expect(preflight.diagnostics()).toMatchObject({ pending: true, hosts: [{ hostId: "h1", current: false }] });
    double.collects[1]!.answer.resolve();
    await flush();
    expect(preflight.diagnostics()).toMatchObject({ pending: false, hosts: [{ hostId: "h1", current: true }] });
  });
});

describe("(9) срок жизни запуска", () => {
  it("обработчик остановки поставлен до первого ожидания", () => {
    const { sdk } = start();
    expect(sdk.order).toEqual(["onDispose", "hosts.list"]);
  });

  it.each([
    ["ответом", (list: ReturnType<typeof deferred<unknown>>) => list.resolve([{ id: "h1" }])],
    ["отказом", (list: ReturnType<typeof deferred<unknown>>) => list.reject(new Error(MARKER))],
    ["пустым списком", (list: ReturnType<typeof deferred<unknown>>) => list.resolve([])],
  ])("остановка во время hosts.list, затем он завершается %s: ни сбора, ни записей", async (_name, finish) => {
    const list = deferred<unknown>();
    const double = probes();
    const { sdk } = start(sdkDouble({ hosts: () => list.promise }), { createProbe: double.createProbe });
    sdk.dispose();
    finish(list);
    await flush();
    expect(double.collects).toEqual([]);
    expect([rows(), events()]).toEqual([[], []]);
  });

  it.each([
    ["ответом", (answer: ReturnType<typeof deferred<void>>) => answer.resolve()],
    ["отказом", (answer: ReturnType<typeof deferred<void>>) => answer.reject(new Error(MARKER))],
  ])("остановка после завершения сбора %s и до записи: записей 0", async (_name, finish) => {
    const double = probes();
    const { sdk } = start(sdkDouble(), { createProbe: double.createProbe });
    await flush();
    finish(double.collects[0]!.answer);
    sdk.dispose();
    await flush();
    expect([rows(), events()]).toEqual([[], []]);
    expect(sdk.log).toEqual([]);
  });

  it("новый запуск: поздний ответ прежнего записей не даёт, хотя прежний не остановлен", async () => {
    const double = probes();
    const preflight = createEnvironmentPreflight({ createProbe: double.createProbe });
    preflight.transports(context(sdkDouble().bb, "b1"));
    await flush();
    preflight.transports(context(sdkDouble().bb, "b2"));
    await flush();
    double.collects[0]!.answer.resolve();
    await flush();
    expect(events()).toEqual([]);
    expect(preflight.diagnostics().pending).toBe(true);
    double.collects[1]!.answer.resolve();
    await flush();
    expect(events().map((e) => e.correlation)).toEqual(["b2"]);
    expect(preflight.diagnostics().pending).toBe(false);
  });
});

describe("(11) список host", () => {
  const nodeOnly = (reason: string) => [
    { result: "hosts_unavailable", correlation: "b1", payload: expect.objectContaining({ host_id: null, host_probe: "disabled", reasons: [reason] }) },
  ];
  const expectNode = (preflight: ReturnType<typeof createEnvironmentPreflight>, reason: string) => {
    expect(rows()).toEqual([]);
    expect(events()).toEqual(nodeOnly(reason));
    expect(preflight.diagnostics()).toEqual({
      pending: false, hosts: [], node: { current: true, result: "hosts_unavailable", reasons: [reason], at: 1000 },
    });
  };

  it.each([
    ["отклонён", () => Promise.reject(new Error(MARKER)), "hosts_list_failed"],
    ["не список", async () => ({ hosts: MARKER }), "hosts_list_failed"],
    ["пуст", async () => [], "hosts_list_empty"],
  ])("%s → одно событие уровня узла", async (_name, hosts, reason) => {
    const { preflight, sdk } = start(sdkDouble({ hosts }));
    await flush();
    expectNode(preflight, reason);
    expect(sdk.log).toEqual([LINE(reason)]);
    expect(JSON.stringify([st.port.all("SELECT * FROM event"), sdk.log])).not.toContain(MARKER);
  });

  it("молчит дольше 10 000 мс → hosts_list_timeout; поздний ответ ничего не добавляет", async () => {
    const list = deferred<unknown>();
    const double = probes();
    const { preflight } = start(sdkDouble({ hosts: () => list.promise }), { createProbe: double.createProbe });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(events()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expectNode(preflight, "hosts_list_timeout");
    list.resolve([{ id: "h1" }]);
    await flush();
    expect(double.collects).toEqual([]);
    expect(events()).toHaveLength(1);
  });
});
