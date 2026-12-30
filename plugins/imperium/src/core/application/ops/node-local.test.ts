// P31-05b: локальный допуск собственного узла. Ожидания — литералы карточки; база, миграции, проверка права и `execute`
// настоящие, идентичность узла и функция отпечатка — значения из вектора `core/federation/fingerprint.test.ts`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, OPEN_LAYERS, OWNER, REAL_FREEZE, type Kit } from "../../../../tests/support/ops-kit.ts";
import { buildProof } from "../../../../tests/support/assurance-kit.ts";
import type { NodeIdentityState } from "../../ports/node-identity.ts";
import type { CommandActor, CommandScope } from "../envelope.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createOperationRegistry } from "../registry.ts";
import { isLocalNodeAdmitted, localNodeConditions, readNodeRows, type NodeRows } from "./node-local.ts";
import { createResumeFacts, recompute } from "./recompute.ts";
import { createNodeLocalOperations, registerCatalogOperations } from "./register.ts";
import type { RawResume } from "./resume-source.ts";
import type { TaskRow } from "./shared.ts";

const PUB = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const F = "21fe31dfa154a261626bf854046fd2271b7bed4b6abe45aa58877ef47f9721b9";
const ZERO = "0".repeat(64);
const G = "66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925";
const fingerprintOf = (publicKey: string): string | null => (publicKey === PUB ? F : publicKey === ZERO ? G : null);
const READY: NodeIdentityState = { status: "ready", nodeId: "n1", instanceUuid: "u1", fingerprint: F };

let k: Kit;
let identity: NodeIdentityState;
let ids: number;

const meta = (key: string, value: string) =>
  k.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);
const key = (fingerprint: string, publicKey: string, state = "active", node = "n1") =>
  k.st.port.run("INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, created_by) VALUES (?, ?, ?, ?, 1, 'seed')", [fingerprint, node, publicKey, state]);
/** Строка реестра узла; по умолчанию — ровно та, что пишет допуск. */
function node(over: Record<string, string> = {}) {
  const row = { node_id: "n1", cluster_id: "u1", role: "controller", key_fingerprint: F, identity_pubkey: PUB, instance_uuid: "u1", admission: "admitted", ...over };
  k.st.port.run(
    "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, identity_pubkey, instance_uuid, admission, link_state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'up', 1, 1, 'seed')",
    [row.node_id, row.cluster_id, row.role, row.key_fingerprint, row.identity_pubkey, row.instance_uuid, row.admission],
  );
}
const cluster = () => k.st.port.run("INSERT INTO cluster (cluster_id, epoch, controller_node_id, state, created_at, updated_at, created_by) VALUES ('cl', 0, 'n1', 'active', 1, 1, 'seed')");

beforeEach(() => {
  k = createOpsKit();
  identity = READY;
  ids = 0;
  meta("instance_uuid", "u1");
  meta("node_id", "n1");
  meta("role", "standalone");
  meta("persist_gen", "0");
  meta("key_state", "ok");
  key(F, PUB);
});
afterEach(() => k.close());

const rows = (): NodeRows => k.uow.read((reader) => readNodeRows(reader));
const admitted = (state: NodeIdentityState = identity) => isLocalNodeAdmitted(rows(), state, fingerprintOf);
const count = (table: string) => k.row<{ n: number }>(`SELECT count(*) n FROM ${table}`)!.n;
const nodes = () => k.rows("SELECT node_id, cluster_id, role, key_fingerprint, identity_pubkey, instance_uuid, admission, link_state, rev FROM cluster_node ORDER BY node_id");
const events = () => k.row<{ n: number }>("SELECT count(*) n FROM event WHERE action = 'node.admit_local'")!.n;

function application() {
  const guard = createPermissionGuard({
    loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }), ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createNodeLocalOperations({ identity: () => identity, fingerprintOf }));
  return k.application({ uow: k.uow, registry, guard, originNodeId: "n1", now: () => 10_000, newId: () => `01930000-0000-7000-800e-${String(++ids).padStart(12, "0")}`, reportPersistFailure: () => undefined });
}
let command = 0;
const envelope = (over: { payload?: unknown; scope?: CommandScope; expected_rev?: number; command_id?: string; name?: string } = {}) => ({
  command_id: over.command_id ?? `01930000-0000-7000-800f-${String(++command).padStart(12, "0")}`, name: over.name ?? "node.admit_local",
  scope: over.scope ?? { node: "n1" }, payload: over.payload ?? { fingerprint: F }, issued_at: 1, correlation_id: "corr",
  ...(over.expected_rev === undefined ? {} : { expected_rev: over.expected_rev }),
});
const admit = (over: Parameters<typeof envelope>[0] = {}, actor: CommandActor = OWNER) => application().execute(envelope(over), actor);
const refused = (code: string, retryable = false) => ({ status: "rejected", error: { code, retryable } });

