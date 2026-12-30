// Общая обвязка тестов P3B-04: хранилище с миграциями, настоящий guard P3B-02, загрузчик снимка и операции задач и кампаний.
import { createTestStorage, type TestStorage } from "./sqlite-port.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import type { Sanitizer } from "../../src/core/storage/sanitizer.ts";
import { createApplication, type Application, type ApplicationDeps } from "../../src/core/application/execute.ts";
import { createOperationRegistry, type OperationContext } from "../../src/core/application/registry.ts";
import { createPermissionGuard } from "../../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../../src/core/application/permissions/vocab.ts";
import type { PermissionLayers } from "../../src/core/application/permissions/effective.ts";
import type { CommandActor, CommandScope } from "../../src/core/application/envelope.ts";
import type { Result } from "../../src/core/application/result.ts";
import { createSnapshotLoader, type ProfileLayers, type SnapshotDeps } from "../../src/core/application/ops/snapshot.ts";
import type { TaskOperationDeps } from "../../src/core/application/ops/task.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import { isFrozen } from "../../src/core/orchestration/stop/freeze.ts";
import { createSubjectBoundary, type SubjectBoundary, type SubjectBoundaryDeps } from "../../src/core/application/transports/actor-resolution.ts";
import { type OwnerProof } from "../../src/core/application/assurance/owner-proof.ts";
import type { ChannelEvidence, CommandEnvelope } from "../../src/core/application/envelope.ts";
import type { OwnerProofDeps } from "../../src/core/application/execute.ts";
import type { SqlPort } from "../../src/core/storage/sql-port.ts";
import { buildProof, CLUSTER, KDF, NODE, ownerKey, type Env, type ProofOpts } from "./assurance-kit.ts";
import { createFakeCrypto } from "./fake-crypto.ts";
import { attemptProgress } from "../../src/core/orchestration/dispatch/attempt-progress.ts";

/** Заглушка закрепления исполнителя (P3D-11) для проверок, где он не предмет: настоящее — `tests/sim/executor-identity.test.ts`. */
export const PINNED = (): undefined => undefined;
/** Настоящая сверка заморозки для операций задач (P3D-05b): тот же запрос, что в продукте. */
export const REAL_FREEZE = { assignmentFrozen: isFrozen };
/** Настоящие переходы попытки по командам: тестам слоя приложения — отсюда, сами они диспетчеризацию не импортируют. */
export const REAL_ATTEMPTS = attemptProgress;
export const OWNER: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
export const ANON: CommandActor = { kind: "user", id: "cli-user", via: "cli", assurance: "A0" };
export const agent = (id: string, assurance: "A1attested" | "A1claimed" = "A1attested", thread = `th-${id}`): CommandActor => ({
  kind: "agent", id, via: "tool", assurance, attempt_id: `att-${id}`, thread_ref: { nodeId: "node-1", localId: thread }, env_mode: "P",
});

const OPEN = { allow: "all" as const };
export const OPEN_LAYERS: PermissionLayers = { organization: OPEN, project: OPEN, role: OPEN, task: OPEN, platform: OPEN };

export interface KitOptions {
  /** Порт закрепления исполнителя; `null` — не подан. По умолчанию — заглушка `PINNED`. */
  readonly executorPin?: TaskOperationDeps["executorPin"] | null;
  /** Слои и класс субъекта; по умолчанию всё открыто (проверяются правила операций, а не слои). */
  readonly profile?: (actor: CommandActor) => ProfileLayers | undefined;
  /** Настоящий порт слоёв (P6A-12): получает запрос целиком; тогда `profile` даёт только автора результата. */
  readonly layers?: SnapshotDeps["profileLayers"];
  /** Источник снимка возобновления: без него операции `resume` не регистрируются. */
  readonly resumeFacts?: Parameters<typeof createTaskCampaignOperations>[0]["resumeFacts"];
  /** Без порта слоёв загрузчик отказывает всем (R-10). */
  readonly noProfilePort?: boolean;
  /** Переопределения портов границы. */
  readonly boundary?: Partial<SubjectBoundaryDeps>;
  /** Порт с внесённым отказом: им работает единица работы приложения. */
  readonly port?: (port: SqlPort) => SqlPort;
  /** Диагностика неучтённой неверной подписи. */
  readonly onProofUnrecorded?: (info: unknown) => void;
  readonly safeMode?: () => boolean;
  /** Очиститель единицы работы (P7-08b); без него запись идёт как есть. */
  readonly sanitizer?: Sanitizer;
}

