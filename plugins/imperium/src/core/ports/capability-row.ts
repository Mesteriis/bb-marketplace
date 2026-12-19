// Строка `adapter_capability` и закрытый перечень `detail` (C-PORTS-1 1.4, data-schema.md §7, T325 п.1, п.4, п.5).
// Только схема и тип: общий для `storage` и `capabilities`, чтобы между ними не было ребра. Без правил блокировки и ввода-вывода.
import { z } from "zod";
import { HOST_EVENT_NAMES } from "./events.ts";

/**
 * Закрытый перечень `detail` (data-schema.md §7): короткий код, текст отказа хоста не записывается.
 * `found`/`found_partial` — `available=1`; `absent`/`host_rejected` — `0`; `probe_failed`/`not_probed` — `NULL`; `accepted` — `1`; `client_reported` — `0`/`1`.
 */
export const CAPABILITY_DETAIL_CODES = [
  "found", "found_partial", "absent", "accepted", "host_rejected", "probe_failed", "not_probed", "client_reported",
] as const;

/** Поверхности ADR-0004 §3: бэкенд B1…B22, интерфейс U1, U1a, U2…U6. */
const BASE_SURFACES: readonly string[] = [
  ...Array.from({ length: 22 }, (_, i) => `B${i + 1}`),
  "U1", "U1a", "U2", "U3", "U4", "U5", "U6",
];
const B5_PREFIX = "B5/";

function isSurface(s: string): boolean {
  if (BASE_SURFACES.includes(s)) return true;
  if (!s.startsWith(B5_PREFIX)) return false;
  return (HOST_EVENT_NAMES as readonly string[]).includes(s.slice(B5_PREFIX.length));
}

/** Столбец `available` — INTEGER 0/1: схема принимает и булево; результат — булево или `null`. */
const AvailableSchema = z
  .union([z.boolean(), z.literal(0), z.literal(1)])
  .transform((v) => (typeof v === "boolean" ? v : v === 1))
  .nullable();

/**
 * `adapter_capability(node_id, surface, available, detail, probed_at, sdk_version)`. `available: null` — поверхность зондом не проверяется;
 * `sdkVersion: null` — версия хоста не определена. Повторный разбор готовой строки не меняет значение.
 */
export const CapabilityRowSchema = z
  .object({
    nodeId: z.string().min(1),
    surface: z.string().refine(isSurface, { message: "неизвестная поверхность" }),
    available: AvailableSchema,
    detail: z.enum(CAPABILITY_DETAIL_CODES),
    probedAt: z.number().int().nonnegative(),
    sdkVersion: z.string().min(1).nullable(),
  })
  .strict();

export type CapabilityRow = z.infer<typeof CapabilityRowSchema>;