const EXPECTED_ROW = {
  node_id: "n1", cluster_id: "u1", role: "controller", key_fingerprint: F, identity_pubkey: PUB, instance_uuid: "u1", admission: "admitted", link_state: "up", rev: 1,
};

/** Задача t1 с назначением на `n1` и факты возобновления без единой причины блокировки. */
function availability() {
  k.seedCampaign("c1");
  k.seedTask("t1", { phase: "work" });
  k.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as-t1', 't1', 'rev-1', 'n1', '{}', 'active', 1, 1, 'seed')");
  k.st.port.run("UPDATE task SET current_assignment_id = 'as-t1' WHERE id = 't1'");
  const none = { models: [], skills: [], tools: [], mechanisms: [], config: [], context: [] };
  const facts = createResumeFacts((_reader, task, now): RawResume => ({
    complete: true, at: now, task: task.id, project: task.project_id, campaign: task.campaign_id, rev: task.rev,
    assignment: task.current_assignment_id, attempt: task.current_attempt_id, candidates: [{ id: "worker", assignment: task.current_assignment_id }],
    writes: [], occupied: [], node: { id: "n1", lastSeen: now, ttl: 1000, min: 1, max: 4, drain: "none" },
    controller: { id: "n1", role: "controller", until: now + 1000 },
    required: { ...none, revision: "rev-1", protocol: 2, actions: [], approvals: [], auth: [] }, available: none,
    rules: [], credentials: [], pools: [], questions: [], approvals: [], acceptance: [],
  }));
  return () => {
    let state: unknown;
    k.uow.run((tx) => {
      try {
        state = recompute({ tx, now: 10_000 } as Parameters<typeof recompute>[0], tx.get<TaskRow>("SELECT * FROM task WHERE id = 't1'")!, facts!);
      } catch (error) {
        state = (error as { body: { params: { reason: string } } }).body.params.reason;
      }
    });
    return state;
  };
}

describe("(1) сквозной литерал", () => {
  it("допуск пишет одну строку, открывает пересчёт и действует, пока ключ тот же", () => {
    const available = availability();
    expect(admitted()).toBe(false);
    expect(available()).toBe("snapshot_unavailable");
    expect(admit().status).toBe("ok");
    expect(nodes()).toEqual([EXPECTED_ROW]);
    expect(count("cluster")).toBe(0);
    expect(k.row("SELECT value FROM meta WHERE key = 'cluster_id'")).toBeUndefined();
    expect(k.row("SELECT value FROM meta WHERE key = 'role'")).toEqual({ value: "standalone" });
    expect(events()).toBe(1);
    expect(JSON.parse(k.row("SELECT payload_json FROM event WHERE action = 'node.admit_local'")!.payload_json as string))
      .toEqual({ node_id: "n1", fingerprint: F, admission: "admitted" });
    expect(admitted()).toBe(true);
    // (6) Правило одиночного узла не сломано: управляющий узел доказывается после допуска.
    expect(available()).toEqual({ availability: "runnable", block_reason: null });
    expect(admit()).toMatchObject(refused("already_admitted"));
    expect(events()).toBe(1);
    // Следующий старт: тот же ключ — допуск действует; другой — нет.
    expect(admitted({ ...READY })).toBe(true);
    expect(admitted({ status: "ready", nodeId: "n1", instanceUuid: "u1", fingerprint: G })).toBe(false);
  });
});