/** Тестовый конструктор субъекта: свой экземпляр границы, ключ владельца и строки оснований. */
export interface TestSubjects {
  readonly boundary: SubjectBoundary;
  /** Проверка доказательства, с которой собрано приложение обвязки. */
  readonly ownerProof: OwnerProofDeps;
  tool(threadId: string, provider?: string): ChannelEvidence;
  cli(threadId?: string): ChannelEvidence;
  rpc(proof?: OwnerProof): ChannelEvidence;
  automation(policy: string): ChannelEvidence;
  peer(nodeId: string): ChannelEvidence;
  /** Удостоверение узла из подставного реестра: только такое принимает способность «узел». */
  credential(nodeId: string): unknown;
  /** Подпись владельца для этой команды. */
  proof(envelope: Pick<CommandEnvelope, "command_id" | "name" | "scope" | "payload" | "expected_rev">, over?: ProofOpts): OwnerProof;
  /** Заводит ключ владельца сразу: когда позже базу держит чужая запись, вставить его нельзя. */
  enroll(): void;
  /** Тред попытки: по нему функция установления находит основание. */
  bindThread(attemptId: string, threadId: string): void;
  /** Постоянный идентификатор исполнителя попытки. */
  permanent(attemptId: string, actorId: string): void;
  /** Подделки свидетельства: расширение, копия, литерал с приведением, сериализация. Приведения — только здесь. */
  forged(evidence: ChannelEvidence): readonly (readonly [string, ChannelEvidence])[];
  /** Копия свидетельства с переписанным каналом — тоже подделка. */
  rechannel(evidence: ChannelEvidence, channel: ChannelEvidence["channel"]): ChannelEvidence;
}

export interface Kit {
  readonly st: TestStorage;
  readonly uow: UnitOfWork;
  readonly app: Application;
  readonly clock: { now: number };
  readonly subjects: TestSubjects;
  execute(name: string, input: { scope?: CommandScope; payload?: unknown; actor?: CommandActor; evidence?: ChannelEvidence; expected_rev?: number; command_id?: string }): Result;
  /** Строки основания описанного агента — заранее, когда тест сравнивает снимки «до и после». */
  seat(actor: CommandActor): void;
  /** Свидетельство по описанию субъекта для этой команды — тестам со своей сборкой приложения над той же базой. */
  evidence(actor: CommandActor, envelope: Described): ChannelEvidence;
  /** Своя сборка приложения над той же базой: принимает описание субъекта. */
  application(deps: ApplicationDeps): DescribedApplication;
  seedCampaign(id: string, over?: { state?: string; project_id?: string | null }): void;
  seedTask(id: string, over?: Record<string, string | number | null>): void;
  /** Назначение и попытка задачи; задача указывает на неё как на текущую. */
  seedAttempt(taskId: string, attemptId: string, state: string, over?: { assignment?: string; no?: number; fenceAttempt?: number }): void;
  row<T = Record<string, string | number | null>>(sql: string, params?: (string | number | null)[]): T | undefined;
  rows<T = Record<string, string | number | null>>(sql: string, params?: (string | number | null)[]): T[];
  close(): void;
}

const must = (issue: ReturnType<SubjectBoundary["evidence"]>): ChannelEvidence => {
  if (!issue.ok) throw new Error(`свидетельство: ${issue.error.code}`);
  return issue.evidence;
};

/** Подставной реестр удостоверений узла: порт происхождения называет узел только по объекту, который выдал сам. */
export function fakePeerCredentials() {
  const issued = new WeakMap<object, string>();
  return {
    issue: (nodeId: string): object => {
      const credential = Object.freeze({ nodeId });
      issued.set(credential, nodeId);
      return credential;
    },
    port: { nodeOf: (credential: unknown): string | undefined => issued.get(credential as object) },
  };
}

/** Чужая сборка: свои подписи и порты проверки доказательства вместо ключа обвязки. */
export interface SubjectsOptions extends Pick<KitOptions, "boundary" | "onProofUnrecorded"> {
  readonly signer?: (envelope: CommandEnvelope) => OwnerProof;
  readonly ownerProof?: Partial<OwnerProofDeps>;
}

