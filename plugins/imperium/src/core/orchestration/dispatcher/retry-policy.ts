// Политика повтора `read`/`idempotent` (data-schema.md §7a `retry_policy`: `max_attempts`, `backoff_json`). Разбор и решение — чистые функции; `readRetryPolicy` только читает.
import type { SqlReader } from "../../storage/sql-port.ts";
export interface RetryPolicy {
  /** Сколько раз намерение может быть взято (`attempts` считает `claim`); при `attempts ≥ maxAttempts` повтора нет. */
  readonly maxAttempts: number;
  /** Задержка после n-й неудачи — элемент n−1; за концом списка действует последний. Мс. */
  readonly backoffMs: readonly number[];
}

// Константы ядра (ADR-0003 §2 «Политика диспетчера», R-09): строки `default` в таблице нет; значения — гипотеза до замера (P3C-07).
// `same_failure_limit` диспетчер не читает: это предел надзора P6B (ADR-0012 S4), не транспортный повтор outbox.
export const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 5, backoffMs: [1000, 2000, 4000, 8000] };

export type RetryDecision = { readonly retry: true; readonly nextAt: number } | { readonly retry: false };

export function decideRetry(policy: RetryPolicy, attempts: number, now: number): RetryDecision {
  if (attempts >= policy.maxAttempts) return { retry: false };
  const list = policy.backoffMs;
  const delay = list.length === 0 ? 0 : (list[Math.min(attempts, list.length) - 1] ?? 0);
  return { retry: true, nextAt: now + delay };
}

export interface RetryPolicyRow {
  readonly max_attempts: number;
  readonly backoff_json: string | null;
}

/** Строка таблицы → политика. Любое повреждение — политика по умолчанию: повтор не должен стать бесконечным или мгновенным. */
export function parseRetryPolicy(row: RetryPolicyRow): RetryPolicy {
  if (!Number.isSafeInteger(row.max_attempts) || row.max_attempts < 1) return DEFAULT_RETRY_POLICY;
  // NULL в поле — значение по умолчанию (ADR-0003 §2 «Политика диспетчера»), а не «повтор сразу».
  if (row.backoff_json === null) return { maxAttempts: row.max_attempts, backoffMs: DEFAULT_RETRY_POLICY.backoffMs };
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.backoff_json);
  } catch {
    return DEFAULT_RETRY_POLICY;
  }
  if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0)) return DEFAULT_RETRY_POLICY;
  return { maxAttempts: row.max_attempts, backoffMs: parsed as number[] };
}

/** Читает политику вида намерения: строка с `scope=<вид>`, иначе `scope='default'`, иначе встроенная. Только чтение. */
export function readRetryPolicy(reader: SqlReader, kind: string): RetryPolicy {
  const own = reader.get<RetryPolicyRow>("SELECT max_attempts, backoff_json FROM retry_policy WHERE scope = ?", [kind]);
  const row = own ?? reader.get<RetryPolicyRow>("SELECT max_attempts, backoff_json FROM retry_policy WHERE scope = 'default'");
  return row === undefined ? DEFAULT_RETRY_POLICY : parseRetryPolicy(row);
}
