// Сборка значений снимка: запрошенное из ревизии и ответов источников, применённое из наблюдения, сам снимок.
// Значение из конфигурации никогда не названо `observed`: `observed` получает только прочитанное у BB.
import { canonicalJson } from "../../storage/hash-chain.ts";
import { diffOf, enforcementOf } from "./diff.ts";
import { configHash } from "./hash.ts";
import {
  ContributionsSchema, IsolationSchema, ThreadFactSchema, VisibleSkillSchema, readAnswer,
  type AppliedConfig, type Confidence, type Delivery, type EffectiveAgentConfig, type Observation, type ObservedSources,
  type PreflightFacts, type Registrations, type RequestedConfig, type SnapshotHeader, type ThreadFact,
} from "./ports.ts";
import type { RequestedSkill } from "../skills/binding.ts";
import type { AgentProfileRevision } from "../../organization/revision.ts";
import { z } from "zod";

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (items: readonly string[]): string[] => [...items].sort(byText);

export interface RemovedPermission {
  readonly action: string;
  readonly reason: string;
}

type Actions = PreflightFacts["actions"];

const decisionFor = (actions: Actions, action: string): Actions[number] | undefined => {
  const own = actions.filter((d) => d.action === action);
  // Отказ среди решений по одному действию сильнее разрешения.
  return own.find((d) => !d.allowed) ?? own[0];
};

const actionsOf = (revision: AgentProfileRevision): string[] => sorted([...new Set(revision.authority.permissions.map((p) => p.action))]);

/** Действие ревизии без решения: это не отказ и не разрешение. */
export const hasUndecidedAction = (revision: AgentProfileRevision, actions: Actions): boolean =>
  actionsOf(revision).some((action) => decisionFor(actions, action) === undefined);

/** Права = действия ревизии, по которым решение разрешающее; снятые названы вызывающему, в снимок не идут. */
export function splitPermissions(revision: AgentProfileRevision, actions: Actions): { permissions: string[]; removed: RemovedPermission[] } {
  const permissions: string[] = [];
  const removed: RemovedPermission[] = [];
  for (const action of actionsOf(revision)) {
    const decision = decisionFor(actions, action);
    if (decision?.allowed) permissions.push(action);
    else if (decision) removed.push({ action, reason: decision.reason });
  }
  return { permissions, removed };
}

/** Способ доставки MCP: поданный, иначе названный ревизией. Без разрешений доставлять нечего, и способ не назван. */
export function deliveryOf(revision: AgentProfileRevision, supplied: Delivery | undefined): Delivery | null {
  if (revision.mcp.grants.length === 0) return null;
  return supplied ?? (revision.delivery.mcp === "either" ? null : revision.delivery.mcp);
}

type Grant = PreflightFacts["mcp"]["grants"][number];
const STRICTNESS: Readonly<Record<Grant["mode"], number>> = { auto: 0, ask: 1, deny: 2 };

/**
 * Несколько записей об одном разрешении сходятся к строжайшей, порядок записей на исход не влияет: нездорова хоть
 * одна — нездорово разрешение, расхождение в привязке, инструменте или закреплении — тоже; режим — самый строгий.
 */
function strictest(records: readonly Grant[]): Grant | undefined {
  const [first] = records;
  if (!first) return undefined;
  const sound = records.every(
    (r) => r.healthy && r.binding_key === first.binding_key && r.tool === first.tool && r.schema_hash === first.schema_hash &&
      r.observed_schema_hash === r.schema_hash,
  );
  const mode = records.reduce<Grant["mode"]>((strict, r) => (STRICTNESS[r.mode] > STRICTNESS[strict] ? r.mode : strict), first.mode);
  return { ...first, healthy: sound, observed_schema_hash: sound ? first.schema_hash : null, mode };
}

/** Записи MCP по разрешениям ревизии; `undefined` на месте разрешения без записи. */
export const grantsOf = (revision: AgentProfileRevision, facts: PreflightFacts): (Grant | undefined)[] =>
  revision.mcp.grants.map((id) => strictest(facts.mcp.grants.filter((g) => g.grant === id)));

export interface RequestedParts {
  readonly revision: AgentProfileRevision;
  readonly facts: PreflightFacts;
  readonly skills: readonly RequestedSkill[];
  readonly permissions: readonly string[];
  readonly bundleHash: string;
}