export function createTestSubjects(st: Pick<TestStorage, "port">, options: SubjectsOptions = {}, clock: { now: number } = { now: 10_000 }) {
  const actorIds = new Map<string, string>();
  const credentials = fakePeerCredentials();
  const boundary = createSubjectBoundary({
    nodeId: NODE, ownerId: "owner", attestedProviders: () => ["claude-code"], actorIdOf: (_reader, attempt) => actorIds.get(attempt),
    envMode: () => "P", peerCredentials: credentials.port, ...options.boundary,
  });
  const env = { crypto: createFakeCrypto(), clock, seq: 0, envMode: "P" } as unknown as Env;
  let key: ReturnType<typeof ownerKey> | undefined;
  const owner = () => {
    if (key !== undefined) return key;
    key = ownerKey(env);
    st.port.run(
      "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-1', 'passphrase_scrypt', ?, ?, NULL, 1, 1, 'seed')",
      [key.public_key, JSON.stringify(KDF)],
    );
    return key;
  };
  const ownerProof: OwnerProofDeps = {
    crypto: env.crypto, clusterId: CLUSTER, nodeId: NODE, envMode: () => "P" as const,
    notifyProofFailureUnrecorded: options.onProofUnrecorded ?? (() => undefined), ...options.ownerProof,
  };
  const subjects: TestSubjects = {
    boundary, ownerProof,
    tool: (threadId, provider = "claude-code") => must(boundary.evidence("tool", { threadId, provider })),
    cli: (threadId) => must(boundary.evidence("cli", { env: { BB_THREAD_ID: threadId } })),
    rpc: (proof) => must(boundary.evidence("rpc", proof === undefined ? {} : { proof })),
    automation: (policy) => must(boundary.automation(policy)),
    peer: (nodeId) => must(boundary.peer(credentials.issue(nodeId))),
    credential: credentials.issue,
    proof: (envelope, over) => options.signer?.(envelope as CommandEnvelope) ?? buildProof(env, owner(), envelope as CommandEnvelope, over),
    enroll: () => void owner(),
    bindThread: (attemptId, threadId) =>
      void st.port.run("UPDATE execution_attempt SET thread_node_id = ?, thread_id = ? WHERE id = ?", [NODE, threadId, attemptId]),
    permanent: (attemptId, actorId) => void actorIds.set(attemptId, actorId),
    forged,
    rechannel: (evidence, channel) => ({ ...evidence, channel }) as unknown as ChannelEvidence,
  };
  return subjects;
}

/** Подделки свидетельства: расширение, копия, литерал с приведением, сериализация. */
export const forged = (evidence: ChannelEvidence): readonly (readonly [string, ChannelEvidence])[] => [
  ["расширение", { ...evidence } as unknown as ChannelEvidence],
  ["копия", Object.assign({}, evidence) as unknown as ChannelEvidence],
  ["литерал с приведением", { channel: "cli" } as unknown as ChannelEvidence],
  ["сериализация", JSON.parse(JSON.stringify(evidence)) as ChannelEvidence],
];

/** Литерал субъекта вместо свидетельства: прежняя форма, которую вход обязан отклонить. */
export const literalSubject = (value: object): ChannelEvidence => value as unknown as ChannelEvidence;

/** Субъект-литерал агента на чужом канале: транспорт такого не выдаёт, вход обязан отклонить. */
export const literalAgent = (via: "ui" | "cli" | "scheduler" | "federation", attemptId: string): ChannelEvidence =>
  literalSubject({ kind: "agent", id: "d", via, assurance: "A1attested", attempt_id: attemptId });

/**
 * Транспорт с разрешателем-двойником: тот отдаёт описание субъекта, а свидетельство по нему строится, когда команда
 * собрана, — подпись владельца покрывает именно её. Всё, что не описание, идёт в приложение как есть.
 */
export function describedTransport(evidence: Kit["evidence"], application: Pick<Application, "execute">) {
  const described = new WeakMap<object, CommandActor>();
  return {
    resolve: (actor: CommandActor): ChannelEvidence => {
      const marker = literalSubject({ ...actor });
      described.set(marker, actor);
      return marker;
    },
    application: {
      execute: (raw: unknown, subject: ChannelEvidence) => {
        const actor = described.get(subject);
        return application.execute(raw, actor === undefined ? subject : evidence(actor, raw as Described));
      },
    },
  };
}

