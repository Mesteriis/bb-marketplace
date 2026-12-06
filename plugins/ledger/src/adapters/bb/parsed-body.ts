// A stored JSON body parsed once per exact text (tech audit 23): the register and the catalog read every invoice and
// payment again after any change, and a body that did not change parses to the same value. Read paths only — the
// value is shared, so callers copy it before changing anything (writes parse a fresh one).
import type { z } from "zod";

const kept = new WeakMap<z.ZodType, Map<string, unknown>>();
/** Bodies kept per schema; past it the cache starts over (a bound on memory, not on correctness). */
const limit = 50_000;

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const text = String(body);
  let cache = kept.get(schema);
  if (!cache) kept.set(schema, cache = new Map());
  if (cache.has(text)) return cache.get(text) as z.output<T>;
  const value = schema.parse(JSON.parse(text));
  if (cache.size >= limit) cache.clear();
  cache.set(text, value);
  return value;
}
