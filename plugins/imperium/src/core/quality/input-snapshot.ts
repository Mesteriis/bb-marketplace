// C-QUALITY-1. Только этот слой видит переданные объекты. Кэш общий для разных
// проекций одной ссылки, в том числе для отсутствующих полей.
import { validateEvidence } from "./evidence.ts";

type Part = "snapshot" | "change" | "confirmation" | "record" | "cover";
class Invalid extends Error {
  readonly code = "snapshot_unavailable";
  index?: number;
  part: Part = "snapshot";
  constructor(readonly access = false) { super("Недостоверный снимок входных данных."); }
}

function reflect<T>(operation: () => T): T {
  try { return operation(); }
  catch { throw new Invalid(true); }
}

class Source {
  private readonly fields = new Map<string, PropertyDescriptor | undefined>();
  private keys?: Set<PropertyKey>;
  readonly array: boolean;

  constructor(private readonly input: object) {
    this.array = reflect(() => Array.isArray(input));
    if (this.array) return;
    const proto = reflect(() => Object.getPrototypeOf(input));
    if (proto !== null && proto !== Object.prototype) throw new Invalid();
  }

  cachedId() {
    const id = this.fields.get("id")?.value;
    return typeof id === "string" && id.trim() ? id : undefined;
  }

  strict(schema: Fields) {
    if (!this.keys) {
      this.keys = new Set();
      this.keys = new Set(reflect(() => Reflect.ownKeys(this.input)));
    }
    for (const key of this.keys) if (!Object.hasOwn(schema, key)) throw new Invalid();
  }

  field(key: string, required = false): unknown {
    if (!this.fields.has(key)) {
      // Запоминаем и неудачную попытку: повтор ссылки не даёт нового чтения.
      this.fields.set(key, undefined);
      this.fields.set(key, reflect(() => Object.getOwnPropertyDescriptor(this.input, key)));
    }
    const field = this.fields.get(key);
    if (this.keys && this.keys.has(key) !== !!field) throw new Invalid(true);
    if (!field && required) throw new Invalid(true);
    if (field && !Object.hasOwn(field, "value")) throw new Invalid(true);
    return field?.value;
  }
}

type Rule = (context: Snapshot, value: unknown) => unknown;
type Fields = Record<string, Rule>;
type Result<T> = { ok: true; value: T } | { ok: false; error: Invalid };

export class Snapshot {
  private readonly sources = new WeakMap<object, Source | null>();
  private readonly active = new WeakSet<object>();

  cachedId(input: unknown) {
    return typeof input === "object" && input !== null ? this.sources.get(input)?.cachedId() : undefined;
  }

  source(value: unknown): Source {
    if (typeof value !== "object" || value === null) throw new Invalid();
    let source = this.sources.get(value);
    if (source === null) throw new Invalid(true);
    if (!source) {
      this.sources.set(value, null);
      source = new Source(value);
      this.sources.set(value, source);
    }
    return source;
  }

  visit(value: unknown, array: boolean, read: (source: Source) => unknown) {
    const source = this.source(value);
    if (source.array !== array || this.active.has(source)) throw new Invalid();
    this.active.add(source);
    try { return read(source); }
    finally { this.active.delete(source); }
  }

  read<T>(value: T, rule: Rule): Result<T> {
    try { return { ok: true, value: rule(this, value) as T }; }
    catch (error) {
      if (!(error instanceof Invalid)) throw error;
      return { ok: false, error };
    }
  }
}

function readField(source: Source, key: string, rule: Rule, ctx: Snapshot) {
  try { return rule(ctx, source.field(key)); }
  catch (error) {
    if (error instanceof Invalid && key === "record") error.part = "record";
    if (error instanceof Invalid && key === "covers") error.part = "cover";
    throw error;
  }
}

function record(fields: Fields, strict = false): Rule {
  return (ctx, input) => ctx.visit(input, false, source => {
    if (strict) source.strict(fields);
    const result: Record<string, unknown> = {};
    for (const [key, rule] of Object.entries(fields)) {
      const value = readField(source, key, rule, ctx);
      if (value !== undefined) result[key] = value;
    }
    return result;
  });
}

function list(item: Rule, nonempty = false): Rule {
  return (ctx, input) => ctx.visit(input, true, source => {
    const length = source.field("length", true);
    if (typeof length !== "number" || !Number.isInteger(length) || length < (nonempty ? 1 : 0) || length > 4294967295) throw new Invalid();
    const result: unknown[] = [];
    for (let i = 0; i < length; i++) {
      try { result.push(item(ctx, source.field(String(i), true))); }
      catch (error) {
        if (error instanceof Invalid) error.index = i;
        throw error;
      }
    }
    return result;
  });
}

function tagged(part: Part, rule: Rule): Rule {
  return (ctx, input) => {
    try { return rule(ctx, input); }
    catch (error) {
      if (error instanceof Invalid) error.part = part;
      throw error;
    }
  };
}

