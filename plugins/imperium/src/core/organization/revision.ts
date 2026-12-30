// `AgentProfileRevision` (agent-profiles/schema.md §1–§2): версия профиля. Публикация проверяет связь с предыдущей
// ревизией, права и модель. Любое расширение прав относительно уже разрешённого публикуется только при решении владельца,
// привязанном к этой ревизии (id и хеш содержимого). Сомнение — отказ (ADR-0006 §5).
import { z } from "zod";
import { ref } from "../domain/vocab.ts";
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import { isReleased, markReleased, pinRevision, REVISION_STATES, transitionRevision, type RevisionPin, type RevisionState } from "./lifecycle.ts";
import { ModelPolicySchema, type ModelPolicy, type NodeModelCatalog, validateModelPolicy } from "./model-policy.ts";
import { type AgentProfile, type Issue, type OrgResult, issuesFromZod, orgFail, orgOk } from "./profile.ts";

export { pinRevision };
export type { RevisionPin };

/** Копия данных ревизии: ревизия — чистый JSON (без Date, Map и функций), поэтому копирование через JSON точно. */
const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const RoleSchema = z
  .object({
    purpose: ref,
    duties: z.array(ref).min(1, { message: "Нужна хотя бы одна обязанность." }),
    independence: z.object({ cannot_accept_own_work: z.literal(true), reviewer_of: z.array(ref) }).strict(),
    teams: z.array(ref),
    project_scope: z.discriminatedUnion("mode", [
      z.object({ mode: z.literal("all") }).strict(),
      z.object({ mode: z.literal("listed"), project_ids: z.array(ref).min(1, { message: "Список проектов пуст." }) }).strict(),
    ]),
  })
  .strict();

const OriginSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("own") }).strict(),
  z.object({ kind: z.literal("inherited"), from: z.enum(["organization", "project", "role"]), hash: ref }).strict(),
]);

const SectionSchema = z
  .object({ id: ref, title: ref, text: z.string(), order: z.number().int(), origin: OriginSchema, hash: ref })
  .strict();

const InstructionsSchema = z
  .object({
    language: z.literal("ru-RU"),
    sections: z.array(SectionSchema),
    templates: z.object({ assignment: ref, result: ref, handoff: ref, report: ref, review: ref }).strict(),
    constraints: z.array(ref),
  })
  .strict();

const KnowledgeSchema = z
  .object({
    scopes: z.array(z.object({ kind: z.enum(["project", "org", "profile"]), ref }).strict()),
    limits: z.object({ addressable_read_bytes: z.number().int().positive(), brief_chars: z.number().int().positive() }).strict(),
    inherit_other_project_history: z.literal(false),
  })
  .strict();

/** Путь записи — относительный, внутри проекта: без абсолютного пути, без `~` и без выхода через `..`. */
const WriteScopeEntry = z.string().refine(
  (p) => p.length > 0 && !p.startsWith("/") && !p.includes("\\") && !p.split("/").some((s) => s === ".." || s === "~"),
  { message: "Путь записи должен быть относительным и не выходить за проект." },
);

/** Запись allowlist, означающая «любой хост», — это сеть «всё» без политики. */
const AllowedHost = ref.refine((host) => !["*", "0.0.0.0/0", "::/0"].includes(host.trim()), {
  message: "Сеть «всё» задаётся режимом all с политикой, а не записью allowlist.",
});

const NetworkSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }).strict(),
  z.object({ mode: z.literal("allowlist"), hosts: z.array(AllowedHost).min(1, { message: "Список хостов пуст." }) }).strict(),
  // Сеть «всё» допустима только при ссылке на политику.
  z.object({ mode: z.literal("all"), policy_ref: ref }).strict(),
]);

const ExecutionSchema = z
  .object({
    allowed_nodes: z.array(ref).min(1, { message: "Нужен хотя бы один узел." }),
    hosts: z.array(ref),
    /** Словарь значений schema.md §2 не задаёт: любое изменение считается изменением прав. */
    env_kind: ref.optional(),
    workspace: z.enum(["worktree", "project_checkout", "temp"]),
    write_scope: z.array(WriteScopeEntry),
    network: NetworkSchema,
    commands: z.array(ref),
    timeouts: z.object({ per_call_ms: z.number().int().positive(), per_attempt_ms: z.number().int().positive() }).strict(),
    parallelism: z.object({ per_profile: z.number().int().min(1), per_campaign: z.number().int().min(1) }).strict(),
  })
  .strict();

