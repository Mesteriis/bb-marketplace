// Адаптер `HostProbePort` (P3C-08, ADR-0011 §2.1 preflight п.1–п.5). Порт синхронный, проба — нет: `collect(hostId)`
// выполняет пробы и запоминает ответы, методы порта отдают запомненное. Нет ответа (сбор не вызывался, не закончен или
// факт не получен) — метод бросает, а preflight записывает низший режим (уточнение (а) карточки).
// Режим выводит ядро; с этим адаптером Г недостижим: вызов п.4а выполнить нечем (см. `probeCredentials`).
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { join } from "node:path";
import type {
  FileProbeResult, HostProbePort, Platform, PortTopology,
} from "../../core/application/assurance/environment/probe-port.ts";
import {
  HostProbeOutputSchema, ProbePathsSchema, environmentProbeContract, platformOf, type HostProbeOutput, type ProbePaths, type WriteCheck,
} from "./environment-probe-host.ts";

/** Пределы ожидания, мс: чтение SDK, вызов host, пробный тред. Молчащий вызов не держит сбор. */
export const PROBE_TIMEOUTS_MS = { read: 10_000, hostCall: 30_000, thread: 120_000 } as const;
export const NO_ANSWER = "ответа нет";
export type ProbeCall = "plugins.list" | "system.config" | "hosts.list" | "host.probeEnvironment" | "threadProbe";

/** Непроверенное по решению D418 — дословно из карточки P3C-08. */
export const D418_REASONS = [
  "проба учётных данных недоступна в этой версии BB",
  "каталог кода BB неизвестен",
  "пользователь ОС процесса не определён",
] as const;

/**
 * Проверка без записи: у каждого значения прав свой названный исход в отчёте сбора, а в порт идёт только `error`
 * («не подтверждено») или `ENOENT`. `ok`, `EACCES`, `EPERM` ядро засчитало бы как проведённую пробу записи; новых
 * значений в `FS_OUTCOMES` (probe-port.ts:5) нет — файл вне карточки.
 */
const WRITE_CHECK = {
  allowed: { outcome: "по правам доступа запись возможна, пробой не подтверждено", port: "error" },
  denied: { outcome: "по правам доступа запись невозможна, пробой не подтверждено", port: "error" },
  unknown: { outcome: "по правам доступа запись не определена, пробой не подтверждено", port: "error" },
  missing: { outcome: "недоступно на этом host", port: "ENOENT" },
} as const satisfies Record<WriteCheck["permission"], { readonly outcome: string; readonly port: "error" | "ENOENT" }>;

/**
 * Что проба не проверяет ни при каком ответе SDK: в записи preflight этих причин нет, их несёт результат сбора.
 * `write_probe_not_performed` — запись не пробовалась: запрещено контрактом SDK (не писать под каталогом данных BB).
 */
export const UNVERIFIED = ["write_probe_not_performed", "bb_code_dir_unverified", "os_user_unverified", "nested_paths_unverified"] as const;

export interface ProbeReport {
  readonly hostId: string;
  readonly unverified: readonly (typeof UNVERIFIED)[number][];
  readonly reasons: typeof D418_REASONS;
  /** Права на каталоги записи с названным исходом; пусто — процесс-пробы не было. */
  readonly permissions: readonly (WriteCheck & { readonly outcome: string })[];
  /** Вызовы, не ответившие за предел ожидания. */
  readonly unanswered: readonly Unanswered[];
}

export interface Unanswered {
  readonly call: ProbeCall;
  readonly reason: typeof NO_ANSWER;
}

