import { SPECIALIST_KIND, SPECIALIST_ROLE } from "../../domain/pipeline-specialist.ts";
// P6A-10b: операции `role.create`, `profile.create`, `profile.edit`, `profile.publish`. Порядок отказов — таблица карточки.
// Права берутся из строк базы и шаблона ведомства, перечень расширения считает сервер в своей транзакции: телу команды
// здесь не верят. Сборку и проверку ревизии даёт порт `organization` (его подаёт композиция).
import { z } from "zod";
import type { ModelCatalog } from "../../ports/roster.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { readMeta } from "../../storage/meta.ts";
import {
  insertProfile, insertRevision, insertRole, latestRevision, publishDraft, publishProfile, readProfile, readRevision, readRole, readSource,
  replaceDraft, roleKeyTaken, touchProfile, writeSource, type ProfileRow, type RevisionRow, type RevisionSource, type RoleRow,
} from "../../storage/profiles.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import { DEPARTMENTS } from "../permissions/templates.ts";
import { actionSubjects, isPermissionAction, PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import type { OperationContext, OperationHandler, OperationOutcome, PublishPayload } from "../registry.ts";
import { readCurrentEnvironment } from "../view/environment-read.ts";
import { reject, rejectTemporary } from "./codes.ts";
import { nonEmpty, parsePayload } from "./shared.ts";

interface Template {
  readonly base: readonly string[];
  readonly roleOnly?: readonly string[];
  readonly denied: readonly string[];
}

interface Assembly {
  readonly role: { readonly name: string; readonly permissions: readonly string[] };
  readonly tools: readonly string[];
  readonly hostId: string;
  readonly nodeId: string;
}

interface Meta {
  readonly id: string;
  readonly profile_id: string;
  readonly rev_no: number;
  readonly created_at: string;
  readonly created_by: string;
  readonly supersedes_rev: string | null;
}

type Model = { readonly provider_id: string; readonly model_id: string };

type Appraisal =
  | { readonly ok: false; readonly code: "revision_mismatch" }
  | { readonly ok: false; readonly code: "validation_failed"; readonly paths: readonly string[] }
  | {
    readonly ok: true; readonly widened: readonly string[];
    readonly publish: (approvalId: string | undefined) => { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly code: string };
  };

/** Функции `organization`, которыми пользуются операции (`application` соседние модули не импортирует). */
export interface RosterOrganization {
  outside(actions: readonly string[], template: Template, grantable: (action: string) => boolean): readonly string[];
  nameKey(name: string): string;
  rights(permissions: readonly string[], tools: readonly string[]): readonly string[];
  assemble(input: Assembly & { readonly model: Model; readonly meta: Meta }): { readonly content_hash: string | null };
  matches(stored: RevisionRow, source: Assembly & { readonly model: Model }): boolean;
  appraise(
    stored: RevisionRow, previous: RevisionRow | undefined, profile: { readonly profileId: string; readonly current: string | null },
    catalog: { readonly models: readonly string[]; readonly reasoning_levels: readonly string[]; readonly session_params: readonly string[]; readonly permission_actions: readonly string[] },
  ): Appraisal;
}

export interface RosterDeps {
  readonly organization: RosterOrganization;
  /** Шаблоны ведомств: права роли и ревизии не выходят за них. */
  readonly templates: Readonly<Record<string, Template>>;
  /** `status().boot_id`: host ревизии берётся только из записи среды этого запуска. */
  readonly bootId: string;
  /** Ячейка каталога моделей на время своей команды публикации. */
  readonly catalog: () => ModelCatalog | undefined;
}

const ROSTER_NAME_LIMIT = 80;
const name80 = z.string().trim().min(1).max(ROSTER_NAME_LIMIT);
const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;
const Model = z.strictObject({ provider_id: nonEmpty, model_id: nonEmpty });
/** Закрытый перечень инструментов исполнителя (D674). */
const Tools = z.array(z.enum(["result.report", "task.transition", "review.verify"])).refine(unique);
const RoleCreate = z.strictObject({ name: name80, department: z.enum(DEPARTMENTS), permissions: z.array(nonEmpty).min(1).refine(unique) });
const ProfileCreate = z.strictObject({ name: name80, role_id: nonEmpty, model: Model, tools: Tools, host_id: nonEmpty.optional() });
const ProfileEdit = z
  .strictObject({ profile_id: nonEmpty, role_id: nonEmpty.optional(), model: Model.optional(), tools: Tools.optional(), host_id: nonEmpty.optional() })
  .refine((body) => body.role_id !== undefined || body.model !== undefined || body.tools !== undefined || body.host_id !== undefined);

function parsed<S extends z.ZodType>(schema: S, ctx: OperationContext, rev: "forbidden" | "required"): z.output<S> {
  const payload = parsePayload(schema, ctx);
  requireRev(ctx, rev);
  return payload;
}

export function requireRev(ctx: OperationContext, rev: "forbidden" | "required"): void {
  if ((ctx.envelope.expected_rev === undefined) !== (rev === "forbidden")) reject("invalid_payload", { field: "expected_rev" });
  // Операции ролей и профилей действуют на весь узел: названная область — чужая.
  if (Object.values(ctx.envelope.scope).some((value) => value !== undefined)) reject("scope_mismatch");
}

const stamp = (ctx: OperationContext) => ({ at: ctx.now, by: ctx.actor.id });
const grantable = (action: string): boolean => isPermissionAction(action) && actionSubjects(action).includes("agent");

/** Имя видно владельцу и входит в ревизию: скрываемый текст возвращаем на исправление до записи. */
function displayName(ctx: OperationContext, name: string): string {
  cleanerOf(ctx.tx)?.guard(name);
  return name;
}

function requireRights(deps: RosterDeps, department: string, actions: readonly string[]): void {
  const template = deps.templates[department] ?? { base: [], denied: [] };
  const outside = deps.organization.outside(actions, template, grantable);
  if (outside.length > 0) reject("rights_outside_template", { actions_json: canonicalJson(outside) });
}

export function ownNodeOf(ctx: OperationContext): string {
  const meta = readMeta(ctx.tx);
  // Идентичность создаёт старт; без неё приложение не собирается — это ошибка программы, а не отказ.
  if (!meta.ok || meta.value === null) throw new Error("roster: meta не читается.");
  return meta.value.nodeId;
}

/** Host ревизии: только с записью среды собственного узла этого запуска; не назван — единственный такой. */
export function hostFor(deps: RosterDeps, ctx: OperationContext, nodeId: string, named: string | undefined): string {
  const current = (hostId: string): boolean => readCurrentEnvironment(ctx.tx, nodeId, deps.bootId, hostId) !== null;
  if (named !== undefined) return current(named) ? named : reject("host_unknown");
  const hosts = ctx.tx.all<{ host_id: string }>("SELECT host_id FROM host_environment WHERE node_id = ? ORDER BY host_id", [nodeId])
    .map((row) => row.host_id).filter(current);
  if (hosts.length > 1) reject("host_required");
  return hosts[0] ?? reject("host_unknown");
}

const roleRef = (ctx: OperationContext, id: string): RoleRow => readRole(ctx.tx, id) ?? reject("role_not_found");

function insertCheckedRole(deps: RosterDeps, ctx: OperationContext, body: z.infer<typeof RoleCreate>) {
  const { name, department, permissions } = body;
  const shown = displayName(ctx, name);
  const nameKey = deps.organization.nameKey(shown);
  if (roleKeyTaken(ctx.tx, nameKey)) reject("role_name_taken");
  requireRights(deps, department, permissions);
  const id = ctx.newId();
  insertRole(ctx.tx, { id, name: shown, nameKey, department, permissions }, stamp(ctx));
  return { id, name: shown, department, permissions };
}

function unusedCopyName(deps: RosterDeps, ctx: OperationContext, original: string): string {
  for (let number = 1; ; number += 1) {
    const tail = number === 1 ? " — копия" : " — копия " + number;
    const prefix = original.slice(0, ROSTER_NAME_LIMIT - tail.length).replace(/\p{Cs}$/u, "").trimEnd();
    const name = prefix + tail;
    if (!roleKeyTaken(ctx.tx, deps.organization.nameKey(name))) return name;
  }
}

export function copyRoleIdentity(deps: RosterDeps, ctx: OperationContext, sourceId: string, builtin: boolean) {
  const source = roleRef(ctx, sourceId);
  const template = deps.templates[source.department] ?? { base: [], denied: [] };
  // Именные права встроенных ролей остаются у исходной роли.
  const denied = new Set(deps.organization.outside(source.permissions, builtin ? { base: template.base, denied: template.denied } : template, grantable));
  const permissions = source.permissions.filter((permission) => !denied.has(permission));
  const data = RoleCreate.safeParse({ name: unusedCopyName(deps, ctx, source.name), department: source.department, permissions });
  if (!data.success) return reject("invalid_payload", { field: "permissions" });
  return insertCheckedRole(deps, ctx, data.data);
}

export function roleCreate(deps: RosterDeps): OperationHandler {
  return (ctx) => {
    const { id, department, permissions } = insertCheckedRole(deps, ctx, parsed(RoleCreate, ctx, "forbidden"));
    return { entityRefs: [{ type: "agent_role", id, rev: 1 }], newRev: 1, payload: { role_id: id, department, permissions } };
  };
}

interface Draft {
  readonly profileId: string;
  readonly meta: Meta;
  readonly role: RoleRow;
  readonly model: Model;
  readonly tools: readonly string[];
  readonly hostId: string;
}

/** Тело черновика из источника и его строки: та же сборка, с которой сверится публикация. */
function assembled(deps: RosterDeps, ctx: OperationContext, draft: Draft) {
  const body = deps.organization.assemble({
    role: draft.role, tools: draft.tools, hostId: draft.hostId, nodeId: ownNodeOf(ctx), model: draft.model, meta: draft.meta,
  });
  const source: RevisionSource = { revisionId: draft.meta.id, roleId: draft.role.id, tools: draft.tools, hostId: draft.hostId, model: draft.model };
  return { body, hash: body.content_hash!, source };
}

function writeNewRevision(deps: RosterDeps, ctx: OperationContext, draft: Draft): void {
  const { body, hash, source } = assembled(deps, ctx, draft);
  const { id, rev_no, supersedes_rev } = draft.meta;
  insertRevision(ctx.tx, { id, profile_id: draft.profileId, rev_no, content_hash: hash, supersedes_rev, body }, stamp(ctx));
  writeSource(ctx.tx, source, stamp(ctx));
}

const metaOf = (ctx: OperationContext, profileId: string, id: string, revNo: number, supersedes: string | null): Meta => ({
  id, profile_id: profileId, rev_no: revNo, supersedes_rev: supersedes, created_at: new Date(ctx.now).toISOString(), created_by: ctx.actor.id,
});

const revisionOutcome = (profileId: string, profileRev: number, revisionId: string, revNo: number): OperationOutcome => ({
  entityRefs: [{ type: "agent_profile", id: profileId, rev: profileRev }, { type: "agent_profile_revision", id: revisionId, rev: revNo }],
  newRev: profileRev, payload: { profile_id: profileId, revision_id: revisionId },
});

export function profileCreate(deps: RosterDeps): OperationHandler {
  return (ctx) => {
    const payload = parsed(ProfileCreate, ctx, "forbidden");
    const role = roleRef(ctx, payload.role_id);
    const hostId = hostFor(deps, ctx, ownNodeOf(ctx), payload.host_id);
    requireRights(deps, role.department, deps.organization.rights(role.permissions, payload.tools));
    const profileId = ctx.newId();
    const revisionId = ctx.newId();
    const slug = `p-${sha256Hex(profileId).slice(0, 16)}`;
    const kind = role.id === SPECIALIST_ROLE.id ? SPECIALIST_KIND : undefined;
    insertProfile(ctx.tx, { id: profileId, name: displayName(ctx, payload.name), slug, department: role.department, ...(kind ? { kind } : {}) }, stamp(ctx));
    writeNewRevision(deps, ctx, { profileId, role, model: payload.model, tools: payload.tools, hostId, meta: metaOf(ctx, profileId, revisionId, 1, null) });
    return revisionOutcome(profileId, 1, revisionId, 1);
  };
}

function liveProfile(ctx: OperationContext, id: string): ProfileRow {
  const profile = readProfile(ctx.tx, id) ?? reject("profile_not_found");
  if (profile.archived) reject("profile_archived");
  ctx.checkRev(profile.rev);
  return profile;
}

type EditPayload = z.output<typeof ProfileEdit>;

/** Из чего собрана текущая ревизия; без строки источника роль не угадывается. */
function inherited(ctx: OperationContext, latest: RevisionRow | undefined) {
  const source = latest === undefined ? undefined : readSource(ctx.tx, latest.id);
  if (source === undefined) return {};
  return { role: roleRef(ctx, source.roleId), model: source.model, tools: source.tools, hostId: source.hostId };
}

/** Названная роль; ведомство профиля она не меняет. */
function namedRole(ctx: OperationContext, roleId: string | undefined, department: string): RoleRow | undefined {
  if (roleId === undefined) return undefined;
  const role = roleRef(ctx, roleId);
  return role.department === department ? role : reject("department_change_denied");
}

/** Что команда называет, то новое; остальное остаётся от текущей ревизии. */
function carried(ctx: OperationContext, payload: EditPayload, profile: ProfileRow, latest: RevisionRow | undefined) {
  const named = namedRole(ctx, payload.role_id, profile.department);
  const kept = inherited(ctx, latest);
  const role = named ?? kept.role;
  const model = payload.model ?? kept.model;
  const tools = payload.tools ?? kept.tools;
  if (role === undefined || model === undefined || tools === undefined) return reject("source_required");
  return { role, model, tools, hostId: payload.host_id ?? kept.hostId };
}

/** Черновик правится на месте; за опубликованной ревизией появляется новая, ссылающаяся на неё. */
function rewrite(deps: RosterDeps, ctx: OperationContext, latest: RevisionRow, draft: Omit<Draft, "meta">): Meta {
  if (latest.state !== "draft") {
    const meta = metaOf(ctx, draft.profileId, ctx.newId(), latest.rev_no + 1, latest.id);
    writeNewRevision(deps, ctx, { ...draft, meta });
    return meta;
  }
  const meta = metaOf(ctx, draft.profileId, latest.id, latest.rev_no, latest.supersedes_rev);
  const { body, hash, source } = assembled(deps, ctx, { ...draft, meta });
  const to = { id: latest.id, profileId: draft.profileId, fromHash: latest.content_hash, hash, body };
  if (!replaceDraft(ctx.tx, to, stamp(ctx))) throw new Error("roster: черновик изменён в этой же единице.");
  writeSource(ctx.tx, source, stamp(ctx));
  return meta;
}

export function profileEdit(deps: RosterDeps): OperationHandler {
  return (ctx) => {
    const payload = parsed(ProfileEdit, ctx, "required");
    if (payload.role_id !== undefined) roleRef(ctx, payload.role_id);
    const profile = liveProfile(ctx, payload.profile_id);
    const latest = latestRevision(ctx.tx, profile.id);
    const kept = carried(ctx, payload, profile, latest);
    const hostId = hostFor(deps, ctx, ownNodeOf(ctx), kept.hostId);
    requireRights(deps, profile.department, deps.organization.rights(kept.role.permissions, kept.tools));
    const draft = { profileId: profile.id, role: kept.role, model: kept.model, tools: kept.tools, hostId };
    let meta: Meta;
    if (latest === undefined) {
      meta = metaOf(ctx, profile.id, ctx.newId(), 1, null);
      writeNewRevision(deps, ctx, { ...draft, meta });
    } else meta = rewrite(deps, ctx, latest, draft);
    if (!touchProfile(ctx.tx, { id: profile.id, fromRev: profile.rev }, stamp(ctx))) throw new Error("roster: ревизия профиля изменилась в этой же единице.");
    return revisionOutcome(profile.id, profile.rev + 1, meta.id, meta.rev_no);
  };
}

/** Что прошло проверки таблицы и ждёт права по факту и записи. */
export interface PublishPlan {
  readonly profile: ProfileRow;
  readonly revision: RevisionRow;
  readonly appraisal: Extract<Appraisal, { ok: true }>;
}

/** Черновик этого профиля, продолжающий действующую ревизию; она же — база расширения. */
function publishable(ctx: OperationContext, profile: ProfileRow, revision: RevisionRow | undefined) {
  if (revision === undefined || revision.profile_id !== profile.id || revision.state !== "draft") return reject("revision_not_draft");
  if (profile.current_published_rev === null) {
    return revision.rev_no === 1 && revision.supersedes_rev === null ? { revision, previous: undefined } : reject("revision_not_draft");
  }
  const previous = readRevision(ctx.tx, profile.current_published_rev);
  const follows = previous !== undefined && revision.supersedes_rev === previous.id && revision.rev_no === previous.rev_no + 1;
  return follows ? { revision, previous } : reject("revision_not_draft");
}

/** Строки 12–13: каталога нет или провайдер промолчал — повторить позже; иначе модели на узле нет. */
function requireModel(catalog: ModelCatalog | undefined, model: Model): readonly string[] {
  if (catalog === undefined || catalog.unreadable.includes(model.provider_id)) return rejectTemporary("catalog_unavailable");
  const keys = catalog.models.map((choice) => `${choice.providerId}:${choice.modelId}`);
  return keys.includes(`${model.provider_id}:${model.model_id}`) ? keys : reject("model_unavailable");
}

function appraised(deps: RosterDeps, ctx: OperationContext, profile: ProfileRow, revision: RevisionRow | undefined, role: RoleRow | undefined, source: RevisionSource | undefined) {
  const draft = publishable(ctx, profile, revision);
  if (role === undefined || source === undefined) return reject("revision_mismatch");
  const expected = { role, model: source.model, tools: source.tools, hostId: source.hostId, nodeId: ownNodeOf(ctx) };
  if (!deps.organization.matches(draft.revision, expected)) reject("revision_mismatch");
  // Совпадение со сборкой доказывает форму тела.
  const models = requireModel(deps.catalog(), (draft.revision.body as { model: Model }).model);
  const appraisal = deps.organization.appraise(
    draft.revision, draft.previous, { profileId: profile.id, current: profile.current_published_rev },
    { models, reasoning_levels: [], session_params: [], permission_actions: PERMISSION_ACTIONS },
  );
  if (appraisal.ok) return { revision: draft.revision, appraisal };
  return appraisal.code === "validation_failed" ? reject("validation_failed", { paths_json: canonicalJson(appraisal.paths) }) : reject("revision_mismatch");
}

/** Строки 15–16: перечень считает сервер; подтверждение обязано совпасть с ним и с хэшем ревизии. */
function requireGrant(grant: PublishPayload["grant"], contentHash: string, widened: readonly string[]): void {
  if (grant === undefined) {
    if (widened.length > 0) reject("grant_expand_required", { content_hash: contentHash, widened_json: canonicalJson(widened) });
    return;
  }
  const same = unique(grant.widened) && canonicalJson([...grant.widened].sort()) === canonicalJson([...widened].sort());
  if (grant.content_hash !== contentHash || !same) reject("grant_mismatch");
}

export function publishCheck(deps: RosterDeps) {
  return (ctx: OperationContext, payload: PublishPayload): PublishPlan => {
    requireRev(ctx, "required");
    const profile = liveProfile(ctx, payload.profile_id);
    const revision = readRevision(ctx.tx, payload.revision_id);
    const source = revision === undefined ? undefined : readSource(ctx.tx, revision.id);
    const role = source === undefined ? undefined : readRole(ctx.tx, source.roleId);
    if (role !== undefined) requireRights(deps, profile.department, deps.organization.rights(role.permissions, source!.tools));
    const found = appraised(deps, ctx, profile, revision, role, source);
    requireGrant(payload.grant, found.revision.content_hash, found.appraisal.widened);
    return { profile, ...found };
  };
}

/** Записи публикации: черновик и профиль меняются по одной строке, иначе откат. */
export function publishApply(ctx: OperationContext, { profile, revision, appraisal }: PublishPlan): OperationOutcome {
  const done = appraisal.publish(appraisal.widened.length > 0 ? ctx.envelope.command_id : undefined);
  if (!done.ok) throw new Error(`roster: публикация отклонена после проверок: ${done.code}`);
  const draft = { id: revision.id, profileId: profile.id, hash: revision.content_hash, body: done.body };
  const pointer = { id: profile.id, fromRev: profile.rev, fromPublished: profile.current_published_rev, revisionId: revision.id };
  if (!publishDraft(ctx.tx, draft, stamp(ctx)) || !publishProfile(ctx.tx, pointer, stamp(ctx))) throw new Error("roster: строка публикации изменилась.");
  return {
    ...revisionOutcome(profile.id, profile.rev + 1, revision.id, revision.rev_no),
    payload: { profile_id: profile.id, revision_id: revision.id, content_hash: revision.content_hash, widened: appraisal.widened },
  };
}
