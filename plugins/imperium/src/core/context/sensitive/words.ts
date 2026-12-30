// P7-08b (D941): короткое значение в записи диагностики заменяется только целым словом. Иначе пара букв из настройки
// переписывала бы коды ошибок и идентификаторы, по которым их читают. Слово — буквы, цифры и `_` любых письменностей;
// `-`, `.`, `:` держат слово вместе, когда за ними идёт его продолжение: `th-1`, `n1:th1`, `attempt.stop` — по одному слову.
import { CREDENTIAL_REF_PREFIX, MASK_ONLY, REDACTED, type SecretEntry } from "./value-ref.ts";

const INSIDE = "[\\p{L}\\p{M}\\p{N}_]";
const JOINER = "[-.:]";

const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Значения, для которых ни слева, ни справа слово не продолжается; длинные из перекрывающихся — первыми. */
function pattern(entries: readonly SecretEntry[]): RegExp {
  const values = [...entries].map((entry) => entry.value).sort((a, b) => b.length - a.length).map(escaped).join("|");
  return new RegExp(`(?<!${INSIDE}|${INSIDE}${JOINER})(?:${values})(?!${INSIDE}|${JOINER}${INSIDE})`, "gu");
}

function mapped(value: unknown, leaf: (text: string) => string): unknown {
  if (typeof value === "string") return leaf(value);
  if (Array.isArray(value)) return value.map((item) => mapped(item, leaf));
  if (typeof value !== "object" || value === null) return value;
  // Имена полей задаёт код: они не меняются.
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapped(item, leaf)]));
}

/** Копия записи, в строках которой значения из списка заменены целым словом; пустой список — сама запись. */
export function maskWords(value: unknown, entries: readonly SecretEntry[]): unknown {
  if (entries.length === 0) return value;
  const found = pattern(entries);
  const label = (hit: string): string => {
    const ref = entries.find((entry) => entry.value === hit)?.ref ?? MASK_ONLY;
    return ref === MASK_ONLY ? REDACTED : CREDENTIAL_REF_PREFIX + ref;
  };
  return mapped(value, (text) => text.replace(found, label));
}
