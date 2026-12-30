// P7-08b: настоящая очистка для хранилища. Класс «текст» — ссылки на известные значения и находки сканера, всё прочее
// побайтно; класс «запись диагностики» — то же и по именам полей. Пределы размера — обязательства приёмки P7-08.
import { size } from "../domain/utf8-size.ts";
export { size } from "../domain/utf8-size.ts";
import type { Sanitizer } from "../storage/sanitizer.ts";
import { prepareRecord, prepareText, sameRecord } from "./outgoing.ts";
import { KEY_EDGE } from "./sensitive/scan.ts";
import { maskWords } from "./sensitive/words.ts";
import { REDACTED, type SecretEntry } from "./sensitive/value-ref.ts";

export const MAX_STRING_BYTES = 262_144;
export const MAX_RECORD_BYTES = 1_048_576;
/**
 * Значение короче не ищется внутри слов записи и не служит поводом отказа по идентификатору (D923, D941): пара букв из
 * настройки совпала бы с куском любого из них и запретила бы отмену задачи. В записи такое значение заменяется целым словом
 * (`sensitive/words.ts`), в исполняемом и показываемом тексте (класс «текст») — везде.
 */
export const MIN_RECORD_VALUE = 8;
/** Длиннее идентификатора: при переполнении записи такие строки — свободная часть. */
const FREE_BYTES = 256;

const oversize = (bytes: number): string => `[redacted:oversize ${bytes}]`;

/** Блок закрытого ключа без начала либо без конца: где он кончается — неизвестно. */
function unpaired(text: string): boolean {
  let open = false;
  for (const edge of text.matchAll(KEY_EDGE)) {
    if ((edge[1] === "BEGIN") === open) return true;
    open = !open;
  }
  return open;
}

/** Копия простых значений, списков и объектов; `leaf` — для каждой строки, имена полей тоже строки. */
function mapStrings(value: unknown, leaf: (text: string) => string): unknown {
  if (typeof value === "string") return leaf(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, leaf));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [leaf(key), mapStrings(item, leaf)]));
}

function totalBytes(value: unknown): number {
  let total = 0;
  mapStrings(value, (text) => {
    total += size(text);
    return text;
  });
  return total;
}

class Uncheckable extends Error {}

const refuseUnless = (ok: boolean): void => {
  if (!ok) throw new Uncheckable();
};

const textLeaf = (entries: readonly SecretEntry[]) => (text: string): string => {
  refuseUnless(size(text) <= MAX_STRING_BYTES && !unpaired(text));
  const prepared = prepareText(text, entries);
  refuseUnless(prepared.ok);
  return (prepared as { readonly text: string }).text;
};

/** `null` — проверить нельзя: предел, граница ключа, несошедшаяся подготовка, чужой тип. */
function cleanText<T>(value: T, entries: readonly SecretEntry[]): T | null {
  try {
    refuseUnless(totalBytes(value) <= MAX_RECORD_BYTES);
    const out = mapStrings(value, textLeaf(entries));
    refuseUnless(totalBytes(out) <= MAX_RECORD_BYTES);
    return out as T;
  } catch {
    return null;
  }
}

const bounded = (text: string): string => {
  const bytes = size(text);
  if (bytes > MAX_STRING_BYTES) return oversize(bytes);
  return unpaired(text) ? REDACTED : text;
};

/** Не больше общего предела: сначала метками заменяются свободные строки, затем вся запись. */
function fitted(value: unknown): unknown {
  const total = totalBytes(value);
  if (total <= MAX_RECORD_BYTES) return value;
  const short = mapStrings(value, (text) => (size(text) > FREE_BYTES ? oversize(size(text)) : text));
  return totalBytes(short) <= MAX_RECORD_BYTES ? short : oversize(total);
}

function cleanRecord<T>(value: T, entries: readonly SecretEntry[]): T {
  try {
    const out = prepareRecord(fitted(mapStrings(value, bounded)), entries);
    return fitted(out) as T;
  } catch {
    return REDACTED as T;
  }
}

const isShort = (entry: SecretEntry): boolean => entry.value.length < MIN_RECORD_VALUE;
const distinct = (known: readonly SecretEntry[]): readonly SecretEntry[] => known.filter((entry) => !isShort(entry));

/**
 * `entries` читается при каждом вызове: очистка идёт по значениям, известным сейчас (в транзакции список не меняется).
 * `null` — список ещё не получен: «текст» проверить нельзя, запись очищается по форме и именам полей.
 */
export function createSanitizer(entries: () => readonly SecretEntry[] | null): Sanitizer {
  const text = <T>(value: T): T | null => {
    const known = entries();
    return known === null ? null : cleanText(value, known);
  };
  return {
    text,
    record(value) {
      const known = entries() ?? [];
      // Короткие — после прочей очистки: её ссылки и отметки читаются одним словом и повторно не заменяются.
      return maskWords(cleanRecord(value, distinct(known)), known.filter(isShort)) as typeof value;
    },
    holds(value) {
      const known = entries();
      return known !== null && cleanText(value, distinct(known)) !== value;
    },
    dirty(value) {
      const out = text(value);
      return (out === null && value !== null) || !sameRecord(out, value);
    },
  };
}
