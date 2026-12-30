// Конверт команды (C-CMD-1 версия 1, ADR-0006 §1). Разбор — единственное место, где внешний ввод становится
// `CommandEnvelope`; всё, что дальше, работает с уже проверенным значением. Неизвестные поля верхнего уровня отбрасываются
// (новое поле — minor версия контракта), известные проверяются строго.
import { BBRefSchema, isUuidV7, type BBRef } from "../domain/index.ts";
import { isClosedId } from "../storage/closed-id.ts";
import type { OwnerProof } from "./assurance/owner-proof.ts";
import type { AutomationPolicy } from "./automation-policies.ts";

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
  /** `id` — постоянный `actor_id` (ADR-0006 D122), а не производный от попытки; ставит только транспорт. */
  readonly id_permanent?: boolean;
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

type OptionalActorField = "thread_ref" | "attempt_id" | "env_mode" | "id_permanent";

/** Необязательные поля субъекта в порядке проверки; `undefined` от разбора — поле неверно. */
const OPTIONAL_ACTOR_FIELDS: { readonly [K in OptionalActorField]: (value: unknown) => CommandActor[K] } = {
  thread_ref: (value) => {
    const ref = BBRefSchema.safeParse(value);
    return ref.success ? ref.data : undefined;
  },
  attempt_id: (value) => (filled(value) ? value : undefined),
  env_mode: (value) => (oneOf(ENV_MODES, value) ? value : undefined),
  id_permanent: (value) => (typeof value === "boolean" ? value : undefined),
};

/** Заполняет необязательные поля; возвращает путь первого неверного. */
function readOptional(raw: Record<string, unknown>, actor: Record<string, unknown>): string | undefined {
  for (const [key, read] of Object.entries(OPTIONAL_ACTOR_FIELDS)) {
    if (raw[key] === undefined) continue;
    const value = read(raw[key]);
    if (value === undefined) return `actor.${key}`;
    actor[key] = value;
  }
  return undefined;
}

function parseActor(raw: unknown): CommandActor | string {
  if (!isRecord(raw)) return "actor";
  if (!oneOf(ACTOR_KINDS, raw.kind)) return "actor.kind";
  if (!filled(raw.id)) return "actor.id";
  if (!oneOf(ACTOR_VIAS, raw.via)) return "actor.via";
  if (!oneOf(ASSURANCES, raw.assurance)) return "actor.assurance";
  const actor = { kind: raw.kind, id: raw.id, via: raw.via, assurance: raw.assurance };
  return readOptional(raw, actor) ?? actor;
}

const evidenceBrand: unique symbol = Symbol("channel-evidence");
/** Закрытый член не переживает расширение `{ ...evidence }`: копия типом не проходит. Только тип, кода не даёт. */
declare class Issued {
  protected readonly issued: true;
}
/**
 * Свидетельство канала (P3B-05d): только то, что подал хост. Уровня, идентификатора субъекта и попытки в нём нет — их
 * устанавливает `subject.ts` в транзакции команды. Выдаёт только граница субъекта (`transports/actor-resolution.ts`);
 * бренд типовой, настоящая проверка принадлежности — реестр экземпляра.
 */
export type ChannelEvidence = Issued & { readonly [evidenceBrand]: true } & (
  /** `confirmed` — `command_id`, на который окно системы ответило «да»; выдаёт только граница субъекта. */
  | { readonly channel: "rpc"; readonly proof?: OwnerProof; readonly confirmed?: string }
  | { readonly channel: "cli"; readonly threadId?: string }
  | { readonly channel: "tool"; readonly nodeId: string; readonly threadId: string; readonly provider: string; readonly model?: string }
  | { readonly channel: "automation"; readonly policy: AutomationPolicy }
  | { readonly channel: "peer"; readonly nodeId: string }
);

type Fields = Record<string, unknown>;
/** Проверки полей верхнего уровня в порядке отказа: имя поля и признак, что значение годно. */
type FieldCheck = readonly [string, (raw: Fields) => boolean];

const isCount = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;

/** До области и субъекта. */
const HEAD_CHECKS: readonly FieldCheck[] = [
  ["command_id", (raw) => filled(raw.command_id) && isUuidV7(raw.command_id)],
  ["name", (raw) => filled(raw.name)],
];
/** После области и субъекта. */
const TAIL_CHECKS: readonly FieldCheck[] = [
  ["expected_rev", (raw) => raw.expected_rev === undefined || isCount(raw.expected_rev)],
  ["payload", (raw) => raw.payload !== undefined],
  ["issued_at", (raw) => isCount(raw.issued_at)],
  ["correlation_id", (raw) => isClosedId(raw.correlation_id)],
  ["causation_id", (raw) => raw.causation_id === undefined || isClosedId(raw.causation_id)],
];

const firstBad = (raw: Fields, checks: readonly FieldCheck[]): string | undefined => checks.find(([, ok]) => !ok(raw))?.[0];

/** Собирает конверт из уже проверенных полей. */
function envelopeOf(raw: Fields, scope: CommandScope, actor: CommandActor): CommandEnvelope {
  return {
    command_id: raw.command_id as string,
    name: raw.name as string,
    scope,
    actor,
    ...(raw.expected_rev === undefined ? {} : { expected_rev: raw.expected_rev as number }),
    payload: raw.payload,
    issued_at: raw.issued_at as number,
    correlation_id: raw.correlation_id as string,
    ...(raw.causation_id === undefined ? {} : { causation_id: raw.causation_id as string }),
  };
}

/**
 * Проверяет конверт; при отказе `detail` — путь первого неверного поля (кладётся в `params.field`).
 * `actor` из тела отбрасывается: субъект и уровень уверенности задаёт только транспорт (`resolved`), клиентское
 * `assurance` не принимается.
 */
export function parseEnvelope(raw: unknown, resolved: unknown): ParsedEnvelope {
  if (!isRecord(raw)) return bad("envelope");
  const head = firstBad(raw, HEAD_CHECKS);
  if (head !== undefined) return bad(head);
  const scope = parseScope(raw.scope);
  if (typeof scope === "string") return bad(scope);
  const actor = parseActor(resolved);
  if (typeof actor === "string") return bad(actor);
  const tail = firstBad(raw, TAIL_CHECKS);
  return tail === undefined ? { ok: true, value: envelopeOf(raw, scope, actor) } : bad(tail);
}