/** Свидетельства своего экземпляра границы. */
export function ownerChannel(ownerId = "owner") {
  const credentials = fakePeerCredentials();
  const boundary = createSubjectBoundary({ nodeId: NODE, ownerId, attestedProviders: () => ["claude-code"], peerCredentials: credentials.port });
  return {
    boundary,
    panel: (proof?: OwnerProof): ChannelEvidence => must(boundary.evidence("rpc", proof === undefined ? {} : { proof })),
    cli: (): ChannelEvidence => must(boundary.evidence("cli", { env: {} })),
    tool: (): ChannelEvidence => must(boundary.evidence("tool", { threadId: "th-1", provider: "claude-code" })),
    automation: (): ChannelEvidence => must(boundary.automation("scheduler")),
    peer: (): ChannelEvidence => must(boundary.peer(credentials.issue("node-2"))),
  };
}

function buildApp(st: TestStorage, options: KitOptions, clock: { now: number }, subjects: TestSubjects) {
  const uow = createUnitOfWork(options.port?.(st.port) ?? st.port, () => (options.safeMode?.() === true ? "quarantine" : null) as never, options.sanitizer);
  let n = 0;
  const newId = () => `01930000-0000-7000-8000-${String(++n).padStart(12, "0")}`;
  const profile = options.profile ?? ((actor: CommandActor) => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" as const, profileId: `prof-${actor.id}` }));
  const loadSnapshot = createSnapshotLoader(options.noProfilePort === true ? {} : { controllerNodeId: "node-1", profileLayers: options.layers ?? ((request) => profile(request.actor)) });
  const permissions = createPermissionGuard({ loadSnapshot, ownerConfigured: () => true, ownerProofEnabled: true });
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createTaskCampaignOperations({
    authorize: authorizeWithGuard(permissions.forExecute),
    profileIdOf: (ctx: OperationContext) => profile(ctx.actor)?.profileId,
    freeze: REAL_FREEZE, attempts: attemptProgress, executorPin: options.executorPin === null ? (undefined as never) : (options.executorPin ?? PINNED),
    ...(options.resumeFacts === undefined ? {} : { resumeFacts: options.resumeFacts }),
  }));
  const app = createApplication({ uow, registry, guard: permissions.forExecute, originNodeId: "node-1", now: () => clock.now, newId, reportPersistFailure: () => undefined, boundary: subjects.boundary, ownerProof: subjects.ownerProof });
  return { uow, app };
}

function seeders(st: Pick<TestStorage, "port">): Pick<Kit, "seedCampaign" | "seedTask" | "seedAttempt"> {
  return {
    seedAttempt(taskId, attemptId, state, over = {}) {
      const assignment = over.assignment ?? `as-${taskId}`;
      if (st.port.get("SELECT id FROM assignment WHERE id = ?", [assignment]) === undefined) {
        st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES (?, ?, 'rev-1', 'node-2', '{}', 'active', 1, 1, 'seed')", [assignment, taskId]);
      }
      st.port.run(
        "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'node-2', 4, ?, ?, 1, 1, 'seed')",
        [attemptId, taskId, assignment, over.no ?? 1, over.fenceAttempt ?? 1, state],
      );
      st.port.run("UPDATE task SET current_attempt_id = ?, current_assignment_id = ? WHERE id = ?", [attemptId, assignment, taskId]);
    },
    seedCampaign(id, over = {}) {
      const project = over.project_id === undefined ? "p1" : over.project_id;
      st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 1, 1, 'seed')", [id, project, `Кампания ${id}`, over.state ?? "active"]);
    },
    seedTask(id, over = {}) {
      const v = { campaign_id: "c1", project_id: "p1", title: `Задача ${id}`, phase: "ready", availability: "runnable", block_reason: null, priority: 0, created_by: "seed", ...over };
      st.port.run(
        "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, block_reason, priority, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)",
        [id, v.campaign_id, v.project_id, v.title, v.phase, v.availability, v.block_reason, v.priority, v.created_by],
      );
    },
  };
}

