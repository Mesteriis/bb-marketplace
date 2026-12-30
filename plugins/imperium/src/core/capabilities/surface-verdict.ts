// Правило отказа по умолчанию для поверхностей хоста (data-schema.md §7, решение T427 D-01; одно для всех потребителей).
// Чистое ядро: без хоста и ввода-вывода.
import type { CapabilityRow } from "../ports/index.ts";

/** Коды `detail`, с которыми `available = 1` законна (data-schema.md §7); любая иная пара — противоречивая строка (T503 N-03). */
const PROVEN_DETAILS: readonly string[] = ["found", "found_partial", "accepted", "client_reported"];

/** `proven` — поверхность доказана; `absent` — доказанное отсутствие (`detail` — `absent` или `host_rejected`); `unknown` — всё остальное. */
export type SurfaceVerdict = "proven" | "absent" | "unknown";

/**
 * Право на действие даёт ТОЛЬКО `available = 1` (строка без противоречия `detail`). Причина различается по `detail`:
 * `absent`/`host_rejected` — `absent`; всё остальное (`probe_failed` при `available = 0`, `not_probed`, `NULL`, нет строки, недопустимая строка) — `unknown`:
 * неизвестное не читается ни как «доступно», ни как «не блокировать».
 */
export function surfaceVerdict(row: Pick<CapabilityRow, "available" | "detail"> | null): SurfaceVerdict {
  if (typeof row !== "object" || row === null) return "unknown";
  if (row.available === true) return PROVEN_DETAILS.includes(row.detail) ? "proven" : "unknown";
  if (row.available === false) return row.detail === "absent" || row.detail === "host_rejected" ? "absent" : "unknown";
  return "unknown";
}
