// Типы входов и выхода фактической конфигурации (C-EAC-1 версия 1, ADR-0010 §1). Наблюдаемое читают адаптеры до
// транзакции и подают сюда значениями. «Ответа нет» и «ответ пустой» — разные значения: первое никогда не читается вторым.
import { z } from "zod";
import type { CatalogEntry } from "../skills/delivery.ts";
import type { RequestedSkill } from "../skills/binding.ts";
import type { AgentProfileRevision } from "../../organization/revision.ts";

export type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

/** Значение ответа по схеме; отсутствие, отказ и ответ не по форме — `undefined`. */
export function readAnswer<T>(schema: z.ZodType<T>, source: unknown): T | undefined {
  const answer = source as { readonly ok?: unknown; readonly value?: unknown } | null | undefined;
  if (answer?.ok !== true) return undefined;
  const parsed = schema.safeParse(answer.value);
  return parsed.success ? parsed.data : undefined;
}

const text = z.string().refine((s) => s.trim() !== "");
export const Delivery = z.enum(["native_gateway", "proxy_tools"]);
export type Delivery = z.infer<typeof Delivery>;

/** Разрешение инструмента ревизии вместе с тем, что видно у привязки подключения. */
export const McpGrantSchema = z.object({
  grant: text,
  binding_key: text,
  tool: text,
  schema_hash: text,
  observed_schema_hash: z.string().nullable(),
  healthy: z.boolean(),
  mode: z.enum(["auto", "ask", "deny"]),
});

const ActionDecision = z.discriminatedUnion("allowed", [
  z.object({ action: text, allowed: z.literal(true) }),
  z.object({ action: text, allowed: z.literal(false), reason: text }),
]);

const CatalogRecord = z.custom<CatalogEntry>((entry) => Array.isArray((entry as { sources?: unknown } | null)?.sources));

export const IsolationSchema = z.object({ enforced: z.boolean(), evidence_ref: z.string().nullable() });
export type Isolation = z.infer<typeof IsolationSchema>;

/** Ответы, без которых preflight не начинается. Изоляция обязательна только профилю с требованием `enforced`. */
export const PREFLIGHT_SOURCES = {
  models: z.array(z.string()),
  executablePresent: z.boolean(),
  catalog: z.array(CatalogRecord),
  bindings: z.array(z.unknown()),
  mcp: z.object({ delivery: Delivery.optional(), grants: z.array(McpGrantSchema) }),
  launch: z.object({ allowed: z.boolean() }),
  actions: z.array(ActionDecision),
  bundle: z.discriminatedUnion("available", [z.object({ available: z.literal(true), hash: text }), z.object({ available: z.literal(false) })]),
  capacity: z.boolean(),
};

export type PreflightFacts = { readonly [K in keyof typeof PREFLIGHT_SOURCES]: z.infer<(typeof PREFLIGHT_SOURCES)[K]> } & {
  readonly isolation: Isolation | undefined;
};

/** Списки источников можно подавать неизменяемыми: порты отдают их `readonly`. */
type Given<T> = T extends readonly (infer U)[] ? readonly U[] : T;

export type PreflightSources = { readonly [K in keyof PreflightFacts]?: Answer<Given<NonNullable<PreflightFacts[K]>>> } & {
  /** Явное разрешение политики исключать недоступный навык `on_request`. */
  readonly excludeUnavailable?: boolean;
};

export const ThreadFactSchema = z.object({ model: z.string().nullable(), providerId: z.string().nullable() });
export const VisibleSkillSchema = z.object({ id: text, name: z.string(), tree_hash: text.optional() });
/** Только названные поля: метрики и время вклада в снимок и хэш не попадают. */
export const ContributionsSchema = z.object({
  tools: z.array(z.string()),
  instructions_hash: z.string(),
  mcp_servers: z.array(z.string()),
  mcp_delivery: Delivery.nullable(),
});
export type ThreadFact = z.infer<typeof ThreadFactSchema>;
export type VisibleSkill = z.infer<typeof VisibleSkillSchema>;
export type Contributions = z.infer<typeof ContributionsSchema>;

/** Наблюдение после старта. `context_usage` — порт P7-03: пока его нет, расход не измерен. */
export interface ObservedSources {
  readonly thread?: Answer<ThreadFact>;
  readonly visible_skills?: Answer<readonly VisibleSkill[]>;
  readonly contributions?: Answer<Contributions>;
  readonly ambient?: Answer<readonly string[]>;
  readonly context_usage?: Answer<Readonly<Record<string, unknown>>>;
  readonly isolation?: Answer<Isolation>;
  readonly model_report?: unknown;
}

export type Enforcement = "advisory" | "enforced";

export interface RequestedConfig {
  readonly model: { readonly provider_id: string; readonly model_id: string; readonly reasoning: string | null; readonly session_params: Readonly<Record<string, unknown>> };
  readonly instructions: readonly { readonly id: string; readonly origin: unknown; readonly hash: string; readonly order: number }[];
  readonly skills: readonly RequestedSkill[];
  readonly mcp: {
    readonly delivery: Delivery | null;
    readonly grants: readonly { readonly binding_key: string; readonly tool: string; readonly schema_hash: string; readonly mode: "auto" | "ask" | "deny" }[];
  };
  readonly permissions: readonly string[];
  readonly enforcement_required: Enforcement;
  readonly context_bundle_hash: string;
  readonly environment: {
    readonly kind: string | null;
    readonly workspace: string;
    readonly write_scope: readonly string[];
    readonly network: AgentProfileRevision["execution"]["network"];
    /** Разрешённые команды ревизии без повторов, по возрастанию (D746). */
    readonly commands: readonly string[];
    readonly timeouts: AgentProfileRevision["execution"]["timeouts"];
  };
}

export type Confidence = "observed" | "own" | "model_report" | "unverified";

export interface Observation<T> {
  readonly source: string;
  readonly confidence: Confidence;
  readonly value: T | null;
}

export interface AppliedConfig {
  readonly thread: {
    readonly model: Observation<string>;
    readonly provider: Observation<string>;
    readonly permission_mode: Observation<string>;
    readonly environment: Observation<string>;
  };
  readonly context_usage: Observation<Readonly<Record<string, unknown>>>;
  readonly visible_skills: Observation<readonly VisibleSkill[]>;
  readonly imperium_contributions: Observation<Contributions>;
  readonly ambient: Observation<readonly string[]> & { readonly unmanaged: true; readonly note: string };
  readonly model_report?: Observation<unknown>;
}

export type DiffKind = "missing" | "mismatch" | "extra_ambient" | "unverified";
export type Severity = "blocking" | "warning" | "info";

export interface DiffEntry {
  readonly kind: DiffKind;
  readonly subject: string;
  readonly severity: Severity;
  readonly detail: string;
}

/** Идентификатор регистрации навыка по `binding_id`: в `requested` его нет, а видимые навыки названы им. */
export type Registrations = Readonly<Record<string, string>>;

export interface SnapshotHeader {
  readonly id: string;
  readonly attempt_id: string;
  readonly profile_revision_id: string;
  readonly node_id: string;
  readonly host_id: string | null;
  readonly adapter_version: string;
  readonly sdk_version: string;
  readonly taken_at: number;
}

export type EffectiveAgentConfig = SnapshotHeader & {
  readonly requested: RequestedConfig;
  readonly applied: AppliedConfig;
  readonly diff: readonly DiffEntry[];
  readonly enforcement: { readonly level: Enforcement; readonly evidence_ref: string | null };
  readonly config_hash: string;
};