describe("(2) строки таблицы исходов", () => {
  const nothing = () => expect([count("cluster_node"), events()]).toEqual([0, 0]);

  it.each([
    ["64 знака b", { payload: { fingerprint: "b".repeat(64) } }, "fingerprint_mismatch"],
    ["тело с лишним полем", { payload: { fingerprint: F, node_id: "n2" } }, "invalid_payload"],
    ["верхний регистр", { payload: { fingerprint: F.toUpperCase() } }, "invalid_payload"],
    ["63 знака", { payload: { fingerprint: F.slice(1) } }, "invalid_payload"],
    ["без тела", { payload: {} }, "invalid_payload"],
    ["задан expected_rev", { expected_rev: 0 }, "invalid_payload"],
  ])("%s → %s, записей 0", (_name, over, code) => {
    expect(admit(over)).toMatchObject(refused(code));
    nothing();
  });

  it("идентичность не получена — временный отказ без строки команды; после готовности новая команда проходит", () => {
    identity = { status: "pending" };
    expect(admit()).toMatchObject(refused("node_identity_pending", true));
    expect([count("command_log"), count("cluster_node")]).toEqual([0, 0]);
    identity = READY;
    expect(admit().status).toBe("ok");
  });

  it.each<[string, () => void]>([
    ["роль participant", () => meta("role", "participant")], ["роль controller", () => meta("role", "controller")],
    ["строка cluster", cluster], ["meta.cluster_id", () => meta("cluster_id", "cl")],
  ])("%s → not_standalone", (_name, spoil) => {
    spoil();
    expect(admit()).toMatchObject(refused("not_standalone"));
    nothing();
  });

  it.each<[string, () => void]>([
    ["отказ идентичности", () => void (identity = { status: "failed", code: "key_store_unavailable" })],
    ["ключа нет", () => void (identity = { status: "key_missing" })],
    ["meta.key_state", () => meta("key_state", "key_missing")],
    ["активной строки ключа нет", () => k.st.port.run("UPDATE node_key SET state = 'retired'")],
    ["узел идентичности не из meta", () => void (identity = { ...READY, nodeId: "n2" } as NodeIdentityState)],
    ["экземпляр идентичности не из meta", () => void (identity = { ...READY, instanceUuid: "u2" } as NodeIdentityState)],
    ["отпечаток идентичности не от активной строки", () => void (identity = { ...READY, fingerprint: G } as NodeIdentityState)],
    ["отпечаток строки не от её открытого ключа", () => k.st.port.run("UPDATE node_key SET public_key = ?", [ZERO])],
    // Идентичность и открытый ключ согласны между собой, расходится только отпечаток самой строки.
    ["отпечаток в строке ключа чужой", () => { k.st.port.run("UPDATE node_key SET public_key = ?", [ZERO]); identity = { ...READY, fingerprint: G } as NodeIdentityState; }],
  ])("%s → node_key_missing", (_name, spoil) => {
    spoil();
    expect(admit()).toMatchObject(refused("node_key_missing"));
    nothing();
  });

  it("две активные строки: база вторую не принимает, а противоречивый снимок отклоняют условия", () => {
    expect(() => key(G, ZERO)).toThrow();
    const real = rows();
    const doubled: NodeRows = { ...real, keys: [...real.keys, { fingerprint: G, public_key: ZERO }] };
    expect(localNodeConditions(doubled, identity, fingerprintOf)).toEqual({ ok: false, code: "node_key_missing" });
  });

  it("открытый ключ берётся из активной строки, а не из прежней", () => {
    k.st.port.run("DELETE FROM node_key");
    key(G, ZERO, "retired");
    key(F, PUB);
    expect(admit().status).toBe("ok");
    expect(nodes()).toEqual([EXPECTED_ROW]);
  });

  it.each<[string, Record<string, string>]>([
    ["revoked", { admission: "revoked" }], ["pending", { admission: "pending" }], ["quarantined", { admission: "quarantined" }],
    ["отпечаток G", { key_fingerprint: G }], ["иной instance_uuid", { instance_uuid: "u2" }],
    // (3) Смешанная база.
    ["роль participant при том же F", { role: "participant" }],
  ])("своя строка %s → node_state_conflict, строка не меняется", (_name, over) => {
    node(over);
    const before = nodes();
    expect(admit()).toMatchObject(refused("node_state_conflict"));
    expect([nodes(), events()]).toEqual([before, 0]);
  });

  it("(3) чужая строка admitted при пустом cluster → node_state_conflict", () => {
    node({ node_id: "n9", key_fingerprint: G });
    expect(admit()).toMatchObject(refused("node_state_conflict"));
    expect(count("cluster_node")).toBe(1);
    expect(events()).toBe(0);
  });
});

describe("порядок отказов: побеждает первая подходящая строка", () => {
  it.each<[string, () => void, Parameters<typeof envelope>[0], string]>([
    ["тело раньше области", () => undefined, { payload: {}, scope: {} }, "invalid_payload"],
    ["область раньше одиночной установки", cluster, { scope: {} }, "scope_mismatch"],
    ["одиночная установка раньше идентичности", () => { cluster(); identity = { status: "pending" }; }, {}, "not_standalone"],
    ["идентичность раньше чужой строки", () => { node({ node_id: "n9", key_fingerprint: G }); identity = { status: "pending" }; }, {}, "node_identity_pending"],
    ["ключ раньше состояния реестра", () => { node({ node_id: "n9", key_fingerprint: G }); meta("key_state", "key_missing"); }, {}, "node_key_missing"],
    ["реестр раньше отпечатка тела", () => node({ admission: "revoked" }), { payload: { fingerprint: G } }, "node_state_conflict"],
    ["отпечаток тела раньше «уже допущен»", () => node(), { payload: { fingerprint: G } }, "fingerprint_mismatch"],
  ])("%s", (_name, spoil, over, code) => {
    spoil();
    expect(admit(over)).toMatchObject({ error: { code } });
  });
});

describe("(4) область", () => {
  it.each<[string, CommandScope]>([["чужой узел", { node: "n2" }], ["пустая", {}], ["лишний ключ", { node: "n1", project: "p1" }]])(
    "%s → scope_mismatch", (_name, scope) => {
      expect(admit({ scope })).toMatchObject(refused("scope_mismatch"));
      expect(count("cluster_node")).toBe(0);
    });
});