const AuthoritySchema = z
  .object({
    permissions: z.array(z.object({ action: ref }).strict()),
    delegation: z.object({ max_depth: z.number().int().nonnegative(), max_children: z.number().int().nonnegative(), create_tasks: z.boolean() }).strict(),
    accept_ops: z.array(ref),
    change_requirements: z.enum(["forbid", "propose", "apply"]),
    approvals: z.array(ref),
    budget: z
      .object({ tokens: z.number().int().positive().optional(), cost: z.number().positive().optional(), wall_ms: z.number().int().positive() })
      .strict(),
    stop_rules: z.array(z.object({ id: ref, when: ref }).strict()).min(1, { message: "Нужно хотя бы одно правило остановки." }),
  })
  .strict();

/** Ревизия целиком. Состояние и хеш заполняют функции жизненного цикла; ввод их не задаёт. */
export const AgentProfileRevisionSchema = z
  .object({
    id: ref,
    profile_id: ref,
    rev_no: z.number().int().positive(),
    state: z.enum(REVISION_STATES),
    content_hash: ref.nullable(),
    created_at: ref,
    created_by: ref,
    supersedes_rev: ref.nullable(),
    role: RoleSchema,
    model: ModelPolicySchema,
    instructions: InstructionsSchema,
    skills: z.array(ref),
    mcp: z.object({ grants: z.array(ref) }).strict(),
    knowledge: KnowledgeSchema,
    execution: ExecutionSchema,
    authority: AuthoritySchema,
    isolation: z.object({ requires_enforced: z.boolean(), profile: z.enum(["advisory", "enforced"]) }).strict(),
    delivery: z.object({ mcp: z.enum(["native_gateway", "proxy_tools", "either"]) }).strict(),
  })
  .strict();
export type AgentProfileRevision = z.infer<typeof AgentProfileRevisionSchema>;

/**
 * Решение владельца на расширение прав. Привязано к конкретной ревизии: `revision_id` и `content_hash` должны совпасть
 * с публикуемой ревизией. Подлинность решения проверяет application (P3B-03); здесь — только привязка и флаг.
 */
export interface GrantApproval {
  readonly id: string;
  readonly verified: boolean;
  readonly revision_id: string;
  readonly content_hash: string;
}

/** Проверена ли публикуемая ревизия: решение владельца, привязанное к её id и текущему содержимому. */
const isApprovedFor = (approval: GrantApproval | undefined, rev: AgentProfileRevision): boolean =>
  approval !== undefined &&
  approval.verified === true &&
  approval.id.trim() !== "" &&
  approval.revision_id === rev.id &&
  approval.content_hash === contentHash(rev);

/** Связь с предыдущей ревизией и целостность: сохранённый хеш обязан сходиться с пересчитанным по телу. */
function linkIssues(value: AgentProfileRevision): Issue[] {
  const issues: Issue[] = [];
  const invalid = (path: string, message: string) => issues.push({ path, code: "invalid", message });
  if (value.state !== "draft") invalid("state", "На проверку принимается только черновик.");
  if (value.rev_no === 1 && value.supersedes_rev !== null) invalid("supersedes_rev", "Первая ревизия никого не заменяет.");
  if (value.rev_no > 1 && value.supersedes_rev === null) invalid("supersedes_rev", "Ревизия после первой должна ссылаться на предыдущую.");
  if (value.content_hash !== null && value.content_hash !== contentHash(value)) invalid("content_hash", "Тело черновика не сходится с сохранённым хешем.");
  return issues;
}

/** Результат разбора и проверки сырой ревизии: значение, если схема прошла, и все найденные ошибки. */
function checkRevision(raw: Record<string, unknown>, catalog: NodeModelCatalog): { value?: AgentProfileRevision; issues: Issue[] } {
  const parsed = AgentProfileRevisionSchema.safeParse(raw);
  if (!parsed.success) return { issues: issuesFromZod(parsed.error) };
  const value = parsed.data;
  const issues = linkIssues(value);
  issues.push(...validateModelPolicy(value.model as ModelPolicy, catalog).map((i) => ({ ...i, path: `model.${i.path}` })));
  value.authority.permissions.forEach((p, i) => {
    if (!catalog.permission_actions.includes(p.action)) {
      issues.push({ path: `authority.permissions.${i}.action`, code: "unknown_action", message: "Действие вне словаря прав." });
    }
  });
  return { value, issues };
}

