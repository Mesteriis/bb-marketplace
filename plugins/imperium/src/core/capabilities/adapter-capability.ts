// Строка `adapter_capability`, каталог поверхностей и правила блокировки функций (P3C-05, ADR-0004 §3–§4, A02).
// Чистое ядро: без хоста и ввода-вывода. Зонд (src/adapters/bb/probe.ts) только наполняет строки; здесь решается, что из этого блокируется.
import type { CapabilityRow } from "../ports/index.ts";
import type { BlockedKey } from "../i18n/keys/blocked.ts";
import type { BlockReason } from "../i18n/keys/status.ts";
import { surfaceVerdict } from "./surface-verdict.ts";

/** [К] найдено в коде/типах, [Д] заявлено автором (ADR-0004 §3). Уровень [П] даёт только прогон на стенде и живёт в docs/compatibility.md. */
export type SurfaceLevel = "found_in_code" | "declared";

export interface SurfaceDef {
  readonly id: string;
  readonly kind: "backend" | "frontend";
  readonly level: SurfaceLevel;
  /** Идентификаторы контрактных тестов ADR-0004 §3 (без префикса `ADR4:`; `ASR-T2` — ADR-0011). Пусто — в таблице «—». */
  readonly tests: readonly string[];
}

const b = (id: string, tests: readonly string[]): SurfaceDef => ({ id, kind: "backend", level: "found_in_code", tests });
const u = (id: string, tests: readonly string[], level: SurfaceLevel = "found_in_code"): SurfaceDef => ({ id, kind: "frontend", level, tests });

export const SURFACES: readonly SurfaceDef[] = [
  b("B1", ["A-1", "A-2"]), b("B2", ["A-3"]), b("B3", ["A-2"]), b("B4", ["A-5"]), b("B5", ["A-4"]), b("B6", ["H-1"]), b("B7", ["M-1", "B-1"]),
  b("B8", []), b("B9", ["D-1"]), b("B10", ["S-1"]), b("B11", ["N-1"]), b("B12", ["R-1"]), b("B13", ["C-1"]), b("B14", ["TL-1"]),
  b("B15", ["G-1"]), b("B16", ["H-2"]), b("B17", ["H-2"]), b("B18", ["P-1"]), b("B19", []), b("B20", []), b("B21", ["ASR-T2"]), b("B22", ["P-2"]),
  u("U1", ["U-1"], "declared"), u("U1a", ["U-6"]), u("U2", ["U-2"]), u("U3", ["U-3"]), u("U4", ["U-4"]), u("U5", ["R-1"]), u("U6", ["U-5"]),
];

export const SURFACE_IDS: readonly string[] = SURFACES.map((s) => s.id);

export interface BlockedFeature {
  readonly feature: string;
  readonly reasonKey: BlockedKey;
}

interface Requirement {
  readonly surface: string;
  /** Причина, если отсутствует именно эта поверхность. */
  readonly reasonKey: BlockedKey;
}

interface FeatureRule {
  readonly feature: string;
  /** Функция заблокирована, если отсутствует любая из поверхностей; причина — у первой отсутствующей (порядок значим). */
  readonly requires: readonly Requirement[];
}

/**
 * Поверхности, которых зонд бэкенда не видит (строка `null`), и задачи, которым принадлежит их проверка (карточка P3C-05, R-10 T221):
 * B10 (настройки `secret: true`) — P3C-04, B17 (`experimental_spawnHostProcess`) — P3C-08. Они не входят в набор требований ни одной функции зонда (T497):
 * `NULL/not_probed` по ним ничего не блокирует и не читается как «доступно»; свои ошибки дают собственные адаптеры при старте.
 */
export const NOT_PROBED_OWNERS = { B10: "P3C-04", B17: "P3C-08" } as const;

const need = (surface: string, reasonKey: BlockedKey): Requirement => ({ surface, reasonKey });

/**
 * Порядок — порядок отчёта. Правила — колонка «При отсутствии» ADR-0004 §3 по каждой строке B1–B22, U1–U6 (ревью T221 R-01):
 * B2 и B3 блокируют запуск (без сверки и метаданных запущенную попытку не восстановить), B11 — ещё и MCP gateway (ADR-0009),
 * B18 — назначения (A58), B22 — зеркало, U1/U3/U5 — по своим строкам.
 * Поверхности с запасным путём или без блокировки (B5, B6, B8, B9, B13, B19, B20, B21, U1a, U2, U4, U6) сюда не входят.
 * U1/U3/U5: до отчёта клиента (`capability.report_client`) строки нет — функции интерфейса заблокированы `blocked.capability_unknown`, это задумано.
 */
