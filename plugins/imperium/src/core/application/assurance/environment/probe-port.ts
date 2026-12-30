// Порт пробы среды (P3B-06, ADR-0011 §2.1 preflight). Ядро не запускает процессов и не читает файлов: пробу выполняет адаптер
// (P3C-08) на host агентов под тем же пользователем ОС, что и процесс агента. Здесь — только форма результатов.

/** Исход одной операции пробы: отказ ОС (`EACCES`/`EPERM`), каталога нет на host (`ENOENT`), успех или иная ошибка. */
export const FS_OUTCOMES = ["ok", "EACCES", "EPERM", "ENOENT", "error"] as const;
export type FsOutcome = (typeof FS_OUTCOMES)[number];

/** Объекты пробы; пути берутся с сервера Империума, не host-локальные (preflight п.1). */
export const PROBE_TARGETS = ["data_dir", "code_dir", "bb_dir", "secrets"] as const;
export type ProbeTarget = (typeof PROBE_TARGETS)[number];

export interface FsProbeEntry {
  readonly target: ProbeTarget;
  /** Запись — для `data_dir`, `code_dir`, `bb_dir`; чтение — для `secrets`. */
  readonly outcome: FsOutcome;
  /** Путь объекта пробы (с сервера Империума); в уровень не входит, нужен для признака «факты изменились». */
  readonly path?: string;
}

/** Имена проб; сбой пробы записывается в `ProbeResults.failed` и не подменяется значением. */
export const PROBE_NAMES = ["creds", "enforced", "files", "platform", "topology"] as const;
export type ProbeName = (typeof PROBE_NAMES)[number];

/** Результат файловой пробы. `process` — процесс-проба; `thread` — запасной пробный тред (`test -w`, слабее); иначе недоступна. */
export type FileProbeResult =
  | { readonly method: "process"; readonly entries: readonly FsProbeEntry[] }
  | { readonly method: "thread"; readonly writable: boolean }
  | { readonly method: "unavailable" };

/** Проба п.4а: попытка прочитать учётные данные сервера controller и вызов «список плагинов» только на чтение. */
export type CredentialProbeResult =
  | { readonly state: "unavailable" }
  | { readonly state: "done"; readonly credentials: "denied" | "readable"; readonly controllerApi: "denied" | "reachable" };

/** Платформа ОС: защищённый профиль (режим Г, `enforced`) — только Linux (D14, D37). `unknown` — определить нельзя. */
export const PLATFORMS = ["linux", "darwin", "other", "unknown"] as const;
export type Platform = (typeof PLATFORMS)[number];
export interface PlatformFacts {
  /** Платформа сервера, где работает привилегированный экземпляр Империума. */
  readonly controller: Platform;
  /** Платформа host агентов. */
  readonly agent: Platform;
}

/** Ответ порта для проверки топологии Г2 (preflight п.4). */
export interface PortTopology {
  /** Идентификатор BB-сервера Империума; `null` — определить нельзя. */
  readonly imperiumServerId: string | null;
  /** Идентификатор сервера, где исполняются агенты; `null` — определить нельзя. */
  readonly agentServerId: string | null;
  /** Список `hosts` сервера Империума. */
  readonly imperiumHosts: readonly string[];
  /** Host, к которому относится ответ порта. */
  readonly agentHostId: string;
}

/** Топология вместе с host, для которого запрошена проба: ответ о другом host доказательством не служит. */
export interface TopologyInput extends PortTopology {
  readonly requestedHostId: string;
}

export interface ProbeResults {
  readonly files: FileProbeResult;
  readonly credentials: CredentialProbeResult;
  readonly topology: TopologyInput;
  readonly platform: PlatformFacts;
  /** Ось процесса/сети: `true` — запрет обхода подтверждён пробой. Независима от оси файлов. */
  readonly enforcedConfirmed: boolean;
  /** Пробы, которые упали (исключение, таймаут, пустой или искажённый ответ), по алфавиту. Любой сбой — П и `gateway_only`. */
  readonly failed: readonly ProbeName[];
}

/** Порт отдаёт факты; решает ядро. Исключение метода порта — сбой пробы: `runPreflight` превращает его в низший режим. */
export interface HostProbePort {
  topology(hostId: string): PortTopology;
  probeFiles(hostId: string): FileProbeResult;
  probeCredentials(hostId: string): CredentialProbeResult;
  /** Подтверждён ли запрет обхода gateway процессом и сетью (`enforced`). */
  probeEnforced(hostId: string): boolean;
  platform(hostId: string): PlatformFacts;
}
