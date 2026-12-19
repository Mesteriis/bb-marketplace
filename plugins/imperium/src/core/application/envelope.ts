// Конверт команды (C-CMD-1 версия 1, ADR-0006 §1). Разбор — единственное место, где внешний ввод становится
// `CommandEnvelope`; всё, что дальше, работает с уже проверенным значением. Неизвестные поля верхнего уровня отбрасываются
// (новое поле — minor версия контракта), известные проверяются строго.
import { BBRefSchema, isUuidV7, type BBRef } from "../domain/index.ts";

export const ACTOR_KINDS = ["user", "agent", "automation", "peer_node"] as const;
export const ACTOR_VIAS = ["ui", "cli", "tool", "scheduler", "federation"] as const;
export const ASSURANCES = ["A0", "A1attested", "A1claimed", "A2", "A3", "internal"] as const;
export const ENV_MODES = ["P", "G"] as const;

export type ActorKind = (typeof ACTOR_KINDS)[number];
export type ActorVia = (typeof ACTOR_VIAS)[number];
export type Assurance = (typeof ASSURANCES)[number];
export type EnvMode = (typeof ENV_MODES)[number];

export interface CommandScope {
  readonly campaign?: string;
  readonly project?: string;
  readonly task?: string;
  readonly node?: string;
}

export interface CommandActor {
  readonly kind: ActorKind;
  readonly id: string;
  readonly via: ActorVia;
  readonly assurance: Assurance;
  readonly thread_ref?: BBRef;
  readonly attempt_id?: string;
  readonly env_mode?: EnvMode;
}

export interface CommandEnvelope {
  /** UUIDv7. */
  readonly command_id: string;
  /** Имя операции каталога (ADR-0006 §3). */
  readonly name: string;
  readonly scope: CommandScope;
  readonly actor: CommandActor;
  readonly expected_rev?: number;
  readonly payload: unknown;
  /** Мс UTC. */
  readonly issued_at: number;
  readonly correlation_id: string;
  readonly causation_id?: string;
}

export type ParsedEnvelope = { readonly ok: true; readonly value: CommandEnvelope } | { readonly ok: false; readonly detail: string };

const bad = (detail: string): ParsedEnvelope => ({ ok: false, detail });
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

const SCOPE_KEYS = ["campaign", "project", "task", "node"] as const;

function parseScope(raw: unknown): CommandScope | string {
  if (!isRecord(raw)) return "scope";
  const out: Record<string, string> = {};
  for (const key of SCOPE_KEYS) {
    const v = raw[key];
    if (v === undefined) continue;
    if (!filled(v)) return `scope.${key}`;
    out[key] = v;
  }
  return out;
}

function parseActor(raw: unknown): CommandActor | string {
  if (!isRecord(raw)) return "actor";
  if (!oneOf(ACTOR_KINDS, raw.kind)) return "actor.kind";
  if (!filled(raw.id)) return "actor.id";
  if (!oneOf(ACTOR_VIAS, raw.via)) return "actor.via";
  if (!oneOf(ASSURANCES, raw.assurance)) return "actor.assurance";
  const actor: { -readonly [K in keyof CommandActor]: CommandActor[K] } = {
    kind: raw.kind, id: raw.id, via: raw.via, assurance: raw.assurance,
  };
  if (raw.thread_ref !== undefined) {
    const ref = BBRefSchema.safeParse(raw.thread_ref);
    if (!ref.success) return "actor.thread_ref";
    actor.thread_ref = ref.data;
  }
  if (raw.attempt_id !== undefined) {
    if (!filled(raw.attempt_id)) return "actor.attempt_id";
    actor.attempt_id = raw.attempt_id;
  }
  if (raw.env_mode !== undefined) {
    if (!oneOf(ENV_MODES, raw.env_mode)) return "actor.env_mode";
    actor.env_mode = raw.env_mode;
  }
  return actor;
}

/** Субъект, определённый транспортом (ADR-0006 §2, F-01): `kind`, `id`, `via`, `assurance`, `attempt_id`, `env_mode`, `thread_ref`. */
export type ResolvedActor = CommandActor;

/**
 * Проверяет конверт; при отказе `detail` — путь первого неверного поля (кладётся в `params.field`).
 * `actor` из тела отбрасывается: субъект и уровень уверенности задаёт только транспорт (`resolved`), клиентское
 * `assurance` не принимается.
 */
export function parseEnvelope(raw: unknown, resolved: unknown): ParsedEnvelope {
  if (!isRecord(raw)) return bad("envelope");
  if (!filled(raw.command_id) || !isUuidV7(raw.command_id)) return bad("command_id");
  if (!filled(raw.name)) return bad("name");
  const scope = parseScope(raw.scope);
  if (typeof scope === "string") return bad(scope);
  const actor = parseActor(resolved);
  if (typeof actor === "string") return bad(actor);
  if (raw.expected_rev !== undefined && !(Number.isInteger(raw.expected_rev) && (raw.expected_rev as number) >= 0)) return bad("expected_rev");
  if (raw.payload === undefined) return bad("payload");
  if (!(Number.isInteger(raw.issued_at) && (raw.issued_at as number) >= 0)) return bad("issued_at");
  if (!filled(raw.correlation_id)) return bad("correlation_id");
  if (raw.causation_id !== undefined && !filled(raw.causation_id)) return bad("causation_id");
  return {
    ok: true,
    value: {
      command_id: raw.command_id,
      name: raw.name,
      scope,
      actor,
      ...(raw.expected_rev === undefined ? {} : { expected_rev: raw.expected_rev as number }),
      payload: raw.payload,
      issued_at: raw.issued_at as number,
      correlation_id: raw.correlation_id,
      ...(raw.causation_id === undefined ? {} : { causation_id: raw.causation_id }),
    },
  };
}
