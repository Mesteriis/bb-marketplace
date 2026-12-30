// P3B-04g: `task.dependency_replace` через execute на SQLite с миграциями, настоящим guard и настоящим ядром графа.
// Номера в названиях — строки таблицы отказов и пункты «Проверок» карточки; ожидаемые значения — литералы из неё.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent, OPEN_LAYERS, OWNER, REAL_FREEZE, PINNED, REAL_ATTEMPTS } from "../../../../tests/support/ops-kit.ts";
import { expectLinearGrowth, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { startGraphCore } from "../../../../tests/support/rust-graph.ts";
import { withFileDatabases } from "../../../../tests/support/sqlite-file-port.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { createTestEvidence } from "../../../../tests/support/ops-kit.ts";
import type { RustCorePort } from "../../domain/dependencies.ts";
import { runMigrations, type MigrationHost } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlPort } from "../../storage/sql-port.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import type { CommandActor, CommandScope } from "../envelope.ts";
import { createApplication, type Guard } from "../execute.ts";
import type { PermissionLayers } from "../permissions/effective.ts";
import { check, createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createOperationRegistry } from "../registry.ts";
import { createResumeFacts, type ResumeFacts } from "./recompute.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "./register.ts";
import type { RawResume } from "./resume-source.ts";
import type { TaskRow } from "./shared.ts";
import { createSnapshotLoader } from "./snapshot.ts";

let core: RustCorePort;
let st: TestStorage;
let issuer: ReturnType<typeof createTestEvidence>;
let ids = 0;
/** Задачи, по которым пересчёт читал факты. */
let reads: string[];

beforeAll(async () => {
  core = await startGraphCore();
}, 600_000);

/** Полный применимый набор без причин блокировки, кроме читаемых из базы (зависимости). Задачи без назначения. */
function full(task: TaskRow, now: number) {
  return {
    complete: true, at: now, task: task.id, project: task.project_id, campaign: task.campaign_id, rev: task.rev,
    assignment: task.current_assignment_id, attempt: task.current_attempt_id,
    candidates: [{ id: "worker", assignment: null }], writes: ["src/lib"], occupied: [{ owner: "other", path: "docs" }], node: null,
    controller: { id: "node-1", role: "controller", until: 2 },
    required: {
      revision: null, protocol: 2, models: ["m"], skills: ["s"], tools: ["t"], mechanisms: ["sandbox"],
      actions: ["write"], approvals: ["write"], config: ["strict"], auth: ["provider"], context: ["doc@1"],
    },
    available: { models: ["m"], skills: ["s"], tools: ["t"], mechanisms: ["sandbox"], config: ["strict"], context: ["doc@1"] },
    rules: [{ action: "write", effect: "allow" }], credentials: [{ id: "provider", until: 2 }],
    pools: [{ id: "main", limit: 10, spent: 7, reserved: 2, complete: true }],
    questions: [{ id: "q", blocks: [task.id], state: "answered" }],
    approvals: [{ task: task.id, action: "write", state: "approved" }],
    acceptance: [{ task: task.id, rev: task.rev, state: "accepted" }],
  };
}

const facts = createResumeFacts((_reader, task, now) => {
  reads.push(task.id);
  return full(task, now) as unknown as RawResume;
})!;

interface Options {
  readonly port?: SqlPort;
  /** `null` — сборка без порта ядра графа. */
  readonly graph?: RustCorePort | null;
  /** `null` — сборка без порта полного снимка. */
  readonly resume?: ResumeFacts | null;
  readonly layers?: PermissionLayers;
  readonly invariantClass?: "ordinary" | "supervision";
  /** `null` — порт среды проверки доказательства не называет значения. */
  readonly envMode?: null;
  /** Выполняется внутри единицы работы до обработчика. */
  readonly beforeHandler?: (name: string, immediate: boolean | undefined) => void;
}

interface Input {
  readonly actor?: CommandActor;
  readonly name?: string;
  readonly scope?: CommandScope;
  readonly payload?: unknown;
  /** `null` — поле не передано. */
  readonly expected_rev?: number | null;
  readonly command_id?: string;
}