/** Черновик: сохраняется всегда, даже с ошибками. Никогда не объявляется проверенным (`verified: false`). */
export interface DraftSaved {
  readonly draft_saved: true;
  readonly state: "draft";
  readonly verified: false;
  readonly issues: readonly Issue[];
  readonly draft: Record<string, unknown>;
}

/** Копия ревизии в состоянии `draft` с пересчитанным хешем: так хеш пишется при каждом сохранении. */
function asDraft(record: Record<string, unknown>): Record<string, unknown> {
  const draft = cloneJson({ ...record, state: "draft" });
  return { ...draft, content_hash: contentHash(draft as unknown as AgentProfileRevision) };
}

export function saveDraft(raw: Record<string, unknown>, catalog: NodeModelCatalog): DraftSaved {
  return {
    draft_saved: true,
    state: "draft",
    verified: false,
    // Хеш прежнего сохранения после правки не сходится по построению: он пересчитывается, а не проверяется.
    issues: checkRevision({ ...raw, content_hash: null }, catalog).issues,
    draft: asDraft(raw),
  };
}

/** Замораживает объект рекурсивно: опубликованная и проверенная ревизия не меняется ни по ссылкам, ни во вложенных массивах. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/**
 * Объекты, которые создала проверка. Состояние `validated` выставляет только `validateDraft`, а объект заморожен:
 * собранный вручную или скопированный в публикацию не попадает.
 */
const verified = new WeakSet<object>();

/** Проверка черновика: схема, модель, словарь прав, состояние, хеш. Успех переводит ревизию в `validated` (не публикует). */
export function validateDraft(raw: Record<string, unknown>, catalog: NodeModelCatalog): OrgResult<AgentProfileRevision> {
  const { value, issues } = checkRevision(raw, catalog);
  if (!value || issues.length > 0) return orgFail("validation_failed", "Ревизия не прошла проверку.", { issues });
  const validated = deepFreeze(cloneJson({ ...value, state: "validated" as const, content_hash: contentHash(value) }));
  verified.add(validated);
  return orgOk(validated);
}

/** Права как множества токенов и явные списки, которые сравниваются отдельно. Каждый вид — своим префиксом. */
interface RightsView {
  readonly tokens: ReadonlySet<string>;
  /** Ограничения (`согласования`, `ограничения инструкций`, `env_kind`): их снятие расширяет права. */
  readonly guards: ReadonlySet<string>;
  readonly stopRules: readonly { readonly id: string; readonly key: string }[];
  readonly limits: Readonly<Record<string, number | undefined>>;
}

const prefixed = (prefix: string, values: readonly string[]): string[] => values.map((v) => `${prefix}${v}`);

function actionTokens(rev: AgentProfileRevision): string[] {
  const { execution, authority, knowledge } = rev;
  return [
    ...prefixed("permission:", authority.permissions.map((p) => p.action)),
    ...prefixed("skill:", rev.skills),
    ...prefixed("mcp:", rev.mcp.grants),
    ...prefixed("accept:", authority.accept_ops),
    ...prefixed("node:", execution.allowed_nodes),
    ...prefixed("command:", execution.commands),
    ...prefixed("write:", execution.write_scope),
    ...knowledge.scopes.map((s) => `knowledge:${s.kind}:${s.ref}`),
  ];
}

function roleTokens({ role, authority }: AgentProfileRevision): string[] {
  const scope = role.project_scope;
  return [
    ...prefixed("project:", scope.mode === "all" ? ["*"] : scope.project_ids),
    ...prefixed("team:", role.teams),
    ...prefixed("reviewer_of:", role.independence.reviewer_of),
    ...(authority.delegation.create_tasks ? ["flag:create_tasks"] : []),
    `change_requirements:${authority.change_requirements}`,
  ];
}

function modelTokens({ model }: AgentProfileRevision): string[] {
  return [
    ...[model, ...model.fallbacks].map((m) => `model:${m.provider_id}:${m.model_id}`),
    `model.reasoning:${model.reasoning_level ?? "default"}`,
    `model.session:${canonicalJson(model.session_params)}`,
    ...(model.dev_policy ? [`model.dev_policy:${model.dev_policy}`] : []),
  ];
}

function networkTokens(network: AgentProfileRevision["execution"]["network"]): string[] {
  if (network.mode === "allowlist") return prefixed("net:", network.hosts);
  return network.mode === "all" ? ["net:*", `net.policy:${network.policy_ref}`] : [];
}