const scalar = (valid: (v: unknown) => boolean): Rule => (_, v) => {
  if (!valid(v)) throw new Invalid();
  return v;
};
const optional = (rule: Rule): Rule => (ctx, v) => v === undefined ? undefined : rule(ctx, v);
const oneOf = (...values: string[]) => scalar(v => typeof v === "string" && values.includes(v));
const text = scalar(v => typeof v === "string" && v.trim() !== "");
const natural = scalar(v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
const version = scalar(v => typeof v === "number" && Number.isSafeInteger(v) && v >= 1);
const bool = scalar(v => typeof v === "boolean");
const kind = oneOf("М", "К", "С", "Р");
const nullable: Rule = (_, v) => {
  if (v == null) return null;
  if (typeof v !== "string") throw new Invalid();
  return v;
};

const environment = record({ bb_version: text, sdk_version: text, host_version: text }, true);
const reference = { contract_rev_id: text, env_fingerprint: text, test_version: text };
const reaffirmation = record({ by: text, at: natural, reason: text, at_commit: text, evidence_id: text, ...reference }, true);
const evidenceFields = record({
  id: text, task_id: text, level: text, applicability: text, applicability_reason: nullable,
  superseded_by: nullable, covers_paths: list(text, true), requirement_ids: list(text, true), ...reference,
  source_commit: text, artifact_hash: nullable, node_id: text, thread_node_id: text, thread_id: text,
  profile_rev_ids: list(text, true), effective_config_hash: text, environment, command: text,
  started_at: natural, finished_at: natural, result: text, log_ref: nullable, executor: text,
  limits: text, simulated: bool, assessed_candidate: nullable, reaffirmation: optional(reaffirmation),
}, true);
const evidence = tagged("record", (ctx, input) => {
  const result = validateEvidence(evidenceFields(ctx, input));
  if (!result.ok) throw new Invalid();
  return result.value;
});

// Отбор перечисляет также повреждённые записи. Для диагностики годится только
// уже снятый id, повторно запрашивать недоступный дескриптор нельзя.
const releaseItem: Rule = (ctx, input) => {
  const result = ctx.read(input, evidence);
  if (result.ok) return result.value;
  return { id: ctx.cachedId(input) };
};

const facts = record({ base_sha: text, candidate_sha: text, changed_paths: list(text), ...reference });
const actor = record({ id: text, profile_id: optional(text), attempt_id: optional(text) });
const confirm = (rule: Rule) => tagged("confirmation", rule);
const confirmationFacts: Rule = (ctx, input) => {
  if (ctx.source(input).array) throw new Invalid();
  return confirm(facts)(ctx, input);
};
const request = record({ reviewer: actor, taskAuthor: actor, reason: confirm(text), at: confirm(natural), facts: confirmationFacts });
const subjectFields = { task_id: text, candidate_sha: text };
const subject = record({ ...subjectFields, states: oneOf("current", "current_or_reaffirmed"), live_pass: bool,
  criterion: optional(record({ id: text, task_id: text, version, text })) });
const covers = tagged("cover", list(record({ criterion_id: text, criterion_version: version, criterion_text: text })));
const fresh = { id: text, task_id: text, text, mandatory: bool, obligation_kind: optional(kind) };
const changedBy: Rule = (ctx, v) => v === null ? null : text(ctx, v);
const active = { ...fresh, version, changed_by: changedBy };
const criterion = record({ ...active, mandatory: (ctx, v) => v === undefined ? true : bool(ctx, v) });
const criteria = list(criterion);
const task = record({ criteria, ...subjectFields, evidence: list(record({ record: evidence, covers })) });
const decision = record({ id: text, criterion_id: text, criterion_version: version, action: oneOf("remove", "weaken") });
const actors = { actor, taskAuthor: actor, decision: optional(decision), ownerProofVerified: optional(bool) };
const change = tagged("change", (ctx, input) => {
  const op = ctx.source(input).field("op");
  if (op === "add") return record({ op: text, criterion: record(fresh) })(ctx, input);
  if (op === "edit") return record({ op: text, id: text, text: optional(text), mandatory: optional(bool) })(ctx, input);
  return record({ op: oneOf("remove"), id: text })(ctx, input);
});

export const schema = {
  text, kind, evidenceFields, evidence, facts, request, subject, covers, task, criterion, change,
  view: record({ criteria }), active: list(record(active)), records: list(evidence),
  batch: list(record({ record: evidence, facts })), release: list(releaseItem),
  target: record({ candidate_sha: text, task_ids: list(text, true) }),
  context: record({ ...actors, retired: list(record({ id: text, version, task_id: optional(text) })) }),
  write: record({ ...actors, task_id: text, change, event: record({ id: text, originNodeId: text, sourceTs: natural, receivedTs: natural, correlationId: text }) }),
  stage: oneOf("record", "acceptance"), property: oneOf("ui_visible", "process_recovery", "no_rerun"),
  kinds: list(oneOf("screenshot", "log", "trace", "exit_code", "test_report")),
};
