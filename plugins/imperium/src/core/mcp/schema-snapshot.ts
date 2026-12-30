// P6A-05, пункт (2) и (8): закрепление объекта поставщика и снимок привязки. Правило закрепления версии 1:
// `schema_hash = sha256Hex(canonicalJson([1, kind, name, shape, description]))`. Аннотации, `last_seen`, доступность и
// время в хэш не входят. `description_hash` — только для показа причины расхождения, в решении не участвует.
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";

export const OBJECT_KINDS = ["tool", "resource", "resource_template", "prompt"] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];
export const PINNING_RULE_VERSION = 1;

/** Сырой объект поставщика; поля вне закрепления (annotations, last_seen и прочее) не читаются. */
export interface RawObject {
  readonly kind: string;
  readonly name?: unknown;
  readonly description?: unknown;
  readonly inputSchema?: unknown;
  readonly outputSchema?: unknown;
  readonly uri?: unknown;
  readonly uriTemplate?: unknown;
  readonly mimeType?: unknown;
  readonly arguments?: unknown;
  /** Прочие поля поставщика (annotations, last_seen и т. п.) принимаются и в закрепление не входят. */
  readonly [extra: string]: unknown;
}

export type SnapshotResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code: "snapshot_invalid"; readonly message: string } };

export interface SnapshotObject {
  readonly kind: string;
  readonly name: string;
  readonly schema_hash: string;
  readonly description_hash: string | null;
}

export type SnapshotStatus = "full" | "partial" | "untrusted";

export interface BindingSnapshot {
  readonly binding_id: string;
  readonly status: SnapshotStatus;
  readonly observed_at: number;
  readonly protocol_version: string;
  readonly objects: readonly SnapshotObject[];
}

export interface SnapshotInput {
  readonly binding_id: string;
  /** Снимок получен полностью (все страницы списков). */
  readonly complete: boolean;
  /** Снимок получен от поставщика, которому доверяет шлюз. */
  readonly trusted: boolean;
  readonly observed_at: number;
  readonly protocol_version: string;
  readonly objects: readonly RawObject[];
}

const invalid = (message: string): SnapshotResult<never> => ({ ok: false, error: { code: "snapshot_invalid", message } });
const okOf = <T>(value: T): SnapshotResult<T> => ({ ok: true, value });
const isText = (v: unknown): v is string => typeof v === "string";
const isName = (v: unknown): v is string => isText(v) && v !== "";
/** Отсутствующее необязательное поле — null; пустая строка остаётся строкой. */
const orNull = (v: unknown): unknown => (v === undefined ? null : v);

/** Описание: отсутствует или null — null; строка — как есть; иное — отказ (undefined). */
function descriptionOf(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return isText(v) ? v : undefined;
}

/** Аргументы промпта в порядке поставщика; каждый — [name, description, required]. Отсутствие списка — null. */
function promptShape(args: unknown): unknown {
  if (args === undefined) return null;
  if (!Array.isArray(args)) return undefined;
  const rows = args.map((a) => (typeof a === "object" && a !== null && isName((a as { name?: unknown }).name)
    ? [(a as { name: string }).name, orNull((a as { description?: unknown }).description), orNull((a as { required?: unknown }).required)]
    : undefined));
  return rows.every((r) => r !== undefined) ? rows : undefined;
}

/** Форма закрепления по виду. undefined — обязательного поля нет. */
function shapeOf(o: RawObject): unknown {
  switch (o.kind) {
    case "tool":
      return o.inputSchema === undefined || o.inputSchema === null ? undefined : [o.inputSchema, orNull(o.outputSchema)];
    case "resource":
      return isText(o.uri) ? [o.uri, orNull(o.mimeType)] : undefined;
    case "resource_template":
      return isText(o.uriTemplate) ? [o.uriTemplate, orNull(o.mimeType)] : undefined;
    case "prompt":
      return promptShape(o.arguments);
    default:
      return undefined;
  }
}

/** Закреплённый хэш объекта. Любое недопустимое поле — `snapshot_invalid`, снимок целиком не принимается. */
export function schemaHash(o: RawObject): SnapshotResult<string> {
  const description = descriptionOf(o.description);
  const shape = shapeOf(o);
  if (!(OBJECT_KINDS as readonly string[]).includes(o.kind) || !isName(o.name) || description === undefined || shape === undefined) {
    return invalid("Объект поставщика не содержит обязательных полей закрепления.");
  }
  try {
    return okOf(sha256Hex(canonicalJson([PINNING_RULE_VERSION, o.kind, o.name, shape, description])));
  } catch {
    return invalid("Поле объекта не представимо в каноническом JSON.");
  }
}

/** Снимок привязки. Статус `full` только при полном и достоверном снимке; любой недопустимый объект отменяет снимок. */
export function buildSnapshot(input: SnapshotInput): SnapshotResult<BindingSnapshot> {
  const objects: SnapshotObject[] = [];
  const seen = new Set<string>();
  for (const o of input.objects) {
    const hash = schemaHash(o);
    if (!hash.ok) return hash;
    const key = JSON.stringify([o.kind, o.name]);
    if (seen.has(key)) return invalid("Два объекта одного вида и имени в снимке.");
    seen.add(key);
    const description = descriptionOf(o.description) as string | null;
    objects.push({
      kind: o.kind,
      name: o.name as string,
      schema_hash: hash.value,
      description_hash: description === null ? null : sha256Hex(description),
    });
  }
  const status: SnapshotStatus = !input.complete ? "partial" : !input.trusted ? "untrusted" : "full";
  return okOf({
    binding_id: input.binding_id,
    status,
    observed_at: input.observed_at,
    protocol_version: input.protocol_version,
    objects,
  });
}
