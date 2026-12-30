// P7-08d (5), (6): подготовка исходящего текста и записи диагностики в порядке «скан → ссылка → маскирование».
// Ни одного приёмника эти функции ещё не вызывает — подключение в P7-08b.
import { redactPrepared } from "./sensitive/redact.ts";
import { scanText } from "./sensitive/scan.ts";
import { REDACTED, replaceValues, type SecretEntry } from "./sensitive/value-ref.ts";

/** Очистка применяется не больше стольких раз (долг D349: одна очистка неподвижной точки не гарантирует). */
export const MAX_APPLICATIONS = 4;

export type Converged<T> = { readonly ok: true; readonly value: T; readonly applications: number } | { readonly ok: false };

/** Применяет шаг, пока результат меняется; равенство проверяется после каждого применения. */
export function converge<T>(step: (value: T) => T, value: T, same: (a: T, b: T) => boolean = Object.is): Converged<T> {
  let current = value;
  for (let applications = 1; applications <= MAX_APPLICATIONS; applications++) {
    const next = step(current);
    if (same(next, current)) return { ok: true, value: current, applications };
    current = next;
  }
  return { ok: false };
}

/** Строка: известные значения — ссылками, находки сканера вокруг них — отметкой. Имена полей не читаются. */
const prepared = (entries: readonly SecretEntry[]) => (text: string): string => replaceValues(text, entries, scanText(text));

export type PreparedText = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: "unstable_text" };

const UNSTABLE: PreparedText = { ok: false, code: "unstable_text" };

/** Текст, который будет исполняться или показываться: всё прочее остаётся побайтно. */
export function prepareText(text: string, entries: readonly SecretEntry[]): PreparedText {
  try {
    const result = converge(prepared(entries), text);
    return result.ok ? { ok: true, text: result.value } : UNSTABLE;
  } catch {
    return UNSTABLE;
  }
}

// Равенство результатов очистки: только простые значения, списки и объекты — других `redactRecord` не отдаёт.
export function sameRecord(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const keys = Object.keys(a);
  return Array.isArray(a) === Array.isArray(b) && keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameRecord((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** Запись диагностики: вымарывание по шаблонам и именам полей, известное значение — ссылкой. Не сошлась — отметка. */
export function prepareRecord(record: unknown, entries: readonly SecretEntry[]): unknown {
  try {
    const result = converge((current: unknown) => redactPrepared(current, entries), record, sameRecord);
    return result.ok ? result.value : REDACTED;
  } catch {
    return REDACTED;
  }
}