export interface EnvironmentProbeDeps {
  readonly bb: Pick<BbPluginApi, "pluginId" | "server" | "hosts" | "sdk">;
  /**
   * Запасной пробный тред (п.5, `test -w`): можно ли агенту писать хотя бы в один из путей. Реализацию даёт композиция:
   * запуск треда из адаптера запрещён ADR-0007 §3 п.4. Нет — пробы на этом пути нет. Реализация тоже ничего не пишет
   * под каталогом данных BB (`test -w` записи не делает).
   */
  readonly threadProbe?: (hostId: string, paths: ProbePaths) => Promise<boolean>;
  /** Платформа сервера controller; по умолчанию — платформа этого процесса. */
  readonly controllerPlatform?: string;
  /**
   * Host-проба отключена (P3C-10, срез без host-части): host-клиент не создаётся, список плагинов не читается, файловая
   * проба — `unavailable`. «Клиента нет» и «вызов молчит» этим не подменяются.
   */
  readonly hostProbe?: "disabled";
  /** Подставляемое чтение списка host (P3C-10: один снимок на запуск); без него `hosts.list` читается в каждом сборе. */
  readonly readHosts?: () => readonly { readonly id: string }[] | Promise<readonly { readonly id: string }[]>;
  /** Пределы ожидания; по умолчанию `PROBE_TIMEOUTS_MS`. */
  readonly timeoutsMs?: Partial<Record<keyof typeof PROBE_TIMEOUTS_MS, number>>;
}

export interface EnvironmentProbe extends HostProbePort {
  collect(hostId: string): Promise<ProbeReport>;
}

interface FileFacts {
  readonly files: FileProbeResult;
  readonly agent: Platform;
  readonly permissions: readonly WriteCheck[];
}

interface Facts {
  readonly topology: PortTopology | undefined;
  readonly probed: FileFacts | undefined;
}

/** Сбой чтения — «факта нет», а не значение. */
async function attempt<T>(read: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

type Ask = <T>(call: ProbeCall, ms: number, run: () => T | Promise<T>) => Promise<T | undefined>;

/** Ожидание с пределом: сбой и молчание — «факта нет», молчание ещё и названо в `unanswered`. */
const asker = (unanswered: Unanswered[]): Ask => async <T>(call: ProbeCall, ms: number, run: () => T | Promise<T>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      unanswered.push({ call, reason: NO_ANSWER });
      resolve(undefined);
    }, ms);
  });
  try {
    return await Promise.race([attempt(run), late]);
  } finally {
    clearTimeout(timer);
  }
};

/** Пути берутся с сервера Империума (п.1), раскладка `<dataDir>/plugins/<id>/secrets` — из типов SDK. */
function pathsOf(bb: EnvironmentProbeDeps["bb"], plugins: readonly { readonly id: string; readonly rootDir: string }[]): ProbePaths {
  // Каталог кода BB не проверяется: нет в SDK — см. T1291. `bb.server.experimental_dataDir`
  // (bb-plugin-sdk.d.ts:25990, SDK 0.6.255) даёт только каталог данных BB — он и есть `bb_dir`.
  const bbDir = bb.server.experimental_dataDir;
  const dataDir = join(bbDir, "plugins", bb.pluginId);
  return ProbePathsSchema.parse({
    data_dir: dataDir,
    code_dir: plugins.find((p) => p.id === bb.pluginId)?.rootDir,
    bb_dir: bbDir,
    secrets: join(dataDir, "secrets"),
  });
}

async function serverPaths(bb: EnvironmentProbeDeps["bb"], ask: Ask, ms: number): Promise<ProbePaths | undefined> {
  const listed = await ask("plugins.list", ms, () => bb.sdk.plugins.list());
  return listed === undefined ? undefined : attempt(() => pathsOf(bb, listed.plugins));
}

async function topologyOf(deps: EnvironmentProbeDeps, hostId: string, ask: Ask, ms: number): Promise<PortTopology | undefined> {
  const { bb, readHosts = () => bb.sdk.hosts.list() } = deps;
  const [config, hosts] = await Promise.all([
    ask("system.config", ms, () => bb.sdk.system.config()),
    ask("hosts.list", ms, readHosts),
  ]);
  if (config === undefined || hosts === undefined) return undefined;
  return attempt(() => {
    const imperiumHosts = hosts.map((h) => h.id);
    const serverId = config.serverId || null;
    // Host из списка этого сервера исполняет агентов этого сервера; сервер прочих host отсюда не виден.
    return { imperiumServerId: serverId, agentServerId: imperiumHosts.includes(hostId) ? serverId : null, imperiumHosts, agentHostId: hostId };
  });
}

