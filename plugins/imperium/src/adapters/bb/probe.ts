// Безопасный зонд возможностей хоста (P3C-05, ADR-0004 §4, A02): только чтение, без запусков и записей.
// Наличие функций — `typeof` по пути от корня `bb` (членов не вызывает); живые чтения — только через порты
// (`ProvidersPort`, `HostsPort`, `ProjectsPort`), их реализует композиция. Зонд не падает: отказ, исключение и пустой `bb` дают строку `available=false`.
// Текст исключений и оригинал отказов хоста в строки не попадает (может нести данные): только имя класса и код.
import {
  SURFACES, blockedFeatures, bootModeOf, providerLaunchability,
  type BlockedFeature, type BootMode, type CapabilityRow, type ProviderLaunchability,
} from "../../core/capabilities/adapter-capability.ts";
import type { AdapterResult, CallOptions, ClockPort, HostsPort, ProjectsPort, ProvidersPort } from "../../core/ports/index.ts";
import { adapterError } from "../../core/ports/index.ts";

export interface ProbeDeps {
  readonly nodeId: string;
  /** Корень `bb` плагина (`bb.sdk`, `bb.storage`, `bb.agents`, …). Только читается. */
  readonly bb: unknown;
  readonly clock: ClockPort;
  readonly providers: ProvidersPort;
  readonly hosts: HostsPort;
  readonly projects: ProjectsPort;
  /**
   * Версия хост-SDK (`PLUGIN_SDK_VERSION`, ADR-0004 §3.3 п.1). В типах SDK 0.6.255 `status.get` версии не несёт
   * (`StatusResult` = дочерние треды, задачи, проект, тред): источник подключает композиция; `null` — не определена.
   */
  readonly hostVersion: () => Promise<string | null>;
}

interface PathSpec {
  /** Обязательные члены: отсутствие любого — поверхности нет. */
  readonly required: readonly string[];
  /** Члены, чьё отсутствие только отмечается в `detail` (запасной путь есть, ADR-0004 §3). */
  readonly optional?: readonly string[];
  /** Члены, которые не функции, а объекты (`storage.kv`, `rpc`): проверяется присутствие, не `typeof === "function"`. */
  readonly objects?: readonly string[];
}

/** Что и где искать по каждой поверхности. `null` — зондом не проверяется (манифест, экспорт модуля, клиент, «не используется»). */
const PATHS: Readonly<Record<string, PathSpec | null>> = {
  B1: { required: ["sdk.threads.spawn"] },
  B2: { required: ["sdk.threads.get", "sdk.threads.list", "sdk.threads.events.list"], optional: ["sdk.threads.timeline", "sdk.threads.count"] },
  B3: { required: ["sdk.threads.getPluginMetadata", "sdk.threads.updatePluginMetadata"], optional: ["sdk.threads.experimental_listPluginMetadata"] },
  B4: { required: ["sdk.threads.send", "sdk.threads.stop", "sdk.threads.queue.list"] },
  B5: { required: ["events.on"] },
  B6: { required: ["experimental_hooks.on"] },
  B7: { required: ["storage.database", "storage.migrate"] },
  B8: { required: ["storage.kv"], objects: ["storage.kv"] },
  B9: { required: ["storage.experimental_directory"] },
  B10: null,
  B11: { required: ["http.route"] },
  B12: { required: ["rpc"], objects: ["rpc"] },
  B13: { required: ["cli.register"] },
  B14: { required: ["agents.registerTool", "agents.configure", "agents.contributeInstructions"] },
  B15: { required: ["agents.experimental_contributeMcpServers"] },
  B16: { required: ["hosts.experimental_client"], objects: ["hosts.experimental_client"] },
  B17: null,
  B18: { required: ["sdk.providers.list", "sdk.providers.models", "sdk.hosts.list", "sdk.projects.list", "sdk.skills.list", "sdk.skills.getContent", "sdk.skills.listFiles"] },
  B19: { required: ["settings", "log"], objects: ["settings", "log"] },
  B20: { required: ["experimental_serverAccess"], objects: ["experimental_serverAccess"] },
  B21: null,
  B22: { required: ["providers.register"] },
};

const NOT_PROBED_REASON: Readonly<Record<string, string>> = {
  B10: "манифест настроек, не член bb",
  B17: "экспорт модуля процессов",
  B21: "поверхность не используется (угроза, ADR-0011)",
};

function notProbedDetail(id: string, kind: "backend" | "frontend", tests: readonly string[]): string {
  const reason = NOT_PROBED_REASON[id] ?? (kind === "frontend" ? "клиентский код" : "нет проверяемого члена");
  return `не зондируется: ${reason}, проверяет контрактный тест ${tests.join(", ")}`;
}

type Lookup = { readonly state: "present" } | { readonly state: "absent" } | { readonly state: "threw"; readonly name: string };

function lookup(root: unknown, path: string, asObject: boolean): Lookup {
  let node: unknown = root;
  try {
    for (const part of path.split(".")) {
      if (node === null || (typeof node !== "object" && typeof node !== "function")) return { state: "absent" };
      node = Reflect.get(node, part);
    }
  } catch (e) {
    return { state: "threw", name: e instanceof Error ? e.name : "исключение" };
  }
  const present = asObject ? node !== undefined && node !== null : typeof node === "function";
  return present ? { state: "present" } : { state: "absent" };
}

