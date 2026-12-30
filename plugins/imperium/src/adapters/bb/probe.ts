// Безопасный зонд возможностей хоста (P3C-05, ADR-0004 §4, A02): только чтение, без запусков и записей.
// Наличие функций — `typeof` по пути от корня `bb` (членов не вызывает); живые чтения — только через порты
// (`ProvidersPort`, `HostsPort`, `ProjectsPort`), их реализует композиция. Зонд не падает: отказ, исключение и пустой `bb` дают строку `available=false`.
// Строка — `CapabilityRow` с кодом `detail` из закрытого перечня (C-PORTS-1 1.4, data-schema.md §7, T349 R-02): текст исключений и оригинал
// отказов хоста в строки не попадает (может нести данные). Правило кодов: найдено → `found`/`found_partial`; нет члена → `absent` (0);
// хост отказал (AdapterRejected) → `host_rejected` (0); чтение бросило, хост недоступен или не ответил в срок → `probe_failed` с `available=0`
// (решение T428/D74: сбой не доказывает отсутствия, но и права на действие не даёт — правило «доказано только при available=1», `surfaceVerdict`: `unknown`); не проверяется → `NULL` + `not_probed`.
// Адаптер собирает факты и режим запуска не выбирает (D55): режим выводит `bootModeOf` по строкам (P3D-01b).
import {
  SURFACES, blockedFeatures, providerLaunchability,
  type BlockedFeature, type ProviderLaunchability,
} from "../../core/capabilities/adapter-capability.ts";
import type {
  AdapterError, AdapterResult, CallOptions, CapabilityRow, ClockPort, HostsPort, ProjectsPort, ProvidersPort,
} from "../../core/ports/index.ts";
import { adapterError } from "../../core/ports/index.ts";
import { recordCapability } from "../../core/storage/capability.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { safeLog, type AdapterLog } from "./events.ts";

type CapabilityDetailCode = CapabilityRow["detail"];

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
  /**
   * Предел одного живого чтения (B18, список провайдеров, проверка исполняемого файла, версия хоста), мс; по умолчанию 10 000.
   * `CallOptions.timeoutMs` вызова перекрывает. Медленное чтение отражается только в строках своей поверхности (T445 R-01).
   */
  readonly readTimeoutMs?: number;
}

export const DEFAULT_READ_TIMEOUT_MS = 10_000;

function readLimit(deps: { readonly readTimeoutMs?: number }, options: CallOptions | undefined): number {
  const own = options?.timeoutMs;
  if (own !== undefined && Number.isFinite(own) && own > 0) return own;
  const configured = deps.readTimeoutMs;
  return configured !== undefined && Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_READ_TIMEOUT_MS;
}

/**
 * Последовательные стадии живого чтения зонда, каждая со своим пределом (параллельные чтения внутри стадии пределов не складывают).
 * `bounded` принимает только имя из этого перечня, поэтому новая стадия без записи здесь не компилируется, а страховочный предел
 * (`guardLimitMs`) считается по длине перечня и растёт вместе с ним (T503).
 */
export const READ_STAGES = ["host_version", "capability_reads", "provider_list", "executable_checks"] as const;
type ReadStage = (typeof READ_STAGES)[number];

type Bounded<T> = { readonly state: "done"; readonly value: T } | { readonly state: "late" } | { readonly state: "threw" };