async function threadFacts(deps: EnvironmentProbeDeps, hostId: string, paths: ProbePaths, ask: Ask, ms: number): Promise<FileFacts> {
  const probe = deps.threadProbe;
  const writable = probe === undefined ? undefined : await ask("threadProbe", ms, () => probe(hostId, paths));
  const files: FileProbeResult = typeof writable === "boolean" ? { method: "thread", writable } : { method: "unavailable" };
  return { files, agent: "unknown", permissions: [] };
}

function hostClient(bb: EnvironmentProbeDeps["bb"]) {
  try {
    return bb.hosts.experimental_client({ contract: environmentProbeContract });
  } catch {
    return undefined;
  }
}

/**
 * Факты для ядра. Для каталогов записи — только по таблице `WRITE_CHECK`; чтение `secrets/` — настоящая проба, её исход
 * идёт как есть.
 */
function processFacts(answer: Extract<HostProbeOutput, { method: "process" }>, paths: ProbePaths): FileFacts {
  const writes = answer.writes.map(({ target, permission }) => ({ target, outcome: WRITE_CHECK[permission].port, path: paths[target] }));
  const entries = [...writes, { target: "secrets" as const, outcome: answer.secrets, path: paths.secrets }];
  return { files: { method: "process", entries }, agent: answer.platform, permissions: answer.writes };
}

export function createEnvironmentProbe(deps: EnvironmentProbeDeps): EnvironmentProbe {
  const { bb } = deps;
  const disabled = deps.hostProbe === "disabled";
  const client = disabled ? undefined : hostClient(bb);
  const collected = new Map<string, Facts>();
  const latest = new Map<string, symbol>();

  const limits = { ...PROBE_TIMEOUTS_MS, ...deps.timeoutsMs };

  const fileFacts = async (hostId: string, ask: Ask): Promise<FileFacts | undefined> => {
    if (disabled) return { files: { method: "unavailable" }, agent: "unknown", permissions: [] };
    const paths = await serverPaths(bb, ask, limits.read);
    if (paths === undefined) return undefined;
    const answer = await ask("host.probeEnvironment", limits.hostCall, async () =>
      HostProbeOutputSchema.parse(await client?.call("probeEnvironment", { paths }, { hostId, timeoutMs: limits.hostCall })));
    return answer?.method === "process" ? processFacts(answer, paths) : threadFacts(deps, hostId, paths, ask, limits.thread);
  };

  const factsOf = (hostId: string): Facts => {
    const facts = collected.get(hostId);
    if (facts === undefined) throw new Error("environment probe: nothing collected for this host");
    return facts;
  };
  const known = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Error("environment probe: fact was not collected");
    return value;
  };

  return {
    async collect(hostId) {
      const turn = Symbol(hostId);
      latest.set(hostId, turn);
      collected.delete(hostId);
      const unanswered: Unanswered[] = [];
      const ask = asker(unanswered);
      const [topology, probed] = await Promise.all([topologyOf(deps, hostId, ask, limits.read), fileFacts(hostId, ask)]);
      // Ответ сбора, начатого раньше последнего, не запоминается.
      if (latest.get(hostId) === turn) collected.set(hostId, { topology, probed });
      const permissions = (probed?.permissions ?? []).map((p) => ({ ...p, outcome: WRITE_CHECK[p.permission].outcome }));
      return { hostId, unverified: UNVERIFIED, reasons: D418_REASONS, permissions, unanswered };
    },
    topology: (hostId) => known(factsOf(hostId).topology),
    probeFiles: (hostId) => known(factsOf(hostId).probed).files,
    probeCredentials(hostId) {
      factsOf(hostId);
      // Вызов «список плагинов» и чтение учётных данных от имени пользователя агента выполнить нечем: нет в SDK —
      // см. T1291. У host-кода нет клиента API (bb-plugin-sdk-host.d.ts:112, SDK 0.6.255), `bb.sdk.plugins`
      // (bb-plugin-sdk.d.ts:21955) действует от имени самого плагина, путей токенов сервера controller в типах нет.
      return { state: "unavailable" };
    },
    probeEnforced(hostId) {
      factsOf(hostId);
      return false;
    },
    platform(hostId) {
      const { probed } = factsOf(hostId);
      return { controller: platformOf(deps.controllerPlatform ?? process.platform), agent: probed?.agent ?? "unknown" };
    },
  };
}
