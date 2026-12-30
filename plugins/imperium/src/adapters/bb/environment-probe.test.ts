import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPreflight } from "../../core/application/assurance/environment/preflight.ts";
import type { HostProbePort } from "../../core/application/assurance/environment/probe-port.ts";
import { createEnvironmentProbe } from "./environment-probe.ts";
import { WRITE_PERMISSIONS } from "./environment-probe-host.ts";

const HOST = "host-agents";
const DATA = "/srv/bb/plugins/imperium";
const PORT_METHODS = ["topology", "probeFiles", "probeCredentials", "probeEnforced", "platform"] as const;
const REASONS = ["проба учётных данных недоступна в этой версии BB", "каталог кода BB неизвестен", "пользователь ОС процесса не определён"];
const OUTCOME = {
  allowed: "по правам доступа запись возможна, пробой не подтверждено",
  denied: "по правам доступа запись невозможна, пробой не подтверждено",
  unknown: "по правам доступа запись не определена, пробой не подтверждено",
  missing: "недоступно на этом host",
} as const;
const UNVERIFIED = ["write_probe_not_performed", "bb_code_dir_unverified", "os_user_unverified", "nested_paths_unverified"];

type Permission = "allowed" | "denied" | "missing" | "unknown";
type Outcome = "ok" | "EACCES" | "EPERM" | "ENOENT" | "error";
const WRITE_TARGETS = ["data_dir", "code_dir", "bb_dir"];
const hostAnswer = (permission: Permission = "denied", secrets: Outcome = "EACCES", platform = "linux") => ({
  method: "process",
  platform,
  writes: WRITE_TARGETS.map((target) => ({ target, permission, mode: "755", uid: 0, gid: 0 })),
  secrets,
});

interface Answers {
  readonly serverId?: string;
  readonly hosts?: () => readonly { id: string }[];
  readonly plugins?: () => readonly { id: string; rootDir: string }[];
  readonly dataDir?: string;
  readonly call?: (method: string, input: unknown, options: unknown) => unknown;
  readonly client?: boolean;
  readonly threadProbe?: (hostId: string, paths: unknown) => Promise<boolean>;
  readonly controllerPlatform?: string;
  readonly timeoutsMs?: { readonly read?: number; readonly hostCall?: number; readonly thread?: number };
  readonly config?: () => unknown;
}

const made: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const boom = (): never => {
  throw new Error("host failure");
};

const DEFAULTS = {
  dataDir: "/srv/bb",
  serverId: "server-1",
  controllerPlatform: "linux",
  call: () => hostAnswer(),
  hosts: () => [{ id: HOST }, { id: "host-other" }],
  plugins: () => [{ id: "other", rootDir: "/srv/other" }, { id: "imperium", rootDir: "/srv/code/imperium" }],
} satisfies Answers;

/** Двойник SDK: объект в тесте по образцу `artifact-dir.test.ts` (уточнение (в) карточки). */
const probe = (answers: Answers = {}) => {
  const a = { ...DEFAULTS, ...answers };
  const config = answers.config ?? (() => ({ serverId: a.serverId }));
  const calls: unknown[][] = [];
  const bb = {
    pluginId: "imperium",
    server: { experimental_dataDir: a.dataDir },
    hosts:
      a.client === false
        ? {}
        : {
            experimental_client: () => ({
              call: async (method: string, input: unknown, options: unknown) => {
                calls.push([method, input, options]);
                return (a.call as NonNullable<Answers["call"]>)(method, input, options);
              },
            }),
          },
    sdk: {
      system: { config: async () => config() },
      hosts: { list: async () => a.hosts() },
      plugins: {
        list: async () => ({
          plugins: await a.plugins(),
        }),
      },
    },
  };
  const port = createEnvironmentProbe({
    bb: bb as never,
    controllerPlatform: a.controllerPlatform,
    threadProbe: answers.threadProbe,
    timeoutsMs: answers.timeoutsMs,
  });
  return { port, calls };
};

const preflight = async (a: Answers = {}, hostId = HOST) => {
  const made = probe(a);
  const report = await made.port.collect(hostId);
  return { ...made, report, record: runPreflight(made.port, hostId) };
};