const FEATURES: readonly FeatureRule[] = [
  { feature: "thread.launch", requires: [need("B1", "blocked.spawn_missing"), need("B2", "blocked.threads_read_missing"), need("B3", "blocked.metadata_missing")] },
  { feature: "thread.reconcile", requires: [need("B2", "blocked.threads_read_missing")] },
  { feature: "thread.metadata", requires: [need("B3", "blocked.metadata_missing")] },
  { feature: "thread.messaging", requires: [need("B4", "blocked.send_missing")] },
  { feature: "thread.mirror", requires: [need("B22", "blocked.provider_bridge_missing")] },
  { feature: "storage.domain", requires: [need("B7", "blocked.storage_missing")] },
  { feature: "federation.ingress", requires: [need("B11", "blocked.http_route_missing")] },
  { feature: "ui.rpc", requires: [need("B12", "blocked.rpc_missing")] },
  { feature: "ui.data", requires: [need("U5", "blocked.ui_runtime_missing")] },
  { feature: "ui.thread_chat", requires: [need("U3", "blocked.thread_chat_missing")] },
  { feature: "plugin.install", requires: [need("U1", "blocked.nav_panel_missing")] },
  { feature: "agent.tools", requires: [need("B14", "blocked.agent_tools_missing")] },
  { feature: "mcp.gateway", requires: [need("B15", "blocked.mcp_gateway_missing"), need("B11", "blocked.http_route_missing")] },
  { feature: "mcp.remote_stdio", requires: [need("B16", "blocked.host_entry_missing")] },
  { feature: "node.capability_snapshot", requires: [need("B18", "blocked.providers_missing")] },
  { feature: "assignment.create", requires: [need("B18", "blocked.providers_missing")] },
];

/** Только для `bootModeOf` (выбор режима — P3D-01b): `false` и отсутствие строки. Правило функций — `surfaceVerdict`. */
function missing(rows: readonly Pick<CapabilityRow, "surface" | "available">[], surface: string): boolean {
  const row = rows.find((r) => r.surface === surface);
  return row === undefined || row.available === false;
}

/**
 * Заблокированные функции с ключом русской причины. Остальные функции продолжают работать (A02); данные не затрагиваются.
 * Право на функцию даёт только `proven` у ВСЕХ её поверхностей (`surfaceVerdict`, T427 D-01): `absent` — причина правила (`blocked.*_missing`),
 * `unknown` (NULL, `probe_failed`, `not_probed`, нет строки, недопустимая строка) — `blocked.capability_unknown`. Причина — у первой не доказанной поверхности.
 * ASSUMPTION (запрос архитектору): решение T427 называет `blocked.surface_absent` для `available = 0`; здесь для него сохранены принятые ключи правил
 * (A02, проверка (1) P3C-05 — `blocked.mcp_gateway_missing`), отдельный ключ не заведён.
 */
export function blockedFeatures(rows: readonly Pick<CapabilityRow, "surface" | "available" | "detail">[]): BlockedFeature[] {
  const out: BlockedFeature[] = [];
  for (const rule of FEATURES) {
    for (const requirement of rule.requires) {
      const verdict = surfaceVerdict(rows.find((r) => r.surface === requirement.surface) ?? null);
      if (verdict === "proven") continue;
      out.push({ feature: rule.feature, reasonKey: verdict === "absent" ? requirement.reasonKey : "blocked.capability_unknown" });
      break;
    }
  }
  return out;
}

/**
 * `safe` — нет хранилища (B7); `read_only` — нет сверки с BB (B2): ADR-0004 §3 «старт в режиме только чтение, запуски блокируются».
 * Режим выбирает зонд и возвращает явным признаком; применяют его запуск и диспетчер (P3D). Безопасный режим приоритетнее.
 */
export type BootMode =
  | { readonly mode: "normal" }
  | { readonly mode: "safe"; readonly reasonKey: BlockedKey }
  | { readonly mode: "read_only"; readonly reasonKey: BlockedKey };

/** Без `bb.storage.database()` (B7) плагин не стартует нормально: безопасный режим с диагностикой, не падение (ADR-0004 B7). Без B2 — только чтение. */
export function bootModeOf(rows: readonly Pick<CapabilityRow, "surface" | "available">[]): BootMode {
  if (missing(rows, "B7")) return { mode: "safe", reasonKey: "blocked.storage_missing" };
  if (missing(rows, "B2")) return { mode: "read_only", reasonKey: "blocked.threads_read_missing" };
  return { mode: "normal" };
}

export interface ProviderLaunchInput {
  readonly providerId: string;
  /** Флаг `providers.list`: НЕ означает «можно запустить» (T009 §3.3 п.6). */
  readonly reportedAvailable: boolean;
  /** Результат проверки `executable_present` хоста; `null` — проверка не выполнена. */
  readonly executablePresent: boolean | null;
}

export interface ProviderLaunchability extends ProviderLaunchInput {
  readonly runnable: boolean;
  readonly blockReason: Extract<BlockReason, "model_unavailable"> | null;
}

/** Доступность провайдера для preflight: нужен и флаг хоста, и найденный исполняемый файл; неизвестное — не «доступно». Исполнение модели не доказывает. */
export function providerLaunchability(input: ProviderLaunchInput): ProviderLaunchability {
  const runnable = input.reportedAvailable && input.executablePresent === true;
  return { ...input, runnable, blockReason: runnable ? null : "model_unavailable" };
}