/** Строка основания для описанного агента: его попытка с тредом; чужой задачи не трогает. */
function seat(st: Pick<TestStorage, "port">, subjects: TestSubjects, seeded: ReturnType<typeof seeders>, actor: CommandActor): void {
  const attempt = actor.attempt_id;
  if (attempt === undefined) return;
  if (st.port.get("SELECT id FROM execution_attempt WHERE id = ?", [attempt]) === undefined) {
    seeded.seedTask(`seat-${attempt}`, { campaign_id: "seat", project_id: "seat" });
    seeded.seedAttempt(`seat-${attempt}`, attempt, "running");
  }
  const thread = actor.thread_ref?.localId ?? `th-${actor.id}`;
  // Уже привязанную строку не переписывает: свидетельство берут и тогда, когда чужая единица держит базу.
  if (st.port.get("SELECT id FROM execution_attempt WHERE id = ? AND thread_node_id = ? AND thread_id = ?", [attempt, NODE, thread]) === undefined) {
    subjects.bindThread(attempt, thread);
  }
  if (!derived(actor) && (actor.assurance === "A1attested" || actor.id_permanent === true)) subjects.permanent(attempt, actor.id);
}

export type Described = Pick<CommandEnvelope, "command_id" | "name" | "scope" | "payload" | "expected_rev">;

const VIA: Record<CommandActor["kind"], readonly CommandActor["via"][]> = {
  user: ["ui", "cli"], agent: ["tool"], automation: ["scheduler"], peer_node: ["federation"],
};

/** Производный идентификатор порт постоянным не называет: его даёт само установление. */
const derived = (actor: CommandActor): boolean => actor.id.startsWith("attempt:");

function representableAgent(actor: CommandActor): boolean {
  // `attested` с признаком «не постоянный» и своим именем так не описать: `seat` записал бы имя постоянным.
  if (actor.assurance === "A1attested" && actor.id_permanent === false && !derived(actor)) return false;
  if (actor.attempt_id === undefined) return actor.assurance === "A0";
  return actor.assurance === "A1attested" || actor.assurance === "A1claimed";
}

/** Треда и попытки у автоматизации и узла нет: их свидетельство несёт только имя политики либо узел. Уровень они не выбирают. */
const representableInternal = (level: CommandActor["assurance"]) => (actor: CommandActor): boolean =>
  actor.thread_ref === undefined && actor.attempt_id === undefined && actor.assurance === level;

const BY_KIND: Record<CommandActor["kind"], (actor: CommandActor) => boolean> = {
  user: (actor) => actor.assurance === "A0" || (actor.assurance === "A2" && actor.via === "ui"),
  agent: representableAgent,
  automation: representableInternal("internal"),
  peer_node: representableInternal("A3"),
};

/** Сочетания, которых ни один транспорт не выдаёт, не подменяются молча близким свидетельством. */
function representable(actor: CommandActor): boolean {
  if (!VIA[actor.kind].includes(actor.via)) return false;
  // Узел треда ставит экземпляр границы: тред чужого узла свидетельством не называется.
  if (actor.thread_ref !== undefined && actor.thread_ref.nodeId !== NODE) return false;
  return BY_KIND[actor.kind](actor);
}

export interface DescribedApplication {
  /** Описание субъекта заменяется свидетельством по нему; выданное свидетельство идёт как есть. */
  execute(raw: unknown, actor: CommandActor | ChannelEvidence): Result;
}

/** Приложение с границей: свидетельство по описанию субъекта берётся на каждую команду. */
function describedApplication(subjects: TestSubjects, evidence: (actor: CommandActor, envelope: Described) => ChannelEvidence, deps: ApplicationDeps): DescribedApplication {
  const app = createApplication({ ...deps, boundary: subjects.boundary, ownerProof: subjects.ownerProof });
  // Свидетельство и не-субъект (проверка отказа) идут в `execute` как есть.
  const asIs = (actor: unknown): boolean => typeof actor !== "object" || actor === null || !("kind" in actor);
  return { execute: (raw, actor) => app.execute(raw, asIs(actor) ? (actor as ChannelEvidence) : evidence(actor as CommandActor, raw as Described)) };
}

/** Неподписываемый конверт (не объект, неконечное число) разбор отклоняет раньше проверки доказательства. */
function panel(subjects: TestSubjects, envelope: Described): ChannelEvidence {
  try {
    return subjects.rpc(subjects.proof(envelope));
  } catch (error) {
    if (error instanceof TypeError || (error as Error).name === "CanonicalJsonError" || (error as Error).constructor.name === "CanonicalJsonError") return subjects.rpc();
    throw error;
  }
}