/** Чтение с собственным пределом: порт, не уважающий `timeoutMs`, всё равно не задерживает зонд. Не бросает. */
async function bounded<T>(_stage: ReadStage, ms: number, run: () => Promise<T>): Promise<Bounded<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Bounded<T>>((resolve) => {
    timer = setTimeout(() => resolve({ state: "late" }), ms);
  });
  try {
    const work = new Promise<T>((resolve) => resolve(run())).then(
      (value): Bounded<T> => ({ state: "done", value }),
      (): Bounded<T> => ({ state: "threw" }),
    );
    return await Promise.race([work, late]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Опции, с которыми чтение уходит в порт: предел этого чтения, сигнал вызывающего сохраняется. */
function readOptions(options: CallOptions | undefined, ms: number): CallOptions {
  return { ...options, timeoutMs: ms };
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

type Lookup = { readonly state: "present" } | { readonly state: "absent" } | { readonly state: "threw" };

function lookup(root: unknown, path: string, asObject: boolean): Lookup {
  let node: unknown = root;
  try {
    for (const part of path.split(".")) {
      if (node === null || (typeof node !== "object" && typeof node !== "function")) return { state: "absent" };
      node = Reflect.get(node, part);
    }
  } catch {
    return { state: "threw" };
  }
  const present = asObject ? node !== undefined && node !== null : typeof node === "function";
  return present ? { state: "present" } : { state: "absent" };
}

interface Evaluated {
  readonly available: boolean | null;
  readonly detail: CapabilityDetailCode;
}

function evaluatePaths(root: unknown, spec: PathSpec): Evaluated {
  const objects = new Set(spec.objects ?? []);
  const found = spec.required.map((p) => lookup(root, p, objects.has(p)));
  const missing = found.filter((f) => f.state !== "present");
  // Чтение члена бросило — проверка не удалась (`probe_failed`), а не «члена нет».
  if (missing.some((f) => f.state === "threw")) return { available: false, detail: "probe_failed" };
  if (missing.length > 0) return { available: false, detail: "absent" };
  const optionalMissing = (spec.optional ?? []).some((p) => lookup(root, p, false).state !== "present");
  return { available: true, detail: optionalMissing ? "found_partial" : "found" };
}

const READ_FAILED: Evaluated = { available: false, detail: "probe_failed" };

/** Отказ чтения → `available`/`detail`: отказ хоста и «нет метода» — доказанное отсутствие, прочее — сбой проверки (`probe_failed`); оба — `0`. */
function failureRow(error: AdapterError): Evaluated {
  if (error.code === "AdapterRejected") return { available: false, detail: "host_rejected" };
  if (error.code === "AdapterUnsupported") return { available: false, detail: "absent" };
  return READ_FAILED;
}

/**
 * Живое чтение для B18: снимок возможностей строится из провайдеров, машин и проектов; любой отказ — снимка нет. Три чтения идут параллельно,
 * каждое со своим пределом; возвращает строку первого (в порядке списка) отказавшего чтения или `null`.
 */
async function probeReads(deps: ProbeDeps, options: CallOptions | undefined): Promise<Evaluated | null> {
  const ms = readLimit(deps, options);
  const opts = readOptions(options, ms);
  const reads: ReadonlyArray<() => Promise<AdapterResult<unknown>>> = [
    () => deps.providers.listProviders(opts),
    () => deps.hosts.listHosts(opts),
    () => deps.projects.listProjects(opts),
  ];
  const outcomes = await Promise.all(reads.map((read) => bounded("capability_reads", ms, read)));
  for (const outcome of outcomes) {
    if (outcome.state !== "done") return READ_FAILED;
    if (!outcome.value.ok) return failureRow(outcome.value.error);
  }
  return null;
}

async function readVersion(deps: ProbeDeps, options: CallOptions | undefined): Promise<string | null> {
  const outcome = await bounded("host_version", readLimit(deps, options), () => deps.hostVersion());
  return outcome.state === "done" && outcome.value !== null && outcome.value.length > 0 ? outcome.value : null;
}

/** Поверхность чтения тредов (B2) по объекту `bb`, без вызовов хоста — та же оценка, что у зонда: режим известен сразу (P3D-01e). */
export function threadReadRows(bb: unknown): Pick<CapabilityRow, "surface" | "available" | "detail">[] {
  return [{ surface: "B2", ...evaluatePaths(bb, PATHS["B2"] as PathSpec) }];
}

/** `probe() → CapabilityRow[]`: по строке на поверхность B1–B22, U1–U6 (порядок ADR-0004 §3). Не бросает, ничего не запускает и не пишет. */
export async function probe(deps: ProbeDeps, options?: CallOptions): Promise<CapabilityRow[]> {
  const sdkVersion = await readVersion(deps, options);
  const probedAt = deps.clock.now();
  const rows: CapabilityRow[] = [];
  for (const surface of SURFACES) {
    const spec = surface.kind === "backend" ? (PATHS[surface.id] ?? null) : null;
    let available: boolean | null = null;
    let detail: CapabilityDetailCode = "not_probed";
    if (spec !== null) {
      let evaluated = evaluatePaths(deps.bb, spec);
      if (surface.id === "B18" && evaluated.available === true) evaluated = (await probeReads(deps, options)) ?? evaluated;
      available = evaluated.available;
      detail = evaluated.detail;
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
  deps: Pick<ProbeDeps, "providers" | "readTimeoutMs">,
  options?: CallOptions,
): Promise<AdapterResult<ProviderLaunchability[]>> {
  const ms = readLimit(deps, options);
  const opts = readOptions(options, ms);
  const listing = await bounded("provider_list", ms, () => deps.providers.listProviders(opts));
  if (listing.state !== "done") return adapterFailure();
  if (!listing.value.ok) return listing.value;
  // Проверки исполняемого файла идут параллельно, у каждой свой предел; не ответившая — `executablePresent=null` (fail-closed).
  const out = await Promise.all(
    listing.value.value.map(async (p) => {
      const check = await bounded("executable_checks", ms, () => deps.providers.checkExecutablePresent(p.id, null, opts));
      const executablePresent = check.state === "done" && check.value.ok ? check.value.value : null;
      return providerLaunchability({ providerId: p.id, reportedAvailable: p.reportedAvailable, executablePresent });
    }),
  );
  return { ok: true, value: out };
}

export interface StartupProbeResult {
  readonly rows: CapabilityRow[];
  readonly blocked: BlockedFeature[];
  /** Пусто, если список провайдеров не прочитан (тогда B18 тоже `false`). */
  readonly providers: ProviderLaunchability[];
}

/** Зонд при старте: строки матрицы, заблокированные функции с ключами причин, доступность провайдеров. Режим запуска не выбирается (P3D-01b). */
export async function startupProbe(deps: ProbeDeps, options?: CallOptions): Promise<StartupProbeResult> {
  const rows = await probe(deps, options);
  const providers = await probeProviders(deps, options).catch(() => adapterFailure());
  return { rows, blocked: blockedFeatures(rows), providers: providers.ok ? providers.value : [] };
}

function adapterFailure(): AdapterResult<never> {
  return { ok: false, error: adapterError("AdapterUnavailable", "список провайдеров не прочитан") };
}

const GUARD_MARGIN_MS = 5000;

/** Страховочный предел зонда: сумма пределов всех последовательных стадий чтения плюс запас (не короче суммы, T445 R-01, T503). */
export function guardLimitMs(readLimitMs: number, stages: number = READ_STAGES.length): number {
  return stages * readLimitMs + GUARD_MARGIN_MS;
}

export interface RunStartupProbeDeps {
  readonly probe: ProbeDeps;
  /** Хранилище, куда зонд пишет строки `adapter_capability` через `recordCapability` (P3A-09). */
  readonly uow: UnitOfWork;
  readonly log: AdapterLog;
  /**
   * Общий предел-страховка от зависания самого кода, мс. По умолчанию `3 × предел чтения + 5 с`: не короче суммы пределов чтений, поэтому
   * медленное чтение хоста до него не доходит — его отсекает собственный предел чтения. Меньшее значение — рассогласованная настройка (отказ зонда).
   */
  readonly timeoutMs?: number;
  readonly options?: CallOptions;
}

/** Факты запуска зонда; режим запуска и блокировки функций выводят потребители по `rows` (`bootModeOf`, `blockedFeatures`; P3D-01b). */
export interface StartupProbeOutcome {
  /** `ok` — зонд отработал; `failed` — бросил исключение; `timeout` — молчал дольше страховочного предела. При отказе зондируемые строки — `0/probe_failed`. */
  readonly status: "ok" | "failed" | "timeout";
  readonly rows: CapabilityRow[];
  readonly providers: ProviderLaunchability[];
  /** Строки записаны в `adapter_capability` одной единицей работы. */
  readonly recorded: boolean;
}

/**
 * Строки полного отказа зонда: зондируемые поверхности — `available=0, detail=probe_failed` (старое «доступно» не остаётся; блокировку даёт
 * `surfaceVerdict`: `unknown`), остальные — `NULL/not_probed`. Версия хоста не читалась — `null`; время — `probedAt` (0, если часы сами не ответили).
 */
function failedRows(nodeId: string, probedAt: number): CapabilityRow[] {
  return SURFACES.map((surface) => {
    const probed = surface.kind === "backend" && (PATHS[surface.id] ?? null) !== null;
    return { nodeId, surface: surface.id, available: probed ? false : null, detail: probed ? "probe_failed" : "not_probed", probedAt, sdkVersion: null } as const;
  });
}

class ProbeTimeout extends Error {}

function safeNow(clock: ClockPort): number {
  try {
    const now = clock.now();
    return Number.isFinite(now) && now >= 0 ? now : 0;
  } catch {
    return 0;
  }
}

/**
 * Зонд при старте плагина (T221 R-06, P3C-05b): вызывается без ожидания и НЕ блокирует старт хранилища. Никогда не бросает.
 * Каждое живое чтение ограничено своим пределом: сбой или задержка одного чтения меняет только строки его поверхности (B18), независимые строки
 * сохраняются (T445 R-01). Полный отказ (исключение в коде или молчание сверх страховочного предела) записывает строки `probe_failed` вместо старых
 * (R-02). Режим запуска зонд не выбирает (D55): возвращает только факты `{status, rows}`; текст исключения в журнал не попадает (только имя класса).
 * Строки пишутся одной единицей работы через `recordCapability`; сбой записи не отменяет результат зонда в памяти.
 */
export async function runStartupProbe(deps: RunStartupProbeDeps): Promise<StartupProbeOutcome> {
  const log = safeLog(deps.log);
  const controller = new AbortController();
  const external = deps.options?.signal;
  const onExternalAbort = (): void => controller.abort();
  if (external?.aborted) controller.abort();
  else external?.addEventListener("abort", onExternalAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rows: CapabilityRow[];
  let providers: ProviderLaunchability[] = [];
  let status: StartupProbeOutcome["status"] = "ok";
  try {
    const guardMs = deps.timeoutMs ?? guardLimitMs(readLimit(deps.probe, deps.options));
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProbeTimeout()), guardMs);
    });
    const result = await Promise.race([startupProbe(deps.probe, { ...deps.options, signal: controller.signal }), guard]);
    rows = result.rows;
    providers = result.providers;
  } catch (e) {
    status = e instanceof ProbeTimeout ? "timeout" : "failed";
    log(`startup probe failed: ${status === "timeout" ? "timeout" : e instanceof Error ? e.name : "exception"}`);
    rows = failedRows(deps.probe.nodeId, safeNow(deps.probe.clock));
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort(); // начатые чтения прекращаются, зависшие не живут дальше (R-04)
    external?.removeEventListener("abort", onExternalAbort);
  }
  let recorded = false;
  try {
    const stored = deps.uow.run((tx) => {
      for (const row of rows) recordCapability(tx, row);
    });
    recorded = stored.ok;
    if (!stored.ok) log(`startup probe not recorded: ${stored.error.reason ?? stored.error.code}`);
  } catch (e) {
    log(`startup probe not recorded: ${e instanceof Error ? e.name : "exception"}`);
  }
  return { status, rows, providers, recorded };
}