export function assembleRequested({ revision, facts, skills, permissions, bundleHash }: RequestedParts): RequestedConfig {
  const { model, instructions, execution, isolation } = revision;
  const grants = grantsOf(revision, facts)
    .flatMap((g) => (g ? [{ binding_key: g.binding_key, tool: g.tool, schema_hash: g.schema_hash, mode: g.mode }] : []))
    .sort((a, b) => byText(a.binding_key, b.binding_key) || byText(a.tool, b.tool));
  return {
    model: { provider_id: model.provider_id, model_id: model.model_id, reasoning: model.reasoning_level ?? null, session_params: model.session_params },
    instructions: [...instructions.sections].sort((a, b) => a.order - b.order).map(({ id, origin, hash, order }) => ({ id, origin, hash, order })),
    skills,
    mcp: { delivery: deliveryOf(revision, facts.mcp.delivery), grants },
    permissions,
    enforcement_required: isolation.requires_enforced ? "enforced" : "advisory",
    context_bundle_hash: bundleHash,
    environment: {
      kind: execution.env_kind ?? null, workspace: execution.workspace, write_scope: execution.write_scope,
      network: execution.network, commands: sorted([...new Set(execution.commands)]), timeouts: execution.timeouts,
    },
  };
}

const unmeasured = <T>(): Observation<T> => ({ source: "none", confidence: "unverified", value: null });

/** Прочитанное из `source`; отсутствие ответа и `null` — `unverified`. */
function item<T>(source: string, confidence: Confidence, value: T | null | undefined): Observation<T> {
  if (value === undefined) return unmeasured<T>();
  return value === null ? { source, confidence: "unverified", value } : { source, confidence, value };
}

function threadItems(fact: ThreadFact | undefined): AppliedConfig["thread"] {
  return {
    model: item("threads.get", "observed", fact?.model),
    provider: item("threads.get", "observed", fact?.providerId),
    permission_mode: unmeasured(),
    environment: unmeasured(),
  };
}

const AMBIENT_NOTE = "Фон провайдера: не управляется и не отключается.";

export function buildApplied(observed: ObservedSources): AppliedConfig {
  const skills = readAnswer(z.array(VisibleSkillSchema), observed.visible_skills);
  const own = readAnswer(ContributionsSchema, observed.contributions);
  const ambient = readAnswer(z.array(z.string()), observed.ambient);
  const usage = readAnswer(z.record(z.string(), z.unknown()), observed.context_usage);
  const applied: AppliedConfig = {
    thread: threadItems(readAnswer(ThreadFactSchema, observed.thread)),
    context_usage: item("context_port", "observed", usage),
    visible_skills: item("skills.list", "observed", skills && [...skills].sort((a, b) => byText(a.id, b.id))),
    imperium_contributions: item("imperium", "own", own && { ...own, tools: sorted(own.tools), mcp_servers: sorted(own.mcp_servers) }),
    ambient: { unmanaged: true, note: AMBIENT_NOTE, ...item("provider", "observed", ambient && sorted(ambient)) },
  };
  if (observed.model_report === undefined) return applied;
  return { ...applied, model_report: item("model", "model_report", observed.model_report) };
}

function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const inner of Object.values(value)) freeze(inner);
    Object.freeze(value);
  }
  return value;
}

export interface SnapshotInput {
  readonly header: SnapshotHeader;
  readonly requested: RequestedConfig;
  readonly observed: ObservedSources;
  readonly registrations: Registrations;
}

/** Неизменяемый снимок: копия входов, поэтому позднее изменение профиля или ответов его не касается. */
export function buildSnapshot({ header, requested, observed, registrations }: SnapshotInput): EffectiveAgentConfig {
  const applied = buildApplied(observed);
  const isolation = readAnswer(IsolationSchema, observed.isolation);
  const whole: EffectiveAgentConfig = {
    ...header,
    requested,
    applied,
    diff: diffOf(requested, applied, registrations, observed.isolation),
    enforcement: enforcementOf(isolation),
    config_hash: configHash(requested, applied),
  };
  return freeze(JSON.parse(canonicalJson(whole)) as EffectiveAgentConfig);
}

/** R27-27: изменение профиля не перенастраивает идущее исполнение. */
export function changeActiveExecution(): { readonly applies: "next_session"; readonly reconfigured: 0 } {
  return { applies: "next_session", reconfigured: 0 };
}