describe("(5) право", () => {
  const nothing = () => expect([count("cluster_node"), events()]).toEqual([0, 0]);

  it("панель без доказательства владельца → approval_required", () => {
    expect(admit({}, { kind: "user", id: "rpc-unverified", via: "ui", assurance: "A0" })).toMatchObject({ error: { params: { reason: "approval_required" } } });
    nothing();
  });

  it("срок доказательства больше 10 минут — отказ границы", () => {
    k.subjects.enroll();
    const app = application();
    const long = envelope();
    expect(app.execute(long, k.subjects.rpc(k.subjects.proof(long, { ttl: 600_001 })))).toMatchObject({ error: { params: { reason: "proof_ttl_too_long" } } });
    nothing();
  });

  it.each<[string, CommandActor]>([
    ["агент", { kind: "agent", id: "d", via: "tool", assurance: "A1attested", attempt_id: "att-d" }],
    ["автоматизация", { kind: "automation", id: "reconcile", via: "scheduler", assurance: "internal" }],
    ["cli", { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0" }],
    ["узел", { kind: "peer_node", id: "node-2", via: "federation", assurance: "A3" }],
  ])("%s операцию не получает", (_name, actor) => {
    expect(admit({}, actor)).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    nothing();
  });

  it("общая node.admit с телом этой операции не исполняется", () => {
    expect(admit({ name: "node.admit" })).toMatchObject(refused("unknown_operation", true));
    nothing();
  });
});

describe("(7) допуск действует только при действующей идентичности и на тех же условиях", () => {
  it.each<[string, NodeIdentityState]>([
    ["pending", { status: "pending" }], ["failed", { status: "failed", code: "x" }], ["key_missing", { status: "key_missing" }],
    ["иной отпечаток", { status: "ready", nodeId: "n1", instanceUuid: "u1", fingerprint: G }],
    ["иной экземпляр", { status: "ready", nodeId: "n1", instanceUuid: "u2", fingerprint: F }],
  ])("%s → допуска нет", (_name, state) => {
    node();
    expect(admitted(READY)).toBe(true);
    expect(admitted(state)).toBe(false);
  });

  // Пара: на базе, которую операция допуска отвергает, предикат ложен (ревью T1408, D749).
  it.each<[string, () => void, string]>([
    ["своя строка participant", () => node({ role: "participant" }), "node_state_conflict"],
    ["чужая строка рядом со своей", () => { node(); node({ node_id: "n9", key_fingerprint: G }); }, "node_state_conflict"],
    ["строка cluster", () => { node(); cluster(); }, "not_standalone"],
    ["identity_pubkey не активный", () => node({ identity_pubkey: ZERO }), "node_state_conflict"],
    ["cluster_id не instance_uuid", () => node({ cluster_id: "other" }), "node_state_conflict"],
  ])("%s: предикат ложь и операция отказывает", (_name, spoil, code) => {
    spoil();
    expect(admitted()).toBe(false);
    expect(admit()).toMatchObject(refused(code));
  });

  it("квитанция: прочие поля строки (состояние связи) на допуск не влияют", () => {
    node();
    k.st.port.run("UPDATE cluster_node SET link_state = 'down', rev = 7");
    expect(admitted()).toBe(true);
  });
});

describe("(11) след", () => {
  it("постоянный отказ — одна строка команды; повтор успешной отдаёт прежний результат", () => {
    expect(admit({ payload: { fingerprint: G }, command_id: "01930000-0000-7000-800f-0000000000f1" })).toMatchObject(refused("fingerprint_mismatch"));
    expect(count("command_log")).toBe(1);
    const app = application();
    const first = app.execute(envelope({ command_id: "01930000-0000-7000-800f-0000000000f2" }), OWNER);
    expect(first.status).toBe("ok");
    expect(app.execute(envelope({ command_id: "01930000-0000-7000-800f-0000000000f2" }), OWNER)).toStrictEqual(first);
    expect([count("cluster_node"), events(), count("command_log")]).toEqual([1, 1, 2]);
  });

  it("сбой записи события откатывает строку", () => {
    k.st.port.run("CREATE TRIGGER fail_event BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'нет'); END");
    expect(admit().status).not.toBe("ok");
    expect([count("cluster_node"), events(), admitted()]).toEqual([0, 0, false]);
  });
});

describe("(8) узел стал членом, ключ пропал", () => {
  it("без безопасного режима обработчик отвечает node_key_missing", () => {
    node({ admission: "quarantined" });
    meta("key_state", "key_missing");
    identity = { status: "key_missing" };
    expect(admit()).toMatchObject(refused("node_key_missing"));
  });
});