const nextId = () => `01930000-0000-7000-8005-${String(++ids).padStart(12, "0")}`;

function guardOf({ layers = OPEN_LAYERS, invariantClass = "ordinary" }: Options) {
  return createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers, invariantClass, profileId: "prof-1" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
}

/** `null` в настройке — порт не подключён. */
const connected = <T>(port: T | null | undefined, real: T): T | undefined => (port === null ? undefined : port ?? real);

function registryOf(options: Options, checked: Guard) {
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED,
    authorize: authorizeWithGuard(checked),
    resumeFacts: connected(options.resume, facts), graphCore: connected(options.graph, core),
  }));
  return registry;
}

function application(options: Options = {}) {
  const checked = guardOf(options);
  const guard: Guard = (request) => {
    options.beforeHandler?.(request.name, (request.reader as { immediate?: boolean }).immediate);
    return checked(request);
  };
  const app = createApplication({
    uow: createUnitOfWork(options.port ?? st.port, () => null), registry: registryOf(options, checked), guard, originNodeId: "node-1",
    now: () => 1, newId: nextId, reportPersistFailure: () => undefined,
    boundary: issuer.subjects.boundary,
    ownerProof: options.envMode === null ? { ...issuer.subjects.ownerProof, envMode: () => undefined as never } : issuer.subjects.ownerProof,
  });
  return ({ actor = OWNER, name = "task.dependency_replace", scope = { task: "B" }, payload = { from: "A", to: "C" }, expected_rev = 4, command_id }: Input = {}) => {
    const revision = expected_rev === null ? {} : { expected_rev };
    const envelope = { command_id: command_id ?? nextId(), name, scope, payload, issued_at: 1, correlation_id: "r", ...revision };
    return app.execute(envelope, issuer.evidence(actor, envelope));
  };
}

const sql = (text: string, params: (string | number | null)[] = [], port: SqlPort = st.port) => port.run(text, params);
function task(port: SqlPort, id: string, phase = "ready", campaign = "c1") {
  sql("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, ?, 'p1', ?, ?, 'runnable', 1, 1, 'seed')",
    [id, campaign, id, phase], port);
}
function depend(from: string, on: string, kind = "blocks", port: SqlPort = st.port) {
  sql("INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES (?, ?, ?, 1, 1, 'seed')", [from, on, kind], port);
}
const phase = (id: string, value: string) => sql("UPDATE task SET phase = ? WHERE id = ?", [value, id]);

