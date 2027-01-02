import { appendEvent } from "../../storage/journal.ts";
import { SPECIALIST_ROLE } from "../../domain/pipeline-specialist.ts";
import { specialistProfile } from "../../storage/pipeline-specialist.ts";
import { tryOptionalWrite } from "../../storage/unit-of-work.ts";
// К6 (T1575), стык 12 contract.md: профили пар «роль, модель» версии заявки публикует команда владельца «Отдать в работу»
// и «Продолжить» — внутри своей единицы работы и от имени своего автора. Автоматизации это не дано: при пуске готовый
// профиль только подбирается. Пары называет вызывающий: версию конвейера этот модуль не читает.
import { allowsExecutor } from "../../domain/executor-providers.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import { BUILTIN_ROLE_AUTHOR, readRole, readSource, type ProfileRow } from "../../storage/profiles.ts";
import { OperationError } from "../errors.ts";
import type { OperationContext, PublishPayload } from "../registry.ts";
import { launchAttestedProviders } from "../team/team-limits.ts";
import { reject, rejectTemporary } from "./codes.ts";
import { hostFor, ownNodeOf, profileCreate, publishApply, publishCheck, type PublishPlan, type RosterDeps } from "./roster.ts";

export interface RolePair {
  /** `agent_role.id`. */
  readonly role: string;
  readonly model: { readonly provider_id: string; readonly model_id: string };
}

export type RunUsingPair = (reader: SqlReader, pair: RolePair) => string | undefined;

/** Инструменты исполнителя конвейера: отчёт и сдача своей карточки. */
const TOOLS = ["result.report", "task.transition"] as const;
const NAME_LIMIT = 80;

/** Опубликованная ревизия действующего профиля этой роли на этой модели и машине; первая по порядку создания. */
export function readPipelineProfile(reader: SqlReader, pair: RolePair, hostId: string, exceptProfile: string | null = null): string | undefined {
  if (pair.role === SPECIALIST_ROLE.id) return specialistProfile(reader, hostId, pair.model.provider_id, pair.model.model_id, exceptProfile);
  return reader.get<{ id: string }>(
    "SELECT r.id FROM agent_profile p JOIN agent_profile_revision r ON r.id = p.current_published_rev AND r.profile_id = p.id AND r.state = 'published' " +
      "JOIN agent_profile_revision_source s ON s.revision_id = r.id " +
      "WHERE p.archived = 0 AND s.role_id = ? AND s.provider_id = ? AND s.model_id = ? AND s.host_id = ? AND s.tools_json = ? AND p.id IS NOT ? " +
      "ORDER BY p.rowid LIMIT 1",
    [pair.role, pair.model.provider_id, pair.model.model_id, hostId, canonicalJson(TOOLS), exceptProfile],
  )?.id;
}

/** Оставляем готовую замену для незаконченной заявки или встроенной роли. */
export function requiredPipelineProfile(reader: SqlReader, profile: ProfileRow, runUsingPair: RunUsingPair): { campaign?: string } | undefined {
  const source = profile.current_published_rev === null ? undefined : readSource(reader, profile.current_published_rev);
  if (source === undefined || canonicalJson(source.tools) !== canonicalJson(TOOLS)) return undefined;
  const pair = { role: source.roleId, model: source.model };
  if (readPipelineProfile(reader, pair, source.hostId, profile.id) !== undefined) return undefined;
  const campaign = runUsingPair(reader, pair);
  if (campaign !== undefined) return { campaign };
  const role = reader.get("SELECT 1 FROM agent_role WHERE id = ? AND created_by = ?", [source.roleId, BUILTIN_ROLE_AUTHOR]);
  return role === undefined ? undefined : {};
}

/**
 * Та же единица работы с телом вложенной операции. Операции профилей действуют на весь узел, поэтому без области; ревизию
 * своей цели внешняя команда сверяет сама.
 */
const nested = (ctx: OperationContext, payload: unknown, expected_rev: number | undefined): OperationContext => {
  const { expected_rev: _outer, ...envelope } = ctx.envelope;
  return { ...ctx, envelope: { ...envelope, scope: {}, payload, ...(expected_rev === undefined ? {} : { expected_rev }) }, checkRev: () => undefined };
};

/** Расширение прав первой ревизии подтверждает сама команда владельца: перечень и хэш считает сервер (строки 15–16). */
function planned(deps: RosterDeps, ctx: OperationContext, payload: PublishPayload): PublishPlan {
  const check = publishCheck(deps);
  try {
    return check(ctx, payload);
  } catch (error) {
    if (!(error instanceof OperationError) || error.body.code !== "grant_expand_required") throw error;
    const { content_hash, widened_json } = error.body.params as { content_hash: string; widened_json: string };
    return check(ctx, { ...payload, grant: { content_hash, widened: JSON.parse(widened_json) as string[] } });
  }
}

/** Машина профилей: названная либо единственная с записью среды этого запуска; не определена — `undefined`. */
function machine(deps: RosterDeps, ctx: OperationContext, named: string | undefined): string | undefined {
  try {
    return hostFor(deps, ctx, ownNodeOf(ctx), named);
  } catch (error) {
    if (error instanceof OperationError) return undefined;
    throw error;
  }
}