function environmentTokens({ execution, isolation, delivery }: AgentProfileRevision): string[] {
  return [
    // Что значит пустой список хостов, схема не говорит: переход в него и из него требует решения.
    ...(execution.hosts.length === 0 ? ["hosts:empty"] : prefixed("host:", execution.hosts)),
    ...(execution.env_kind ? [`env:${execution.env_kind}`] : []),
    ...networkTokens(execution.network),
    `workspace:${execution.workspace}`,
    `isolation:profile:${isolation.profile}`,
    `isolation:requires_enforced:${isolation.requires_enforced}`,
    `delivery:${delivery.mcp}`,
  ];
}

function limitsOf({ execution, authority, knowledge }: AgentProfileRevision): RightsView["limits"] {
  return {
    "budget.wall_ms": authority.budget.wall_ms,
    "budget.tokens": authority.budget.tokens,
    "budget.cost": authority.budget.cost,
    "delegation.max_depth": authority.delegation.max_depth,
    "delegation.max_children": authority.delegation.max_children,
    "timeouts.per_call_ms": execution.timeouts.per_call_ms,
    "timeouts.per_attempt_ms": execution.timeouts.per_attempt_ms,
    "parallelism.per_profile": execution.parallelism.per_profile,
    "parallelism.per_campaign": execution.parallelism.per_campaign,
    "knowledge.addressable_read_bytes": knowledge.limits.addressable_read_bytes,
    "knowledge.brief_chars": knowledge.limits.brief_chars,
  };
}

function rightsOf(rev: AgentProfileRevision): RightsView {
  const { execution, authority, instructions } = rev;
  return {
    tokens: new Set([...actionTokens(rev), ...roleTokens(rev), ...modelTokens(rev), ...environmentTokens(rev)]),
    guards: new Set([
      ...prefixed("approvals:", authority.approvals),
      ...prefixed("constraints:", instructions.constraints),
      ...(execution.env_kind ? [`env:${execution.env_kind}`] : []),
    ]),
    stopRules: authority.stop_rules.map((r) => ({ id: r.id, key: canonicalJson(r) })),
    limits: limitsOf(rev),
  };
}

/** Упорядоченные значения, от самого узкого к самому широкому: переход влево права не расширяет. */
const SCALES: readonly (readonly [string, readonly string[]])[] = [
  ["change_requirements:", ["forbid", "propose", "apply"]],
  ["workspace:", ["temp", "worktree", "project_checkout"]],
  ["isolation:profile:", ["enforced", "advisory"]],
  ["isolation:requires_enforced:", ["true", "false"]],
];

/** Значения «всё»: прежнее разрешение с ними покрывает любое значение того же вида. */
const WHOLE: readonly (readonly [string, string])[] = [
  ["project:", "project:*"],
  ["net:", "net:*"],
  ["delivery:", "delivery:either"],
];

const scaleCovers = (token: string, before: ReadonlySet<string>): boolean =>
  SCALES.some(([prefix, order]) => token.startsWith(prefix) && order.slice(order.indexOf(token.slice(prefix.length))).some((v) => before.has(`${prefix}${v}`)));

const wholeCovers = (token: string, before: ReadonlySet<string>): boolean =>
  WHOLE.some(([prefix, whole]) => token.startsWith(prefix) && before.has(whole));

const WRITE = "write:";
const segments = (token: string): string[] => token.slice(WRITE.length).split("/").filter((s) => s !== "" && s !== ".");