/** Описание субъекта → свидетельство того транспорта, который такого субъекта выдаёт. */
function evidenceFor(st: Pick<TestStorage, "port">, subjects: TestSubjects, seeded: ReturnType<typeof seeders>, actor: CommandActor, envelope: Described): ChannelEvidence {
  if (!representable(actor)) throw new Error(`субъект непредставим: ${actor.kind}/${actor.via}/${actor.assurance}`);
  if (actor.kind === "automation") return subjects.automation(actor.id);
  if (actor.kind === "peer_node") return subjects.peer(actor.id);
  if (actor.kind === "agent") {
    seat(st, subjects, seeded, actor);
    return subjects.tool(actor.thread_ref?.localId ?? `th-${actor.id}`, actor.assurance === "A1attested" ? "claude-code" : "codex");
  }
  if (actor.via === "cli") return subjects.cli(actor.thread_ref?.localId);
  return actor.assurance === "A2" ? panel(subjects, envelope) : subjects.rpc();
}

/** Тестовый конструктор над чужой базой с миграциями: свой экземпляр границы и строки оснований. */
export function createTestEvidence(st: Pick<TestStorage, "port">, options: SubjectsOptions = {}, clock?: { now: number }) {
  const subjects = createTestSubjects(st, options, clock);
  const seeded = seeders(st);
  const evidence = (actor: CommandActor, envelope: Described): ChannelEvidence => evidenceFor(st, subjects, seeded, actor, envelope);
  return {
    subjects, seeded, evidence,
    application: (deps: ApplicationDeps): DescribedApplication => describedApplication(subjects, evidence, deps),
    seat: (actor: CommandActor): void => seat(st, subjects, seeded, actor),
  };
}

/** Граница над окружением тестов ключа: подписывает действующий ключ этой базы, а не ключ обвязки. */
export function ownerEvidence(env: Env) {
  // Свой счётчик nonce: счётчик окружения выдаёт идентификаторы записей, и подпись их не сдвигает.
  let nonce = 0;
  const signer = (envelope: CommandEnvelope): OwnerProof => {
    const row = env.st.port.get<{ id: string; public_key: string }>("SELECT id, public_key FROM owner_credential WHERE revoked_at IS NULL LIMIT 1");
    const key = row === undefined ? undefined : env.keys?.get(row.public_key);
    if (row === undefined || key === undefined) throw new Error("действующего ключа владельца нет");
    return buildProof(env, key, envelope, { credentialId: row.id, nonce: `proof-${(nonce += 1)}` });
  };
  return createTestEvidence(env.st, { signer, ownerProof: { crypto: env.crypto, envMode: () => env.envMode } }, env.clock);
}

let migrated: Uint8Array | undefined;

/** Миграции идут один раз на файл тестов: дальше каждый набор получает свою копию готовой базы. */
function migratedStorage(): TestStorage {
  if (migrated !== undefined) return createTestStorage(migrated);
  const st = createTestStorage();
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  migrated = st.image();
  return st;
}

export function createOpsKit(options: KitOptions = {}): Kit {
  const st = migratedStorage();
  const clock = { now: 10_000 };
  const subjects = createTestSubjects(st, options, clock);
  const { uow, app } = buildApp(st, options, clock, subjects);
  const seeded = seeders(st);
  let cmd = 0;
  const execute: Kit["execute"] = (name, input) => {
    const expected = input.expected_rev === undefined ? {} : { expected_rev: input.expected_rev };
    const commandId = input.command_id ?? `01930000-0000-7000-9000-${String(++cmd).padStart(12, "0")}`;
    const envelope = { command_id: commandId, name, scope: input.scope ?? {}, payload: input.payload ?? {}, issued_at: 1, correlation_id: "corr", ...expected };
    const actor = input.actor ?? OWNER;
    return app.execute(envelope, input.evidence ?? evidenceFor(st, subjects, seeded, actor, envelope));
  };
  return {
    st, uow, app, clock, subjects, execute, ...seeded,
    seat: (actor) => seat(st, subjects, seeded, actor),
    evidence: (actor, envelope) => evidenceFor(st, subjects, seeded, actor, envelope),
    application: (deps) => describedApplication(subjects, (actor, envelope) => evidenceFor(st, subjects, seeded, actor, envelope), deps),
    row: (sql, params = []) => st.port.get(sql, params) as never,
    rows: (sql, params = []) => st.port.all(sql, params) as never,
    close: () => void st.close(),
  };
}