/** Проверяем актуальный допуск и каталог также для пар с готовым профилем. */
function unavailablePair(ctx: OperationContext, deps: RosterDeps, pairs: readonly RolePair[]): RolePair | undefined {
  const catalog = deps.catalog();
  if (catalog === undefined) return rejectTemporary("catalog_unavailable");
  const allowed = launchAttestedProviders(ctx.tx);
  for (const pair of pairs) {
    const { provider_id: provider, model_id: model } = pair.model;
    if (!allowsExecutor(provider, allowed)) reject("executor_not_attested", { provider, list_empty: allowed.length === 0 });
    if (catalog.unreadable.includes(provider)) return rejectTemporary("catalog_unavailable");
    const known = catalog.models.some(({ providerId, modelId }) => providerId === provider && modelId === model);
    if (!known || readRole(ctx.tx, pair.role) === undefined) return pair;
  }
  return undefined;
}

/**
 * Публикует недостающие профили пар. `null` — все есть; иначе пара, для которой профиль сделать нельзя (нет роли, модели нет
 * в каталоге, машина не определена): команда отказывает `profile_unavailable`, ничего не записано. Каталог не прочитан —
 * временный отказ.
 */
export function publishMissingProfiles(ctx: OperationContext, deps: RosterDeps, pairs: readonly RolePair[], hostId?: string): RolePair | null {
  const [first] = pairs;
  if (first === undefined) return null;
  const unavailable = unavailablePair(ctx, deps, pairs);
  if (unavailable !== undefined) return unavailable;
  const host = machine(deps, ctx, hostId);
  if (host === undefined) return first;
  const missing = [...new Map(pairs.map((pair) => [canonicalJson([pair.role, pair.model.provider_id, pair.model.model_id]), pair])).values()]
    .filter((pair) => readPipelineProfile(ctx.tx, pair, host) === undefined);
  for (const { role, model } of missing) {
    const name = `${readRole(ctx.tx, role)!.name} · ${model.model_id}`.slice(0, NAME_LIMIT);
    const created = profileCreate(deps)(nested(ctx, { name, role_id: role, model, tools: [...TOOLS], host_id: host }, undefined));
    const { profile_id, revision_id } = created.payload as { profile_id: string; revision_id: string };
    const publishing = nested(ctx, { profile_id, revision_id }, 1);
    publishApply(publishing, planned(deps, publishing, { profile_id, revision_id }));
  }
  return null;
}

/** Для явной замены модели профиль публикуется командой владельца на машине прежнего назначения. */
export function publishPipelineProfile(ctx: OperationContext, deps: RosterDeps, pair: RolePair, hostId: string): string | undefined {
  const absent = publishMissingProfiles(ctx, deps, [pair], hostId);
  return absent === null ? readPipelineProfile(ctx.tx, pair, hostId) : undefined;
}

/** Команда владельца готовит запасную пару. Её отказ откатывается отдельно от обязательных профилей. */
function prepareSpecialists(ctx: OperationContext, deps: RosterDeps, models: readonly RolePair["model"][], hostId?: string): void {
  if (ctx.actor.kind !== "user" || models.length === 0) return;
  const ready = tryOptionalWrite(ctx.tx, () => {
    const pairs = models.map((model) => ({ role: SPECIALIST_ROLE.id, model }));
    if (publishMissingProfiles(ctx, deps, pairs, hostId) !== null) throw new Error("Профиль специалиста не подготовлен");
  });
  if (!ready) tryOptionalWrite(ctx.tx, () => appendEvent(ctx.tx, {
    id: ctx.newId(), originNodeId: ownNodeOf(ctx), sourceTs: ctx.now, receivedTs: ctx.now, confidence: "observed",
    actor: { ...ctx.actor }, action: "pipeline.specialist_profile_unavailable", result: "profile_unavailable",
    correlationId: ctx.envelope.correlation_id, entityRefs: [], payload: { role: SPECIALIST_ROLE.id },
  }));
}

export function publishProfilesForRun(ctx: OperationContext, deps: RosterDeps, required: readonly RolePair[], specialists: readonly RolePair["model"][], live?: RolePair): RolePair | null {
  const missing = publishMissingProfiles(ctx, deps, required);
  if (missing === null) {
    prepareSpecialists(ctx, deps, specialists);
    if (live && ctx.actor.kind === "user") tryOptionalWrite(ctx.tx, () => {
      if (publishMissingProfiles(ctx, deps, [live]) !== null) throw new Error("Профиль приёмщика не подготовлен");
    });
  }
  return missing;
}

export function publishProfileForModelRetry(ctx: OperationContext, deps: RosterDeps, pair: RolePair, hostId: string): string | undefined {
  const profile = publishPipelineProfile(ctx, deps, pair, hostId);
  if (profile !== undefined) prepareSpecialists(ctx, deps, [pair.model], hostId);
  return profile;
}