/** Сквозной литерал карточки: граф версии 4; B (`ready`) зависит от отменённой A; C открыта; всё в кампании c1. */
function seed(storage: { port: SqlPort; host: MigrationHost }) {
  const { port, host } = storage;
  expect(runMigrations({ holdBreaking: false, port, host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  sql("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('node_id','node-1',1,1,'seed')", [], port);
  sql("INSERT INTO cluster (cluster_id,controller_node_id,state,created_at,updated_at,created_by) VALUES ('c','node-1','active',1,1,'seed')", [], port);
  sql("INSERT INTO cluster_node (node_id,cluster_id,role,key_fingerprint,admission,link_state,created_at,updated_at,created_by) VALUES ('node-1','c','controller','k','admitted','up',1,1,'seed')", [], port);
  for (const id of ["c1", "c2"]) {
    sql("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES (?, 'p1', ?, 'active', 1, 1, 'seed')", [id, id], port);
  }
  task(port, "A", "cancelled");
  task(port, "B");
  task(port, "C");
  task(port, "F", "ready", "c2");
  sql("UPDATE task SET availability = 'blocked', block_reason = 'dependency_open' WHERE id = 'B'", [], port);
  depend("B", "A", "blocks", port);
  sql("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('task_graph_rev:c1','4',1,1,'seed')", [], port);
  issuer = createTestEvidence(storage);
  issuer.subjects.enroll();
}

beforeEach(() => {
  st = createTestStorage();
  seed(st);
  reads = [];
});
afterEach(() => void st.close());

const edges = (port: SqlPort = st.port) => port.all<{ task_id: string; depends_on_task_id: string; kind: string }>(
  "SELECT task_id, depends_on_task_id, kind FROM task_dependency ORDER BY 1, 2, 3");
const edge = (from: string, on: string, kind = "blocks") => ({ task_id: from, depends_on_task_id: on, kind });
const version = (port: SqlPort = st.port) => port.get<{ value: string }>("SELECT value FROM meta WHERE key='task_graph_rev:c1'")?.value;
const taskB = () => st.port.get("SELECT availability, block_reason, rev FROM task WHERE id='B'");
const events = (port: SqlPort = st.port) => port.all<{ action: string; payload_json: string; entity_refs_json: string }>(
  "SELECT action, payload_json, entity_refs_json FROM event WHERE action = 'task.dependency_replace' ORDER BY seq");

/** Всё, что операция вправе менять. Отказ обязан оставить это байт в байт. */
const snapshot = () => ({
  edges: edges(), version: version(), tasks: st.port.all("SELECT * FROM task ORDER BY id"),
  events: st.port.all("SELECT * FROM event ORDER BY seq"), outbox: st.port.all("SELECT * FROM outbox"),
});

function refused(input: Input, error: Record<string, unknown>, options: Options = {}, status = "rejected") {
  const run = application(options);
  issuer.seat(input.actor ?? OWNER);
  const before = snapshot();
  expect(run(input)).toMatchObject({ status, event_id: null, error });
  expect(snapshot()).toEqual(before);
}

const denied = (reason: string, retryable = false) => ({ code: "permission_denied", params: { reason }, retryable });
const UNPROVEN = denied("snapshot_unavailable", true);

/** Цель уходит в архив настоящей операцией: событие перехода пишет она, не тест. */
function archive(id: string, from: string) {
  phase(id, from);
  expect(application()({ name: "task.archive", scope: { task: id }, payload: {}, expected_rev: null }).status).toBe("ok");
}

/** Событие архивации мимо операций: повреждённая нагрузка, чужой узел, переход вне таблицы. */
const forge = (id: string, payload: string, origin: string) => sql(`INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,
  confidence,actor_json,action,entity_refs_json,result,payload_json,created_at,updated_at,created_by)
  VALUES ('forged',?,1000,1,1,'observed','{}','task.archive',?,'ok',?,1,1,'seed')`,
[origin, JSON.stringify([{ type: "task", id, rev: 2 }]), payload]);
const FORGED: [string, string, string][] = [
  ["повреждено", "{", "node-1"], ["пришло от чужого узла", '{"from":"ready","to":"archived"}', "node-9"],
  ["называет переход вне таблицы", '{"from":"planned","to":"archived"}', "node-1"],
];

describe("сквозной литерал и пункты (1)–(3), (13): строка 18", () => {
  it("(1) замена A → C: ok, new_rev 5, ребро заменено, событие одно, причина — по C", () => {
    const result = application()();
    expect(result).toEqual({ status: "ok", entity_refs: [{ type: "task", id: "B", rev: 1 }], new_rev: 5, event_id: expect.any(String) });
    expect(edges()).toEqual([edge("B", "C")]);
    expect(version()).toBe("5");
    expect(taskB()).toEqual({ availability: "blocked", block_reason: "dependency_open", rev: 1 });
    expect(events().map((e) => JSON.parse(e.payload_json))).toEqual([
      { task_id: "B", kind: "blocks", from: "A", to: "C", graph_rev_before: 4, graph_rev_after: 5 },
    ]);
    expect(JSON.parse(events()[0]!.entity_refs_json)).toEqual([{ type: "task", id: "B", rev: 1 }]);
    expect(st.port.all("SELECT * FROM outbox")).toEqual([]);
  });

  it("(2) замена «на ничто»: ребро удалено, B runnable без причины, rev задачи +1; событие с to = null", () => {
    const result = application()({ payload: { from: "A", to: null } });
    expect(result).toMatchObject({ status: "ok", new_rev: 5, entity_refs: [{ type: "task", id: "B", rev: 2 }] });
    expect(edges()).toEqual([]);
    expect(taskB()).toEqual({ availability: "runnable", block_reason: null, rev: 2 });
    expect(events().map((e) => JSON.parse(e.payload_json))).toEqual([
      { task_id: "B", kind: "blocks", from: "A", to: null, graph_rev_before: 4, graph_rev_after: 5 },
    ]);
  });

  it("(3) новая цель уже принята: причина пуста", () => {
    phase("C", "accepted");
    expect(application()().status).toBe("ok");
    expect(edges()).toEqual([edge("B", "C")]);
    expect(taskB()).toEqual({ availability: "runnable", block_reason: null, rev: 2 });
  });

  it("новая цель архивирована после приёмки: замена проходит, причина пуста", () => {
    archive("C", "accepted");
    expect(application()().status).toBe("ok");
    expect(taskB()).toEqual({ availability: "runnable", block_reason: null, rev: 2 });
  });

  it("прежняя цель архивирована без приёмки: замена проходит", () => {
    archive("A", "ready");
    expect(application()().status).toBe("ok");
    expect(edges()).toEqual([edge("B", "C")]);
  });

  it("ключа версии нет — версия 0, после замены 1", () => {
    sql("DELETE FROM meta WHERE key='task_graph_rev:c1'");
    expect(application()({ expected_rev: 0 })).toMatchObject({ status: "ok", new_rev: 1 });
    expect(version()).toBe("1");
  });

  it("(13) повтор по command_id — сохранённый исход, вторых записей нет", () => {
    const run = application();
    const id = "01930000-0000-7000-9000-000000000001";
    const first = run({ command_id: id });
    const before = snapshot();
    expect(run({ command_id: id })).toEqual(first);
    expect(snapshot()).toEqual(before);
    expect(events()).toHaveLength(1);
  });

  it("(11) B на паузе владельца: ребро заменено, пауза и причина прежние, факты не читаются", () => {
    sql("UPDATE task SET availability='paused', block_reason='paused_by_owner' WHERE id='B'");
    expect(application()({ payload: { from: "A", to: null } })).toMatchObject({ status: "ok", entity_refs: [{ type: "task", id: "B", rev: 1 }] });
    expect(edges()).toEqual([]);
    expect(taskB()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 1 });
    expect(reads).toEqual([]);
  });
});

describe("строка 0 и долг двух соединений (D346)", () => {
  const second = { from: "A", to: null };

  it("(18) база занята при открытии единицы: storage_busy, ни guard, ни ядро не вызваны", () => {
    withFileDatabases((holder, other) => {
      seed(holder);
      let touched = 0;
      const run = application({ port: other.port, beforeHandler: () => void (touched += 1), graph: { call: () => { throw new Error(String(touched += 1)); } } });
      holder.port.transaction(() => {
        expect(run()).toMatchObject({ status: "rejected", event_id: null, error: { code: "storage_busy", retryable: true } });
      }, { immediate: true });
      expect(touched).toBe(0);
      expect(edges(holder.port)).toEqual([edge("B", "A")]);
      expect(version(holder.port)).toBe("4");
    });
  });

  it.each(["первое", "второе"])("своя операция, выигрывает %s соединение: проигравший — storage_busy, повтор — rev_conflict", (winner) => {
    withFileDatabases((first, other) => {
      seed(first);
      const [win, lose] = winner === "первое" ? [first, other] : [other, first];
      const loser = application({ port: lose.port });
      let inside: unknown;
      const run = application({ port: win.port, beforeHandler: () => { inside = loser({ payload: second }); } });
      expect(run().status).toBe("ok");
      expect(inside).toMatchObject({ status: "rejected", error: { code: "storage_busy", retryable: true } });
      expect(loser({ payload: second })).toMatchObject({ status: "conflict", error: { code: "rev_conflict", retryable: true } });
      expect(edges(first.port)).toEqual([edge("B", "C")]);
      expect(version(first.port)).toBe("5");
      expect(events(first.port)).toHaveLength(1);
    });
  });

  it.each(["первое", "второе"])("task.update, выигрывает %s соединение: у проигравшего прежний internal_error, повтор — rev_conflict", (winner) => {
    withFileDatabases((first, other) => {
      seed(first);
      const [win, lose] = winner === "первое" ? [first, other] : [other, first];
      // Доказательство владельца пишет approval до обработчика; проигравшему нужна единица только с чтениями — это агент.
      issuer.seat(agent("dev"));
      const update = (title: string) => ({ name: "task.update", payload: { title }, expected_rev: 1, actor: agent("dev") });
      const fast = application({ port: win.port });
      let inside: unknown;
      // Проигравший уже открыл отложенную единицу и прочитал журнал; победитель фиксируется у него на глазах.
      const slow = application({ port: lose.port, beforeHandler: () => { inside ??= fast(update("победил")); } });
      expect(slow(update("проиграл"))).toMatchObject({ status: "rejected", error: { code: "internal_error", retryable: true } });
      expect(inside).toMatchObject({ status: "ok" });
      expect(slow(update("проиграл"))).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
      expect(first.port.get("SELECT title, rev FROM task WHERE id='B'")).toEqual({ title: "победил", rev: 2 });
    });
  });
});

describe("строка 1: отказ guard (10)", () => {
  const automation: CommandActor = { kind: "automation", id: "commissar", via: "scheduler", assurance: "internal" };
  const node: CommandActor = { kind: "peer_node", id: "node-2", via: "federation", assurance: "A3" };
  const noOwner = (entry: Partial<PermissionLayers>): PermissionLayers => ({ ...OPEN_LAYERS, ...entry });

  it.each<[string, Input, Options, Record<string, unknown>]>([
    ["агент-штаб при всех открытых слоях", { actor: agent("hq") }, {}, denied("assurance_too_low")],
    ["исполнитель задачи", { actor: agent("exec") }, {}, denied("assurance_too_low")],
    ["агент claimed", { actor: agent("hq", "A1claimed") }, {}, denied("claimed_closed_set")],
    ["автоматика класса supervision", { actor: automation }, { invariantClass: "supervision" }, denied("unknown_action_for_subject")],
    ["узел", { actor: node }, {}, denied("unknown_action_for_subject")],
    // Уровень A2 без проверенного доказательства транспорт не выдаёт: панель без подписи — пользователь A0.
    ["владелец без OwnerProof", { actor: { ...OWNER, assurance: "A0" } }, {}, denied("approval_required")],
    ["(18) среда подписи не названа: доказательство отвергнуто до его проверки", {}, { envMode: null }, denied("env_mode_required", true)],
    ["(18) явный запрет слоя", {}, { layers: noOwner({ project: { allow: "all", deny: [{ action: "change.decide" }] } }) }, denied("explicit_deny")],
    ["слой действие не выдал", {}, { layers: noOwner({ role: { allow: [] } }) }, denied("not_granted")],
  ])("%s", (_name, input, options, error) => {
    refused(input, error, options);
  });

  it("(18) прямой вызов проверки права без среды владельца — env_mode_required", () => {
    const found = check({
      actor: { kind: "user", id: "owner", via: "ui", assurance: "A2" }, attemptId: undefined, action: "change.decide", scope: {}, now: 1,
      snapshot: { layers: OPEN_LAYERS, invariantClass: "ordinary" }, ownerProofVerified: true, ownerConfigured: true, ownerProofEnabled: true,
    });
    expect(found).toEqual({ allowed: false, code: "env_mode_required" });
  });

  it("guard раньше разбора тела и области", () => {
    refused({ actor: agent("hq"), payload: {}, scope: {}, expected_rev: null }, denied("assurance_too_low"));
  });
});

describe("строка 2: тело", () => {
  it.each<[string, unknown]>([
    ["пустое", {}], ["без to", { from: "A" }], ["без from", { to: "C" }], ["поле вне схемы", { from: "A", to: "C", task: "B" }],
    ["to — число", { from: "A", to: 5 }], ["to — пустая строка", { from: "A", to: "" }], ["from — null", { from: null, to: "C" }], ["null", null],
  ])("%s — invalid_payload", (_name, payload) => {
    refused({ payload }, { code: "invalid_payload" });
  });

  it.each([{ from: "A", to: "C" }, { from: "A", to: null }])("(18) без expected_rev — invalid_payload с полем, %j", (payload) => {
    refused({ payload, expected_rev: null }, { code: "invalid_payload", params: { field: "expected_rev" } });
  });

  it("раньше области: без scope.task и с негодным телом — invalid_payload", () => {
    refused({ scope: {}, payload: {} }, { code: "invalid_payload" });
  });
});

describe("строки 3–6: задача и версия графа", () => {
  it.each<[CommandScope]>([[{}], [{ campaign: "c1" }]])("строка 3, (18): область %j без task — scope_required", (scope) => {
    refused({ scope }, { code: "scope_required" });
  });

  it("строка 4: задачи нет — task_not_found; область не её — scope_mismatch", () => {
    refused({ scope: { task: "Z" } }, { code: "task_not_found" });
    refused({ scope: { task: "B", campaign: "c2" } }, { code: "scope_mismatch" });
    refused({ scope: { task: "B", node: "node-1" } }, { code: "scope_mismatch" });
  });

  it.each(["accepted", "archived", "cancelled"])("строка 5, (5): задача в %s — task_closed, и при устаревшей версии", (closed) => {
    phase("B", closed);
    refused({}, { code: "task_closed", params: { phase: closed } });
    refused({ expected_rev: 3 }, { code: "task_closed" });
  });

  it("строка 6, (9): устаревшая версия — rev_conflict, повторяемо; раньше проверки ребра", () => {
    refused({ expected_rev: 3 }, { code: "rev_conflict", params: { expected: 3, actual: 4 }, retryable: true }, {}, "conflict");
    refused({ expected_rev: 5, payload: { from: "Z", to: "C" } }, { code: "rev_conflict" }, {}, "conflict");
  });

  it("строка 6: вторая команда с прежней версией после успешной — rev_conflict", () => {
    const run = application();
    expect(run().status).toBe("ok");
    refused({ payload: { from: "C", to: null } }, { code: "rev_conflict", params: { expected: 4, actual: 5 } }, {}, "conflict");
  });
});

describe("строки 7–9: прежняя цель", () => {
  it("строка 7, (8): ребра blocks нет — dependency_not_found; ребро иного вида не считается", () => {
    refused({ payload: { from: "C", to: null } }, { code: "dependency_not_found" });
    refused({ payload: { from: "Z", to: "C" } }, { code: "dependency_not_found" });
    task(st.port, "D", "cancelled");
    depend("B", "D", "discovered_from");
    refused({ payload: { from: "D", to: null } }, { code: "dependency_not_found" });
  });

  it("строка 8, (17): прежняя цель в archived без события перехода — snapshot_unavailable", () => {
    phase("A", "archived");
    refused({}, UNPROVEN);
    refused({ payload: { from: "A", to: null } }, UNPROVEN);
  });

  it.each(FORGED)("строка 8: событие перехода прежней цели %s — не доказательство", (_name, payload, origin) => {
    phase("A", "archived");
    forge("A", payload, origin);
    refused({}, UNPROVEN);
  });

  it("строка прежней цели удалена, ребро осталось — фаза не доказана, отказ", () => {
    sql("DELETE FROM task WHERE id='A'");
    refused({}, UNPROVEN);
    refused({ payload: { from: "A", to: null } }, UNPROVEN);
  });

  it.each(["inbox", "analysis", "ready", "work", "review", "accepted"])("строка 9, (6): прежняя цель в %s — замена не разрешена", (open) => {
    phase("A", open);
    refused({}, { code: "dependency_replace_not_allowed" });
    refused({ payload: { from: "A", to: null } }, { code: "dependency_replace_not_allowed" });
  });

  it("строка 9, (6): принята и архивирована — зависимость уже закрыта", () => {
    archive("A", "accepted");
    refused({}, { code: "dependency_replace_not_allowed" });
    refused({ payload: { from: "A", to: null } }, { code: "dependency_replace_not_allowed" });
  });

  it("порядок: строки 8–9 раньше строк о новой цели", () => {
    phase("A", "ready");
    refused({ payload: { from: "A", to: "B" } }, { code: "dependency_replace_not_allowed" });
  });
});

describe("строки 10–12: новая цель (7)", () => {
  it.each<[string, string]>([["сама задача", "B"], ["равна from", "A"], ["другой кампании", "F"], ["несуществующая", "Z"]])(
    "строка 10: %s — dependency_target_invalid", (_name, to) => {
      refused({ payload: { from: "A", to } }, { code: "dependency_target_invalid" });
    });

  it.each(["blocks", "discovered_from"])("строка 10: уже есть ребро %s — dependency_target_invalid", (kind) => {
    depend("B", "C", kind);
    refused({}, { code: "dependency_target_invalid" });
  });

  it("строка 10: отменённая — dependency_target_invalid", () => {
    phase("C", "cancelled");
    refused({}, { code: "dependency_target_invalid" });
  });

  it("строка 11, (17): новая цель в archived без события перехода — snapshot_unavailable", () => {
    phase("C", "archived");
    refused({}, UNPROVEN);
  });

  it.each(FORGED)("строка 11: событие перехода новой цели %s — не доказательство", (_name, payload, origin) => {
    phase("C", "archived");
    forge("C", payload, origin);
    refused({}, UNPROVEN);
  });

  it("строка 12: архивирована из ready — dependency_target_invalid", () => {
    archive("C", "ready");
    refused({}, { code: "dependency_target_invalid" });
  });
});

describe("строки 13–16: ядро графа", () => {
  const broken: RustCorePort = { call: () => { throw new Error("no core"); } };
  const failing = (code: string, params: Record<string, unknown>): RustCorePort => ({ call: () => { throw Object.assign(new Error(code), { code, params }); } });

  it.each<[string, RustCorePort | null]>([["бросает", broken], ["не подключено", null]])("строка 13, (18): ядро %s — core_unavailable", (_name, graph) => {
    refused({}, { code: "core_unavailable", retryable: true }, { graph });
  });

  it("(18) замена «на ничто» при недоступном ядре проходит, вызовов ядра 0", () => {
    let calls = 0;
    const run = application({ graph: { call: () => { calls += 1; throw new Error("no core"); } } });
    expect(run({ payload: { from: "A", to: null } }).status).toBe("ok");
    expect(calls).toBe(0);
    expect(edges()).toEqual([]);
  });

  it("строка 14, (18): в графе кампании уже есть цикл — task_graph_corrupt с путём", () => {
    task(st.port, "D");
    task(st.port, "E");
    depend("D", "E");
    depend("E", "D");
    refused({}, { code: "task_graph_corrupt", params: { path: '["D","E","D"]' } });
  });

  it.each<[string, Record<string, unknown>]>([["invalid_request", { what: "elements" }], ["limit_exceeded", { direction: "input" }]])(
    "строка 15: ядро ответило %s — limit_exceeded", (code, params) => {
      refused({}, { code: "limit_exceeded" }, { graph: failing(code, params) });
    });

  it("строка 16, (4): замена замыкает цикл — dependency_cycle с путём", () => {
    depend("C", "B");
    refused({}, { code: "dependency_cycle", params: { path: '["C","B","C"]' } });
  });
});

describe("строка 17: фактов для пересчёта нет (12)", () => {
  const source = (value: () => unknown) => createResumeFacts(() => value() as RawResume)!;

  it.each<[string, ResumeFacts]>([
    ["пусто", source(() => undefined)],
    ["неполные", source(() => ({ complete: false }))],
    ["поставщик бросает", source(() => { throw new Error("down"); })],
  ])("%s — snapshot_unavailable, ребро и версия прежние", (_name, resume) => {
    refused({}, UNPROVEN, { resume });
    refused({ payload: { from: "A", to: null } }, UNPROVEN, { resume });
  });

  it("без порта полного снимка операции нет", () => {
    refused({}, { code: "unknown_operation", retryable: true }, { resume: null });
  });
});

describe("(16) режим единицы работы", () => {
  it("BEGIN IMMEDIATE — только у замены; task.update и task.resume — отложенная", () => {
    const seen: [string, boolean | undefined][] = [];
    const run = application({ beforeHandler: (name, immediate) => seen.push([name, immediate]) });
    expect(run().status).toBe("ok");
    expect(run({ name: "task.update", payload: { title: "t" }, expected_rev: null }).status).toBe("ok");
    expect(run({ name: "task.pause", payload: {}, expected_rev: null }).status).toBe("ok");
    expect(run({ name: "task.resume", payload: {}, expected_rev: null }).status).toBe("ok");
    expect(seen).toEqual([
      ["task.dependency_replace", true], ["task.update", false], ["task.pause", false], ["task.resume", false],
    ]);
  });
});

/** `count` строк из `SELECT` по счётчику `i` = 1…count. */
const series = (port: SqlPort, count: number, insert: string) =>
  sql(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) ${insert}`, [count], port);
const manyTasks = (port: SqlPort, count: number, prefix = "t") => series(port, count, `INSERT INTO task
  (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by)
  SELECT '${prefix}' || i, 'c1', 'p1', 'x', 'ready', 'runnable', 1, 1, 'seed' FROM n`);
/** `count` различных рёбер от `from` задач `w1…`; узлов заметно меньше, чем рёбер, поэтому предел узлов не задет. */
const manyEdges = (port: SqlPort, count: number, from: number) => series(port, count, `INSERT INTO task_dependency
  (task_id, depends_on_task_id, kind, created_at, updated_at, created_by)
  SELECT 'w' || ((i - 1) % ${from} + 1), 'y' || ((i - 1) / ${from}), 'blocks', 1, 1, 'seed' FROM n`);
/** Цепочка C → k1 → … → kN → B: замена A → C замыкает цикл длиной N + 2. */
function chain(port: SqlPort, length: number) {
  manyTasks(port, length, "k");
  depend("C", "k1", "blocks", port);
  series(port, length - 1, `INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by)
    SELECT 'k' || i, 'k' || (i + 1), 'blocks', 1, 1, 'seed' FROM n`);
  depend(`k${length}`, "B", "blocks", port);
}

describe("рост времени (§2.5б, D338): по числу задач, рёбер и длине цикла", () => {
  const ROLLBACK = new Error("замер откатывается");
  const sizes = [8_192, 16_384, 32_768, 65_536];

  /** Свежая база со сквозным литералом и ростом `grow`. Замер повторяем: всё записанное командой откатывается. */
  function measured(grow: (port: SqlPort, size: number) => void, expected: object) {
    return (size: number) => {
      st = createTestStorage();
      seed(st);
      grow(st.port, size);
      const run = application();
      const { port } = st;
      return () => {
        try {
          port.transaction(() => {
            expect(run()).toMatchObject(expected);
            throw ROLLBACK;
          }, { immediate: true });
        } catch (error) {
          if (error !== ROLLBACK) throw error;
        }
      };
    };
  }

  it("число задач кампании", () => {
    expectLinearGrowth(measured((port, size) => manyTasks(port, size), { status: "ok" }), { sizes });
  }, HANG_MS);

  it("число рёбер графа", () => {
    expectLinearGrowth(measured((port, size) => { manyTasks(port, 64, "w"); manyEdges(port, size, 64); }, { status: "ok" }), { sizes });
  }, HANG_MS);

  it("длина цикла", () => {
    expectLinearGrowth(measured(chain, { status: "rejected", error: { code: "dependency_cycle" } }), { sizes });
  }, HANG_MS);
});

describe("граница ядра: 200 000 рёбер", () => {
  const total = () => st.port.get("SELECT count(*) AS n FROM task_dependency");
  /** Вместе с ребром B → A в графе `count` рёбер. */
  function graphOf(count: number) {
    manyTasks(st.port, 500, "w");
    manyEdges(st.port, count - 1, 500);
    expect(total()).toEqual({ n: count });
  }

  it("ровно 200 000 — замена проходит", () => {
    graphOf(200_000);
    expect(application()()).toMatchObject({ status: "ok", new_rev: 5 });
    expect(total()).toEqual({ n: 200_000 });
  }, HANG_MS);

  it("200 001 — limit_exceeded, ребро и версия прежние", () => {
    graphOf(200_001);
    expect(application()()).toMatchObject({ status: "rejected", event_id: null, error: { code: "limit_exceeded", retryable: false } });
    expect(total()).toEqual({ n: 200_001 });
    expect(st.port.get("SELECT depends_on_task_id AS dep FROM task_dependency WHERE task_id='B'")).toEqual({ dep: "A" });
    expect(version()).toBe("4");
  }, HANG_MS);
});