/** Путь внутри ранее разрешённого каталога. Запись с шаблоном покрывает только саму себя: его смысл здесь не задан. */
function pathCovers(token: string, before: ReadonlySet<string>): boolean {
  if (!token.startsWith(WRITE)) return false;
  const target = segments(token);
  return [...before].some((t) => t.startsWith(WRITE) && !/[*?[{]/.test(t) && segments(t).every((s, i) => target[i] === s));
}

const isCovered = (token: string, before: ReadonlySet<string>): boolean =>
  before.has(token) || scaleCovers(token, before) || wholeCovers(token, before) || pathCovers(token, before);

/**
 * Что расширилось относительно `previous` (без `previous` — относительно пустого набора, т.е. всё запрошенное).
 * Расширение: значение, не покрытое прежними; снятое согласование, ограничение инструкций, `env_kind` или правило
 * остановки; лимит выше прежнего или снятый лимит. Сужение расширением не считается. Где порядок значений не задан
 * (модельные параметры, политика сети, `env_kind`, пустой список хостов), любое изменение требует решения.
 * Лимит, которого не было, не сравнивается: он только сужает.
 */
export function widenedRights(previous: AgentProfileRevision | undefined, next: AgentProfileRevision): string[] {
  const after = rightsOf(next);
  const before = previous === undefined ? undefined : rightsOf(previous);
  const out = new Set<string>([...addedTokens(before, after), ...removedGuards(before, after), ...raisedLimits(before, after)]);
  return [...out].sort();
}

/** Новые права: есть после и не покрыты прежними (прежних нет — весь набор новый). */
function addedTokens(before: RightsView | undefined, after: RightsView): string[] {
  const tokens = [...after.tokens];
  return before === undefined ? tokens : tokens.filter((token) => !isCovered(token, before.tokens));
}

/** Снятые ограничения и правила остановки: убрать дополнительный контроль — расширение. */
function removedGuards(before: RightsView | undefined, after: RightsView): string[] {
  if (before === undefined) return [];
  const guards = [...before.guards].filter((g) => !after.guards.has(g)).map((g) => g.replace(":", ":-"));
  const keys = new Set(after.stopRules.map((r) => r.key));
  const rules = before.stopRules.filter((r) => !keys.has(r.key)).map((r) => `stop_rules:-${r.id}`);
  return [...guards, ...rules];
}

/** Лимиты: выше прежнего или снятый там, где был задан, — расширение. Лимит, которого не было, не сравнивается. */
function raisedLimits(before: RightsView | undefined, after: RightsView): string[] {
  if (before === undefined) return [];
  return Object.entries(after.limits)
    .filter(([name, value]) => {
      const was = before.limits[name];
      return was !== undefined && (value === undefined || value > was);
    })
    .map(([name]) => `limit:${name}`);
}

/** Хеш содержимого: без id, состояния, хеша и авторства — только то, что задаёт права и поведение ревизии. */
export function contentHash(rev: AgentProfileRevision): string {
  const { id: _id, state: _state, content_hash: _hash, created_at: _at, created_by: _by, ...content } = rev;
  return sha256Hex(canonicalJson(content));
}

/** Колонки строки хранилища, с которыми сверяется тело ревизии. */
export interface StoredRevisionRow {
  readonly state: RevisionState;
  readonly content_hash: string;
}

/**
 * Чтение опубликованной или архивной ревизии из хранилища: схема и сверка хеша колонки с телом. Только объект отсюда
 * или из `publishRevision` принимается как предыдущая и назначаемая ревизия. `row` — колонки прочитанной строки;
 * вызывать с данными не из хранилища нельзя. `validated` читается через `restoreValidated`; черновик — через
 * `validateDraft` с хешем колонки в `content_hash`, правка прочитанного (`editRevision`) тоже сверяет хеш.
 */
export function restoreRevision(body: unknown, row: StoredRevisionRow): OrgResult<AgentProfileRevision> {
  if (row.state !== "published" && row.state !== "archived") return orgFail("revision_not_published", "Восстанавливается только опубликованная или архивная ревизия.");
  const parsed = AgentProfileRevisionSchema.safeParse({ ...(body as Record<string, unknown>), state: row.state, content_hash: row.content_hash });
  if (!parsed.success) return orgFail("validation_failed", "Сохранённая ревизия не прошла схему.", { issues: issuesFromZod(parsed.error) });
  if (contentHash(parsed.data) !== row.content_hash) return orgFail("content_hash_mismatch", "Тело ревизии не сходится с сохранённым хешем.");
  return orgOk(markReleased(deepFreeze(cloneJson(parsed.data))));
}

/**
 * Чтение проверенной ревизии из хранилища, например после перезапуска до решения владельца. Тело обязано сходиться с
 * хешем колонки; затем проверка выполняется заново по каталогу узла — `validated` не берётся из строки на веру.
 */
export function restoreValidated(body: unknown, row: StoredRevisionRow, catalog: NodeModelCatalog): OrgResult<AgentProfileRevision> {
  if (row.state !== "validated") return orgFail("revision_not_validated", "Этим путём читается только проверенная ревизия.");
  const stored = { ...(body as Record<string, unknown>), state: "draft", content_hash: row.content_hash };
  if (contentHash(stored as unknown as AgentProfileRevision) !== row.content_hash) {
    return orgFail("content_hash_mismatch", "Тело ревизии не сходится с сохранённым хешем.");
  }
  return validateDraft(stored, catalog);
}

export interface PublishOptions {
  /** Профиль из хранилища: его `current_published_rev` определяет, с чем сравнивать права. */
  readonly profile: AgentProfile;
  /**
   * Действующая опубликованная ревизия профиля (из `publishRevision` или `restoreRevision`). Пока профиль не имеет
   * опубликованной — не передаётся; иначе обязательна: без неё или с другой ревизией отказ (`previous_mismatch`).
   */
  readonly previous?: AgentProfileRevision;
  /** Решение владельца, привязанное к этой ревизии. */
  readonly approval?: GrantApproval;
}

/** `rev` продолжает `previous`: тот же профиль, новый id, ссылка на неё и номер на единицу больше. */
const follows = (rev: AgentProfileRevision, previous: AgentProfileRevision): boolean =>
  previous.profile_id === rev.profile_id && rev.id !== previous.id && rev.supersedes_rev === previous.id && rev.rev_no === previous.rev_no + 1;

/** Предыдущая — именно действующая ревизия профиля, и `rev` продолжает её. */
function baselineFor(rev: AgentProfileRevision, { profile, previous }: PublishOptions): OrgResult<AgentProfileRevision | undefined> {
  const mismatch = () => orgFail("previous_mismatch", "Предыдущая ревизия не согласована с публикуемой.");
  if (profile.current_published_rev === null) return rev.rev_no === 1 && previous === undefined ? orgOk(undefined) : mismatch();
  if (previous === undefined || previous.id !== profile.current_published_rev || !isReleased(previous)) return mismatch();
  return follows(rev, previous) ? orgOk(previous) : mismatch();
}

/**
 * Публикация. Ревизия должна быть создана проверкой. Расширение прав относительно действующей ревизии профиля (или
 * пустого набора для первой) без решения, привязанного к этой ревизии, → `grant_expand_required`. Публикацию в
 * профиле фиксирует `recordPublished`.
 */
export function publishRevision(rev: AgentProfileRevision, options: PublishOptions): OrgResult<AgentProfileRevision> {
  const t = transitionRevision(rev.state, "published");
  if (!t.ok) return t;
  if (!verified.has(rev)) return orgFail("revision_not_validated", "Ревизия не проверена или изменена после проверки.");
  if (rev.profile_id !== options.profile.id) return orgFail("profile_mismatch", "Ревизия принадлежит другому профилю.");
  const base = baselineFor(rev, options);
  if (!base.ok) return base;
  const widened = widenedRights(base.value, rev);
  if (widened.length > 0 && !isApprovedFor(options.approval, rev)) {
    return orgFail("grant_expand_required", "Публикация расширяет права: нужно решение владельца для этой ревизии (grant.expand).", { widened });
  }
  return orgOk(markReleased(deepFreeze({ ...cloneJson(rev), state: "published" as const })));
}

/**
 * Правка опубликованной или архивной ревизии запрещена. Правка проверенной или черновика — копия, исходная не меняется.
 * Исходное тело обязано сходиться со своим `content_hash`: иначе пересчёт сделал бы порчу законным содержимым.
 */
export function editRevision(rev: AgentProfileRevision, patch: Record<string, unknown>): OrgResult<AgentProfileRevision> {
  if (rev.state === "published" || rev.state === "archived") {
    return orgFail("immutable_revision", "Опубликованная ревизия неизменяема: создайте новую ревизию.");
  }
  if (rev.content_hash !== contentHash(rev)) return orgFail("content_hash_mismatch", "Тело ревизии не сходится с сохранённым хешем.");
  return orgOk(asDraft({ ...rev, ...cloneJson(patch) }) as unknown as AgentProfileRevision);
}

/** Новая черновая ревизия `rev_no + 1` из опубликованной. Исходная не меняется; совпадение id с опубликованной — отказ. */
export function reviseRevision(published: AgentProfileRevision, raw: Record<string, unknown>, nextId: string): OrgResult<Record<string, unknown>> {
  if (published.state !== "published") return orgFail("revision_not_published", "Новая ревизия создаётся из опубликованной.");
  if (nextId === published.id) return orgFail("immutable_revision", "Новая ревизия требует нового id.");
  return orgOk(asDraft({ ...raw, id: nextId, profile_id: published.profile_id, rev_no: published.rev_no + 1, supersedes_rev: published.id }));
}

/** Глубина делегирования сверх `authority.delegation.max_depth` отклоняется. */
export function checkDelegation(rev: AgentProfileRevision, depth: number): OrgResult<true> {
  if (depth > rev.authority.delegation.max_depth) {
    return orgFail("delegation_depth_exceeded", `Глубина делегирования ${depth} больше допустимой ${rev.authority.delegation.max_depth}.`);
  }
  return orgOk(true);
}