describe("адаптер пробы среды (P3C-08, ADR-0011 §2.1)", () => {
  it("(1) проба получает четыре пути сервера: данные и код плагина, каталог BB, secrets/", async () => {
    const { calls, port } = await preflight();
    expect(calls).toEqual([
      [
        "probeEnvironment",
        { paths: { data_dir: DATA, code_dir: "/srv/code/imperium", bb_dir: "/srv/bb", secrets: `${DATA}/secrets` } },
        { hostId: HOST, timeoutMs: 30_000 },
      ],
    ]);
    expect(port.probeFiles(HOST)).toEqual({
      method: "process",
      entries: [
        { target: "data_dir", outcome: "error", path: DATA },
        { target: "code_dir", outcome: "error", path: "/srv/code/imperium" },
        { target: "bb_dir", outcome: "error", path: "/srv/bb" },
        { target: "secrets", outcome: "EACCES", path: `${DATA}/secrets` },
      ],
    });
  });

  it("(1) путь сервера не получен (каталог кода, каталог данных, сбой списка) — пробы нет, probeFiles бросает: probe_failed:files", async () => {
    const broken: readonly Answers[] = [
      { plugins: () => [{ id: "other", rootDir: "/srv/other" }] },
      { plugins: () => [{ id: "imperium", rootDir: "" }] },
      { plugins: boom },
      { dataDir: "" },
      { dataDir: "relative" },
    ];
    for (const answers of broken) {
      const { calls, port, record } = await preflight({ ...answers, threadProbe: async () => false });
      expect(calls).toEqual([]);
      expect(() => port.probeFiles(HOST)).toThrow();
      expect(record.reasons).toContain("probe_failed:files");
      expect(record.env_mode).toBe("P");
      expect(port.topology(HOST).imperiumServerId).toBe("server-1");
    }
  });

  it("(2) по правам нельзя, «недоступно на этом host» и по правам можно — три разных результата; secrets/ читается настоящей пробой", async () => {
    const seen = async (permission: Permission, secrets: Outcome) => {
      const { report, record } = await preflight({ call: () => hostAnswer(permission, secrets) });
      return {
        permissions: [...new Set(report.permissions.map((p) => p.permission))],
        reasons: record.reasons.filter((r) => r === "write_succeeded" || r === "host_unavailable" || r === "files_unconfirmed"),
        unavailable: record.unavailable_on_host,
      };
    };
    expect(await seen("denied", "EACCES")).toEqual({ permissions: ["denied"], reasons: ["files_unconfirmed"], unavailable: false });
    expect(await seen("denied", "EPERM")).toEqual({ permissions: ["denied"], reasons: ["files_unconfirmed"], unavailable: false });
    expect(await seen("missing", "ENOENT")).toEqual({ permissions: ["missing"], reasons: ["host_unavailable"], unavailable: true });
    expect(await seen("allowed", "EACCES")).toEqual({ permissions: ["allowed"], reasons: ["files_unconfirmed"], unavailable: false });
    expect(await seen("unknown", "EACCES")).toEqual({ permissions: ["unknown"], reasons: ["files_unconfirmed"], unavailable: false });
  });

  it("T1291-r1: проверка по правам в ядро как исход записи не идёт — ни отказ, ни успех", async () => {
    for (const permission of ["allowed", "denied", "unknown"] as const) {
      const { port, record } = await preflight({ call: () => hostAnswer(permission, "EACCES") });
      const files = port.probeFiles(HOST);
      expect(files.method === "process" && files.entries.map((e) => e.outcome)).toEqual(["error", "error", "error", "EACCES"]);
      expect(record.reasons).not.toContain("write_succeeded");
    }
  });

  it("(3) чтение secrets/ процессом без песочницы провайдера удалось — П, и это записано: evidence_level probe", async () => {
    const { record } = await preflight({ call: () => hostAnswer("denied", "ok") });
    expect([record.env_mode, record.evidence_level, record.method]).toEqual(["P", "probe", "process"]);
    expect(record.reasons).toContain("write_succeeded");
  });

  it("(4) нет процесса-пробы (unavailable, сбой вызова, нет experimental_client) — пробный тред, режим не выше П", async () => {
    const noProcess: readonly Answers[] = [{ call: () => ({ method: "unavailable" }) }, { call: boom }, { client: false }, { call: () => ({ method: "process" }) }];
    for (const answers of noProcess) {
      for (const writable of [true, false]) {
        const asked: unknown[][] = [];
        const { port, record } = await preflight({
          ...answers,
          threadProbe: async (hostId, paths) => {
            asked.push([hostId, paths]);
            return writable;
          },
        });
        expect(asked).toEqual([[HOST, { data_dir: DATA, code_dir: "/srv/code/imperium", bb_dir: "/srv/bb", secrets: `${DATA}/secrets` }]]);
        expect(port.probeFiles(HOST)).toEqual({ method: "thread", writable });
        expect([record.env_mode, record.evidence_level, port.platform(HOST).agent]).toEqual(["P", "model_report", "unknown"]);
      }
    }
  });

  it("(4) без пробного треда или при его сбое — пробы нет: unavailable, П", async () => {
    const failing: readonly Answers[] = [
      { client: false },
      { client: false, threadProbe: async () => boom() },
      { client: false, threadProbe: (async () => undefined) as never },
      ...["yes", "false", 1, 0, null, {}].map((answer) => ({ client: false, threadProbe: (async () => answer) as never })),
    ];
    for (const answers of failing) {
      const { port, record } = await preflight(answers);
      expect(port.probeFiles(HOST)).toEqual({ method: "unavailable" });
      expect([record.env_mode, record.evidence_level]).toEqual(["P", "none"]);
    }
  });

  it("(5) вызова от имени пользователя агента в SDK нет: учётные данные всегда unavailable → g2_unverified", async () => {
    const { port, record } = await preflight();
    expect(port.probeCredentials(HOST)).toEqual({ state: "unavailable" });
    expect(record.reasons).toContain("g2_unverified");
    expect(record.env_mode).toBe("P");
  });

  it("запрет обхода не подтверждается: probeEnforced — false, isolation gateway_only", async () => {
    const { port, record } = await preflight();
    expect(port.probeEnforced(HOST)).toBe(false);
    expect(record.isolation).toBe("gateway_only");
  });

  it("непроверенное названо в результате сбора: каталог кода BB, пользователь ОС процесса, вложенные пути", async () => {
    for (const answers of [{}, { client: false }] as const) {
      const { report } = await preflight(answers);
      expect(report.unverified).toEqual(UNVERIFIED);
      expect(report.reasons).toEqual(REASONS);
    }
    expect((await preflight()).report).toEqual({
      hostId: HOST,
      unverified: UNVERIFIED,
      reasons: REASONS,
      permissions: WRITE_TARGETS.map((target) => ({ target, permission: "denied", mode: "755", uid: 0, gid: 0, outcome: OUTCOME.denied })),
      unanswered: [],
    });
    expect((await preflight({ client: false })).report.permissions).toEqual([]);
  });

  it("топология: host из списка сервера — тот же сервер; не из списка — сервер агентов неизвестен", async () => {
    const listed = await preflight();
    expect(listed.port.topology(HOST)).toEqual({ imperiumServerId: "server-1", agentServerId: "server-1", imperiumHosts: [HOST, "host-other"], agentHostId: HOST });
    expect(listed.record.reasons).toContain("same_server");
    const unlisted = await preflight({ hosts: () => [{ id: "host-other" }] });
    expect(unlisted.port.topology(HOST)).toEqual({ imperiumServerId: "server-1", agentServerId: null, imperiumHosts: ["host-other"], agentHostId: HOST });
    const nameless = await preflight({ serverId: "" });
    expect(nameless.port.topology(HOST)).toEqual({ imperiumServerId: null, agentServerId: null, imperiumHosts: [HOST, "host-other"], agentHostId: HOST });
  });

  it("сбой списка hosts — topology бросает (probe_failed:topology), файловая проба остаётся", async () => {
    const { port, record } = await preflight({ hosts: boom });
    expect(() => port.topology(HOST)).toThrow();
    expect(record.reasons).toContain("probe_failed:topology");
    expect(port.probeFiles(HOST).method).toBe("process");
  });

  it("платформы: сервера — его собственная, host — из пробы", async () => {
    const { port } = await preflight({ controllerPlatform: "win32", call: () => hostAnswer("denied", "EACCES", "darwin") });
    expect(port.platform(HOST)).toEqual({ controller: "other", agent: "darwin" });
  });

  it("(а) до collect и для другого host каждый метод порта бросает; preflight записывает низший режим", async () => {
    const { port } = probe();
    for (const method of PORT_METHODS) expect(() => port[method](HOST)).toThrow();
    const record = runPreflight(port, HOST);
    expect([record.env_mode, record.isolation]).toEqual(["P", "gateway_only"]);
    expect(record.facts.failed).toEqual(["creds", "enforced", "files", "platform", "topology"]);
    await port.collect(HOST);
    for (const method of PORT_METHODS) expect(() => port[method]("host-other")).toThrow();
  });

  it("(а) пока сбор идёт, метод порта бросает; старый сбор не затирает начатый позже", async () => {
    const gates: ((secrets: Outcome) => void)[] = [];
    const { port } = probe({ call: () => new Promise((resolve) => gates.push((outcome) => resolve(hostAnswer("denied", outcome)))) });
    const settle = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    const first = port.collect(HOST);
    await settle();
    for (const method of PORT_METHODS) expect(() => port[method](HOST)).toThrow();
    const second = port.collect(HOST);
    await settle();
    gates[0]!("ok");
    await first;
    expect(() => port.probeFiles(HOST)).toThrow();
    gates[1]!("EPERM");
    await second;
    const files = port.probeFiles(HOST);
    expect(files.method === "process" && files.entries[3]!.outcome).toBe("EPERM");
    const third = port.collect(HOST);
    await settle();
    expect(() => port.probeFiles(HOST)).toThrow();
    gates[2]!("ok");
    await third;
  });

  it("T1291: ни одна комбинация ответов SDK не даёт режим Г", async () => {
    const listed = () => [{ id: HOST }];
    const unlisted = () => [{ id: "host-other" }];
    const grid = {
      serverId: ["server-1", ""],
      hosts: [listed, unlisted, () => [], boom],
      plugins: [undefined, () => [], boom],
      call: [
        () => hostAnswer("denied", "EACCES"),
        () => hostAnswer("denied", "EPERM"),
        () => hostAnswer("missing", "ENOENT"),
        () => hostAnswer("allowed", "ok"),
        () => hostAnswer("denied", "EACCES", "darwin"),
        () => ({ method: "unavailable" }),
        boom,
      ],
      threadProbe: [undefined, async () => false, async () => true],
    };
    const combos = Object.entries(grid).reduce<Record<string, unknown>[]>(
      (acc, [key, values]) => acc.flatMap((c) => (values as unknown[]).map((v) => (v === undefined ? c : { ...c, [key]: v }))),
      [{}],
    );
    expect(combos.length).toBe(504);
    const modes = new Set<string>();
    for (const answers of combos) modes.add((await preflight(answers as Answers)).record.env_mode);
    expect([...modes]).toEqual(["P"]);

    // Контроль сетки: даже с подтверждёнными учётными данными и топологией лучший ответ адаптера даёт П — запись не
    // пробовалась; Г появляется, только если подменить и файловые факты настоящими отказами.
    const { port } = await preflight({ hosts: unlisted });
    const confirmed: HostProbePort = {
      ...port,
      probeCredentials: () => ({ state: "done", credentials: "denied", controllerApi: "denied" }),
      topology: () => ({ imperiumServerId: "server-1", agentServerId: "server-2", imperiumHosts: [], agentHostId: HOST }),
    };
    expect(runPreflight(confirmed, HOST).env_mode).toBe("P");
    const refused: HostProbePort = {
      ...confirmed,
      probeFiles: () => ({ method: "process", entries: ["data_dir", "code_dir", "bb_dir", "secrets"].map((target) => ({ target, outcome: "EACCES" }) as never) }),
    };
    expect(runPreflight(refused, HOST).env_mode).toBe("G");
  });

  it("T1291-r2: таблица 3×3 — у каждого значения прав на каждом каталоге свой названный исход, в порт — error", async () => {
    for (const target of WRITE_TARGETS) {
      for (const permission of ["allowed", "denied", "unknown"] as const) {
        const writes = WRITE_TARGETS.map((t) => ({ target: t, permission: t === target ? permission : "missing" }));
        const { port, report } = await preflight({ call: () => ({ method: "process", platform: "linux", writes, secrets: "EACCES" }) });
        expect(report.permissions.find((p) => p.target === target)).toEqual({ target, permission, outcome: OUTCOME[permission] });
        expect(report.permissions.filter((p) => p.target !== target).map((p) => p.outcome)).toEqual([OUTCOME.missing, OUTCOME.missing]);
        const files = port.probeFiles(HOST);
        expect(files.method === "process" && files.entries.find((e) => e.target === target)!.outcome).toBe("error");
      }
    }
  });

  it("T1291-r2, сторож: ни одно значение проверки без записи не отображается в ok, EACCES или EPERM", async () => {
    expect(WRITE_PERMISSIONS).toEqual(["allowed", "denied", "missing", "unknown"]);
    for (const permission of WRITE_PERMISSIONS) {
      const { port } = await preflight({ call: () => hostAnswer(permission) });
      const files = port.probeFiles(HOST);
      const writes = files.method === "process" ? files.entries.filter((e) => e.target !== "secrets") : [];
      expect(writes.length).toBe(3);
      for (const entry of writes) expect(["ok", "EACCES", "EPERM"]).not.toContain(entry.outcome);
    }
  });

  const hang = () => new Promise<never>(() => {});
  const HANGS = [
    { call: "plugins.list", ms: 10_000, answers: { plugins: hang as never }, broken: ["probeFiles"] },
    { call: "system.config", ms: 10_000, answers: { config: hang }, broken: ["topology"] },
    { call: "hosts.list", ms: 10_000, answers: { hosts: hang as never }, broken: ["topology"] },
    { call: "host.probeEnvironment", ms: 30_000, answers: { call: hang }, broken: [] },
    { call: "threadProbe", ms: 120_000, answers: { client: false, threadProbe: hang }, broken: [] },
  ] as const;

  it.each(HANGS)("T1291-r2: $call молчит — через $ms мс сбор завершается, причина «ответа нет»", async ({ call, ms, answers, broken }) => {
    vi.useFakeTimers();
    const { port } = probe(answers as Answers);
    let report: Awaited<ReturnType<typeof port.collect>> | undefined;
    const done = port.collect(HOST).then((r) => (report = r));
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(report).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(report!.unanswered).toEqual([{ call, reason: "ответа нет" }]);
    for (const method of ["topology", "probeFiles"] as const) {
      if ((broken as readonly string[]).includes(method)) expect(() => port[method](HOST)).toThrow();
      else expect(() => port[method](HOST)).not.toThrow();
    }
    expect(runPreflight(port, HOST).env_mode).toBe("P");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("T1291-r2: пределы ожидания задаются параметром; ответивший вызов не оставляет таймеров и не назван молчащим", async () => {
    vi.useFakeTimers();
    const { port } = probe({ call: hang, client: true, timeoutsMs: { hostCall: 5, thread: 7 }, threadProbe: hang });
    let report: Awaited<ReturnType<typeof port.collect>> | undefined;
    const done = port.collect(HOST).then((r) => (report = r));
    await vi.advanceTimersByTimeAsync(12);
    await done;
    expect(report!.unanswered.map((u) => u.call)).toEqual(["host.probeEnvironment", "threadProbe"]);
    expect(port.probeFiles(HOST)).toEqual({ method: "unavailable" });
    const answered = await probe().port.collect(HOST);
    expect(answered.unanswered).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("T1291-r2: серверная часть ничего не пишет под каталогом данных BB", async () => {
    const root = mkdtempSync(join(tmpdir(), "imperium-env-probe-server-"));
    made.push(root);
    mkdirSync(join(root, "plugins", "imperium", "secrets"), { recursive: true });
    writeFileSync(join(root, "bb.db"), "x");
    const tree = () =>
      [".", ...readdirSync(root, { recursive: true }).map(String).sort()].map((name) => `${name} ${statSync(join(root, name)).mtimeMs}`);
    const before = tree();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await preflight({ dataDir: root });
    await preflight({ dataDir: root, client: false, threadProbe: async () => false });
    expect(tree()).toEqual(before);
  });
});

describe("(P3C-10) host-проба отключена параметром hostProbe", () => {
  /** Двойник, у которого host-клиент и список плагинов доступны и считаются. */
  const counted = () => {
    const used = { client: 0, hostCalls: 0, plugins: 0, thread: 0 };
    const bb = {
      pluginId: "imperium",
      server: { experimental_dataDir: "/srv/bb" },
      hosts: {
        experimental_client: () => {
          used.client += 1;
          return { call: async () => ((used.hostCalls += 1), hostAnswer()) };
        },
      },
      sdk: {
        system: { config: async () => ({ serverId: "server-1" }) },
        hosts: { list: async () => [{ id: HOST }] },
        plugins: { list: async () => ((used.plugins += 1), { plugins: DEFAULTS.plugins() }) },
      },
    };
    return { used, bb: bb as never };
  };

  it("(6) ни клиента, ни вызова host, ни списка плагинов; факты файлов — unavailable", async () => {
    const { used, bb } = counted();
    const port = createEnvironmentProbe({ bb, hostProbe: "disabled", controllerPlatform: "darwin" });
    const report = await port.collect(HOST);
    expect(used).toEqual({ client: 0, hostCalls: 0, plugins: 0, thread: 0 });
    expect(report).toEqual({ hostId: HOST, unverified: UNVERIFIED, reasons: REASONS, permissions: [], unanswered: [] });
    const record = runPreflight(port, HOST);
    expect([record.method, record.evidence_level]).toEqual(["unavailable", "none"]);
    expect(record.reasons).toEqual(["probe_unavailable", "g2_unverified", "same_server", "platform_not_linux"]);
    expect(port.platform(HOST)).toEqual({ controller: "darwin", agent: "unknown" });
  });

  it("без параметра тот же двойник: клиент создан, список плагинов прочитан, host вызван", async () => {
    const { used, bb } = counted();
    await createEnvironmentProbe({ bb }).collect(HOST);
    expect(used).toEqual({ client: 1, hostCalls: 1, plugins: 1, thread: 0 });
  });
});

describe("(P3C-10) подставляемое чтение списка host: readHosts", () => {
  const counted = () => {
    const used = { hosts: 0 };
    const bb = {
      pluginId: "imperium",
      server: { experimental_dataDir: "/srv/bb" },
      hosts: {},
      sdk: {
        system: { config: async () => ({ serverId: "server-1" }) },
        hosts: { list: async () => ((used.hosts += 1), [{ id: HOST }]) },
        plugins: { list: async () => ({ plugins: [] }) },
      },
    };
    return { used, bb: bb as never };
  };

  it("с readHosts список у SDK не запрашивается: топология из снимка", async () => {
    const { used, bb } = counted();
    const port = createEnvironmentProbe({ bb, hostProbe: "disabled", readHosts: () => [{ id: HOST }, { id: "h-snapshot" }] });
    await port.collect(HOST);
    expect(used.hosts).toBe(0);
    expect(port.topology(HOST)).toEqual({
      imperiumServerId: "server-1", agentServerId: "server-1", imperiumHosts: [HOST, "h-snapshot"], agentHostId: HOST,
    });
  });

  it("без readHosts адаптер читает список сам в каждом сборе", async () => {
    const { used, bb } = counted();
    const port = createEnvironmentProbe({ bb, hostProbe: "disabled" });
    await port.collect(HOST);
    await port.collect(HOST);
    expect(used.hosts).toBe(2);
  });
});