function describeMissing(path: string, found: Lookup): string {
  return found.state === "threw" ? `${path} (чтение члена бросило ${found.name})` : path;
}

function evaluatePaths(root: unknown, spec: PathSpec): { available: boolean; detail: string } {
  const objects = new Set(spec.objects ?? []);
  const missing = spec.required.map((p) => ({ p, found: lookup(root, p, objects.has(p)) })).filter((x) => x.found.state !== "present");
  if (missing.length > 0) return { available: false, detail: `нет: ${missing.map((m) => describeMissing(m.p, m.found)).join(", ")}` };
  const optional = (spec.optional ?? []).filter((p) => lookup(root, p, false).state !== "present");
  return { available: true, detail: optional.length > 0 ? `найдено; нет необязательного: ${optional.join(", ")}` : "найдено" };
}

/** Живое чтение для B18: снимок возможностей строится из провайдеров, машин и проектов; любой отказ — снимка нет. */
async function probeReads(deps: ProbeDeps, options: CallOptions | undefined): Promise<string | null> {
  const reads: ReadonlyArray<readonly [string, () => Promise<AdapterResult<unknown>>]> = [
    ["providers.listProviders", () => deps.providers.listProviders(options)],
    ["hosts.listHosts", () => deps.hosts.listHosts(options)],
    ["projects.listProjects", () => deps.projects.listProjects(options)],
  ];
  for (const [name, read] of reads) {
    try {
      const result = await read();
      if (!result.ok) return `вызов ${name} отказал: ${result.error.code}`;
    } catch (e) {
      return `вызов ${name} бросил ${e instanceof Error ? e.name : "исключение"}`;
    }
  }
  return null;
}

async function readVersion(deps: ProbeDeps): Promise<string | null> {
  try {
    const version = await deps.hostVersion();
    return version !== null && version.length > 0 ? version : null;
  } catch {
    return null;
  }
}

/** `probe() → CapabilityRow[]`: по строке на поверхность B1–B22, U1–U6 (порядок ADR-0004 §3). Не бросает, ничего не запускает и не пишет. */
export async function probe(deps: ProbeDeps, options?: CallOptions): Promise<CapabilityRow[]> {
  const sdkVersion = await readVersion(deps);
  const probedAt = deps.clock.now();
  const rows: CapabilityRow[] = [];
  for (const surface of SURFACES) {
    const spec = surface.kind === "backend" ? (PATHS[surface.id] ?? null) : null;
    let available: boolean | null = null;
    let detail = notProbedDetail(surface.id, surface.kind, surface.tests);
    if (spec !== null) {
      const evaluated = evaluatePaths(deps.bb, spec);
      available = evaluated.available;
      detail = evaluated.detail;
      if (surface.id === "B18" && available) {
        const failure = await probeReads(deps, options);
        if (failure !== null) {
          available = false;
          detail = failure;
        }
      }
    }
    rows.push({ nodeId: deps.nodeId, surface: surface.id, available, detail, probedAt, sdkVersion });
  }
  return rows;
}

/**
 * Доступность провайдеров для preflight: `available` хоста и `executable_present` вместе (T009 §3.3 п.6).
 * Отказ проверки файла у одного провайдера — `executablePresent=null` (не «доступно»); отказ самого списка возвращается как есть.
 */
export async function probeProviders(
  deps: Pick<ProbeDeps, "providers">,
  options?: CallOptions,
): Promise<AdapterResult<ProviderLaunchability[]>> {
  const listed = await deps.providers.listProviders(options);
  if (!listed.ok) return listed;
  const out: ProviderLaunchability[] = [];
  for (const p of listed.value) {
    let executablePresent: boolean | null = null;
    try {
      const check = await deps.providers.checkExecutablePresent(p.id, null, options);
      if (check.ok) executablePresent = check.value;
    } catch {
      executablePresent = null;
    }
    out.push(providerLaunchability({ providerId: p.id, reportedAvailable: p.reportedAvailable, executablePresent }));
  }
  return { ok: true, value: out };
}

export interface StartupProbeResult {
  readonly rows: CapabilityRow[];
  readonly blocked: BlockedFeature[];
  readonly boot: BootMode;
  /** Пусто, если список провайдеров не прочитан (тогда B18 тоже `false`). */
  readonly providers: ProviderLaunchability[];
}

/** Зонд при старте: строки матрицы, заблокированные функции с ключами причин, режим запуска, доступность провайдеров. */
export async function startupProbe(deps: ProbeDeps, options?: CallOptions): Promise<StartupProbeResult> {
  const rows = await probe(deps, options);
  const providers = await probeProviders(deps, options).catch(() => adapterFailure());
  return { rows, blocked: blockedFeatures(rows), boot: bootModeOf(rows), providers: providers.ok ? providers.value : [] };
}

function adapterFailure(): AdapterResult<never> {
  return { ok: false, error: adapterError("AdapterUnavailable", "список провайдеров не прочитан") };
}
