import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import type { TaskRow } from "./shared.ts";
import { type RawResume } from "./resume-source.ts";
import { createResumeFacts, resumeAvailability } from "./recompute.ts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { agent, ANON, createOpsKit, OPEN_LAYERS, OWNER, type Kit, REAL_FREEZE, PINNED, REAL_ATTEMPTS } from "../../../../tests/support/ops-kit.ts";
import { createApplication } from "../execute.ts";
import { createOperationRegistry } from "../registry.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { effectiveRight } from "../permissions/effective.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createSnapshotLoader } from "./snapshot.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "./register.ts";

let k: Kit;
let run: Kit["execute"];
const changed = new Set<string>();
let safe = false;
let reader: unknown;
let mismatch = false;

const has = (code: string) => changed.has(code);

function execution(task: TaskRow): Pick<RawResume, "candidates" | "writes" | "occupied" | "node" | "controller"> {
  return {
    candidates: has("no_executor") ? [] : [{ id: "worker", assignment: task.current_assignment_id }],
    writes: ["src/lib"], occupied: [{ owner: "other", path: has("write_scope_conflict") ? "src" : "src/library" }],
    node: task.current_assignment_id ? {
      id: "node-2", lastSeen: has("node_unreachable") ? 0 : 1, ttl: 1,
      min: has("node_incompatible") ? 3 : 1, max: 4, drain: has("node_draining") ? "requested" : "none",
    } : null,
    controller: { id: "c", role: "controller", until: has("controller_unavailable") ? 1 : 2 },
  };
}

function resources(): RawResume["available"] {
  return {
    models: has("model_unavailable") ? [] : ["m"], skills: has("skill_missing") ? [] : ["s"],
    tools: has("mcp_tool_missing") ? [] : ["t"], mechanisms: has("enforcement_unavailable") ? [] : ["sandbox"],
    config: has("config_violation") ? [] : ["strict"], context: has("context_missing") ? ["doc@2"] : ["doc@1"],
  };
}

function sample(task: TaskRow, now: number): RawResume {
  const target = task.id;
  return {
    at: now, complete: true, task: target, campaign: task.campaign_id, project: task.project_id, rev: task.rev,
    assignment: task.current_assignment_id, attempt: task.current_attempt_id,
    ...execution(task),
    required: { revision: task.current_assignment_id ? "rev-1" : null, protocol: 2, models: ["m"], skills: ["s"], tools: ["t"],
      mechanisms: ["sandbox"], actions: ["write"], approvals: ["write"], config: ["strict"], auth: ["provider"], context: ["doc@1"] },
    available: resources(),
    rules: [{ action: "write", effect: has("policy_denied") ? "deny" : "allow" }],
    credentials: [{ id: "provider", until: has("auth_expired") ? 1 : 2 }],
    pools: [{ id: "main", limit: 10, spent: has("budget_exceeded") ? 9 : 7, reserved: 2, complete: true }],
    questions: has("decision_pending") ? [{ id: "q", blocks: [target], state: "open" }] : [],
    approvals: [{ task: target, action: "write", state: has("approval_required") ? "pending" : "approved" }],
    acceptance: has("acceptance_pending") ? [{ task: target, rev: task.rev, state: "requested" }] : [],
  };
}

let facts: unknown;
let alter: ((input: RawResume) => unknown) | undefined;
let reads: string[];
const scope = { task: "x" };
const campaign = { campaign: "c1" };
const commissar = { kind: "automation", id: "commissar", via: "scheduler", assurance: "internal" } as const;
const state = () => k.row("SELECT availability, block_reason, rev FROM task WHERE id='x'");

/** Чтения отказа по телу у владельца: поиск повтора и проверка доказательства (T1401), цель не читается. */
const OWNER_READS = ["command_log", "command_log", "owner_credential", "approval_lockout", "approval"];

function setup(hidden?: string, adapter?: "copy" | "omit"): Kit["execute"] {
  const role = hidden ? { allow: "all" as const, deny: [{ action: "task.resume" as const, scope: { task: hidden } }] } : OPEN_LAYERS.role;
  const guard = createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: ({ actor, reader: tx }) => { reader = tx; return {
      layers: { ...OPEN_LAYERS, role }, invariantClass: actor.kind === "automation" ? "supervision" : "ordinary",
    }; } }),
    ownerProofEnabled: true, ownerConfigured: () => true,
  }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED,
    authorize: authorizeWithGuard(request => {
      if (adapter === "copy") return guard({ ...request, actor: { ...request.actor } });
      if (adapter === "omit") {
        const { action, name, actor, scope, attemptId, now, reader } = request;
        return guard({ action, name, actor, scope, attemptId, now, reader });
      }
      return guard(request);
    }),
    resumeFacts: createResumeFacts((tx, task, now) => {
      reads.push(task.id);
      if (reader !== tx || now !== 1) mismatch = true;
      if (facts !== sample) return facts as RawResume;
      const data = sample(task, now);
      return alter ? alter(data) as RawResume : data;
    }),
  }));
  let n = 0;
  const newId = () => "01930000-0000-7000-8001-" + String(++n).padStart(12, "0");
  const app = createApplication({ uow: createUnitOfWork(k.st.port, () => safe ? "schema_too_new" : null), registry, guard, originNodeId: "node-1", now: () => 1, newId, reportPersistFailure: () => undefined, boundary: k.subjects.boundary, ownerProof: k.subjects.ownerProof });
  return (name, { actor = OWNER, command_id = newId(), ...input }) => {
    const envelope = { command_id, name, scope: {}, payload: {}, issued_at: 1, correlation_id: "r", ...input };
    return app.execute(envelope, k.evidence(actor, envelope));
  };
}

beforeEach(() => {
  k = createOpsKit();
  // Свой узел: свидетельства журнала принимаются только от него (P3B-04f, D322 а).
  k.st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('node_id','node-1',1,1,'seed')");
  // Controller доказан только названным в cluster (P3B-04f, T1281).
  k.st.port.run("INSERT INTO cluster (cluster_id,controller_node_id,state,created_at,updated_at,created_by) VALUES ('c','c','active',1,1,'seed')");
  k.seedCampaign("c1");
  k.seedTask("x");
  changed.clear();
  safe = mismatch = false;
  alter = undefined;
  reads = [];
  facts = sample;
  run = setup();
});
afterEach(() => k.close());

it("T705-03 — подписанная пауза, все слои открыты", () => {
  expect(run("task.pause", { scope }).status).toBe("ok");
  expect(run("task.resume", { scope, actor: commissar })).toMatchObject({
    status: "rejected", error: { code: "permission_denied", params: { reason: "separation_violation" } },
  });
  expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  expect(reads).toEqual([]);
});

it.each(["budget.raise", "requirement.modify", "criteria.modify", "secret.read"])("supervision — %s", action => {
  expect(effectiveRight({ ...commissar, invariantClass: "supervision" }, action, {}, 1, OPEN_LAYERS))
    .toEqual({ allowed: false, code: "unknown_action_for_subject" });
});

const clear = {
  safe_mode: false, approval_required: false, decision_pending: false, acceptance_pending: false,
  no_executor: false, node_unreachable: false, node_incompatible: false, node_draining: false,
  model_unavailable: false, skill_missing: false, mcp_tool_missing: false, auth_expired: false,
  budget_exceeded: false, controller_unavailable: false, policy_denied: false, config_violation: false,
  enforcement_unavailable: false, write_scope_conflict: false, context_missing: false,
};
const reasons = [
  ["unknown_attempt_state", "unknown"], ["safe_mode", "unknown"],
  ["approval_required", "waiting_decision"], ["decision_pending", "waiting_decision"], ["acceptance_pending", "waiting_decision"],
  ["dependency_open", "blocked"], ["no_executor", "blocked"], ["node_unreachable", "blocked"],
  ["node_incompatible", "blocked"], ["node_draining", "blocked"], ["model_unavailable", "blocked"],
  ["skill_missing", "blocked"], ["mcp_tool_missing", "blocked"], ["auth_expired", "blocked"],
  ["budget_exceeded", "blocked"], ["controller_unavailable", "blocked"], ["policy_denied", "blocked"],
  ["config_violation", "blocked"], ["enforcement_unavailable", "blocked"], ["node_quarantined", "blocked"],
  ["write_scope_conflict", "blocked"], ["context_missing", "needs_context"],
] as const;

function seedLinks() {
  k.seedAttempt("x", "a", "running");
  k.seedTask("y", { phase: "accepted" });
  k.st.port.run("INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES ('x','y','finish_to_start',1,1,'seed')");
  k.st.port.run("INSERT INTO cluster_node (node_id,cluster_id,role,key_fingerprint,admission,link_state,created_at,updated_at,created_by) VALUES ('node-2','c','participant','k','admitted','up',1,1,'seed')");
}
function change(reason: string, active: boolean) {
  switch (reason) {
    case "unknown_attempt_state": return k.st.port.run("UPDATE execution_attempt SET execution_state=?", [active ? "unknown" : "running"]);
    case "dependency_open": return k.st.port.run("UPDATE task SET phase=? WHERE id='y'", [active ? "work" : "accepted"]);
    case "node_quarantined": return k.st.port.run("UPDATE cluster_node SET admission=?", [active ? "quarantined" : "admitted"]);
    default: if (active) changed.add(reason); else changed.delete(reason);
  }
}
const writable = reasons.filter(([key]) => key !== "safe_mode");
it.each(["task", "campaign"])("T638-03 T996 %s — снимок в Tx, 210 пар без safe_mode", type => {
  seedLinks();
  const target = type === "task" ? scope : campaign;
  function cycle(changes: () => void, availability: string, block_reason: string | null) {
    expect(run(type + ".pause", { scope: target }).status).toBe("ok");
    changes();
    expect(run(type + ".resume", { scope: target }).status, String(block_reason)).toBe("ok");
    expect(state()).toMatchObject({ availability, block_reason });
    expect(mismatch).toBe(false);
  }
  for (const [reason, group] of writable) {
    cycle(() => change(reason, true), group, reason);
    cycle(() => change(reason, false), "runnable", null);
  }
  let pairs = 0;
  for (const [i, [a, group]] of writable.entries()) for (const [b] of writable.slice(i + 1)) {
    cycle(() => { change(a, true); change(b, true); }, group, a);
    change(a, false);
    change(b, false);
    cycle(() => { change(b, true); change(a, true); }, group, a);
    change(a, false);
    change(b, false);
    pairs++;
  }
  expect(pairs).toBe(210);
  cycle(() => { change("unknown_attempt_state", true); change("dependency_open", true); }, "unknown", "unknown_attempt_state");
  cycle(() => change("unknown_attempt_state", false), "blocked", "dependency_open");
  cycle(() => change("dependency_open", false), "runnable", null);
}, 60000);

it("T996 — чистый пересчёт safe_mode и 21 пары в обоих порядках", () => {
  expect(resumeAvailability(["safe_mode"])).toEqual({ availability: "unknown", block_reason: "safe_mode" });
  expect(resumeAvailability([])).toEqual({ availability: "runnable", block_reason: null });
  for (const [reason] of writable) {
    const winner = reason === "unknown_attempt_state" ? "unknown_attempt_state" : "safe_mode";
    expect(resumeAvailability([reason, "safe_mode"])).toEqual({ availability: "unknown", block_reason: winner });
    expect(resumeAvailability(["safe_mode", reason])).toEqual({ availability: "unknown", block_reason: winner });
  }
  expect(writable).toHaveLength(21);
});

it.each(["task", "campaign"])("T996 %s — safe_mode закрывает запись и сохраняет повтор", type => {
  const target = type === "task" ? scope : campaign;
  const input = { scope: target, command_id: "01930000-0000-7000-9000-000000000033" };
  expect(run(type + ".pause", { scope: target }).status).toBe("ok");
  safe = true;
  expect(run(type + ".resume", input).error?.code).toBe("safe_mode");
  expect(reads).toEqual([]);
  expect(counts()).toEqual({ commands: 1, events: 1, intents: 0 });
  safe = false;
  const ok = run(type + ".resume", input);
  expect(ok.status).toBe("ok");
  safe = true;
  expect(run(type + ".resume", input)).toEqual(ok);
  expect(reads).toEqual(["x"]);
});

const counts = () => k.row("SELECT (SELECT count(*) FROM command_log) commands,(SELECT count(*) FROM event) events,(SELECT count(*) FROM outbox) intents");

it("10 000 повторов A0 не меняют источник A2", () => {
  run("task.pause", { scope });
  for (let i = 0; i < 10000; i++) expect(run("task.pause", { scope, actor: ANON }).new_rev).toBe(2);
  expect(run("task.resume", { scope, actor: ANON }).error?.params.reason).toBe("assurance_too_low");
  expect(run("task.resume", { scope, actor: commissar }).error?.params.reason).toBe("separation_violation");
  expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  expect(run("task.resume", { scope }).new_rev).toBe(3);
}, 60000);

it.each(["task", "campaign"])("%s — снимает только владелец или тот же A1attested в том же треде", type => {
  const target = type === "task" ? scope : campaign;
  /** Тот же исполнитель уровнем claimed: идентификатор постоянный, различается только уровень. */
  const claimed = { ...agent("worker", "A1claimed"), id_permanent: true };
  const pause = () => run(type + ".pause", { scope: target, actor: claimed });
  const resume = (actor = OWNER) => run(type + ".resume", { scope: target, actor });
  expect(pause().status).toBe("ok");
  for (const actor of [agent("coord"), commissar, claimed]) expect(resume(actor).error?.code).toBe("permission_denied");
  expect(resume(agent("worker", "A1attested", "other")).error?.code).toBe("pause_thread_mismatch");
  expect(resume(agent("worker")).status).toBe("ok");
  expect(pause().status).toBe("ok");
  expect(resume().status).toBe("ok");
});

it("паузы независимы, при снятии кампании пересчитаны все свободные задачи", () => {
  k.seedTask("y");
  run("task.pause", { scope });
  run("campaign.pause", { scope: campaign });
  changed.add("decision_pending");
  expect(run("campaign.resume", { scope: campaign }).new_rev).toBe(3);
  expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  expect(k.row("SELECT availability, block_reason FROM task WHERE id='y'")).toEqual({ availability: "waiting_decision", block_reason: "decision_pending" });
  run("campaign.pause", { scope: campaign });
  expect(run("task.resume", { scope }).new_rev).toBe(3);
  expect(k.row("SELECT state FROM campaign")).toEqual({ state: "paused" });
});

it.each([undefined, null, {}, { ...clear, safe_mode: 0 }, { ...clear, extra: true }, { ...clear, paused_by_owner: true }])
("неполный или недопустимый снимок закрывает возобновление", value => {
  run("task.pause", { scope });
  facts = value;
  expect(run("task.resume", { scope })).toMatchObject({ error: { code: "permission_denied", params: { reason: "snapshot_unavailable" }, retryable: true } });
  expect(state()?.rev).toBe(2);
});

it("недоступная попытка последней задачи откатывает кампанию целиком", () => {
  k.seedTask("y");
  k.st.port.run("UPDATE task SET current_attempt_id='ghost' WHERE id='y'");
  run("campaign.pause", { scope: campaign });
  changed.add("decision_pending");
  expect(run("campaign.resume", { scope: campaign }).error?.params.reason).toBe("snapshot_unavailable");
  expect(k.row("SELECT state, rev FROM campaign")).toEqual({ state: "paused", rev: 2 });
  expect(state()).toEqual({ availability: "runnable", block_reason: null, rev: 1 });
});

it("скрытый родитель не раскрывает подписанную паузу в guard", () => {
  k.seedTask("y");
  k.st.port.run("UPDATE task SET parent_id='y' WHERE id='x'");
  run("task.pause", { scope });
  const limited = setup("y");
  expect(limited("task.resume", { scope, actor: commissar, command_id: "01930000-0000-7000-9000-000000000099" }).error?.code).toBe("scope_mismatch");
  expect(reads).toEqual([]);
});

it.each(["task", "campaign"])("%s — неизвестный источник не принимается даже с A2", type => {
  const target = type === "task" ? scope : campaign;
  expect(run(type + ".pause", { scope: target }).status).toBe("ok");
  k.st.port.run(`INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence,
    actor_json, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by)
    SELECT 'bad', origin_node_id, 100, source_ts, received_ts, confidence, actor_json, action, entity_refs_json,
      result, '{"pause_by":"other"}', 1, 1, 'seed' FROM event`);
  expect(run(type + ".resume", { scope: target }).error?.params.reason).toBe("snapshot_unavailable");
  expect(reads).toEqual([]);
});

it("без события нельзя восстановить подписавшего из причины", () => {
  k.st.port.run("UPDATE task SET availability='paused', block_reason='paused_by_owner'");
  expect(run("task.resume", { scope }).error?.params.reason).toBe("snapshot_unavailable");
  expect(state()?.rev).toBe(1);
});

it("проверки формы, ревизии и повтор после восстановления снимка", () => {
  expect(run("task.pause", { scope }).status).toBe("ok");
  expect(run("task.resume", { scope, payload: { safe_mode: false } }).error?.code).toBe("invalid_payload");
  expect(run("task.resume", { scope, expected_rev: 1 }).error?.code).toBe("rev_conflict");
  expect(reads).toEqual([]);
  const retry = { scope, expected_rev: 2, command_id: "01930000-0000-7000-9000-000000000022" };
  facts = undefined;
  expect(run("task.resume", retry).error?.retryable).toBe(true);
  facts = sample;
  const ok = run("task.resume", retry);
  expect(ok.new_rev).toBe(3);
  expect(run("task.resume", retry)).toEqual(ok);
  expect(reads).toEqual(["x", "x"]);
});

it("скрытые задачи общей кампании не раскрывают паузу", () => {
  k.st.port.run("UPDATE campaign SET project_id=NULL");
  k.seedTask("y", { project_id: "p2" });
  expect(run("campaign.pause", { scope: campaign }).status).toBe("ok");
  const limited = setup("y");
  expect(limited("campaign.resume", { scope: campaign, actor: commissar, command_id: "01930000-0000-7000-9000-000000000023" }).error?.code).toBe("permission_denied");
  expect(reads).toEqual([]);
});

it("уже снятая пауза не подтверждает новую без события", () => {
  expect(run("task.pause", { scope }).status).toBe("ok");
  expect(run("task.resume", { scope }).status).toBe("ok");
  k.st.port.run("UPDATE task SET availability='paused', block_reason='paused_by_owner'");
  expect(run("task.resume", { scope }).error?.params.reason).toBe("snapshot_unavailable");
  expect(state()?.rev).toBe(3);
});

it.each(["task", "campaign"])("%s — отказ по выведенной области читает только свидетельство", type => {
  k.st.port.run("UPDATE campaign SET project_id='p2'");
  k.st.port.run("UPDATE task SET project_id='p2'");
  const target = type === "task" ? { task: "x", project: "p1" } : { campaign: "c1", project: "p1" };
  const sql = watchReads();
  expect(run(type + ".resume", { scope: target, actor: commissar }).error?.code).toBe("scope_mismatch");
  expect(sql).toHaveLength(2);
  expect(sql[0]).toMatch(/FROM command_log/i);
  expect(sql[1]).not.toMatch(/\b(event|rev|state|phase|title|availability|block_reason)\b/i);
  expect(reads).toEqual([]);
});

function watchReads() {
  const sql: string[] = [];
  for (const method of ["get", "all"] as const) {
    const original = k.st.port[method];
    Object.assign(k.st.port, { [method]: (query: string, ...args: unknown[]) => {
      sql.push(query);
      return Reflect.apply(original, k.st.port, [query, ...args]);
    } });
  }
  return sql;
}

for (const type of ["task", "campaign"]) {
  const target = type === "task" ? scope : campaign;
  const pause = () => expect(run(type + ".pause", { scope: target }).status).toBe("ok");
  function unavailable() {
    const before = k.rows("SELECT id, availability, block_reason, rev FROM task ORDER BY id");
    expect(run(type + ".resume", { scope: target })).toMatchObject({
      status: "rejected", event_id: null,
      error: { code: "permission_denied", params: { reason: "snapshot_unavailable" }, retryable: true },
    });
    expect(k.rows("SELECT id, availability, block_reason, rev FROM task ORDER BY id")).toEqual(before);
    expect(k.row("SELECT state, rev FROM campaign")).toEqual(type === "task" ? { state: "active", rev: 1 } : { state: "paused", rev: 2 });
    expect(k.rows("SELECT id FROM outbox")).toEqual([]);
  }

  it(`T980-02 ${type} — висячая зависимость вместе с открытой`, () => {
    k.seedTask("a");
    k.seedTask("b", { phase: "work" });
    pause();
    changed.add("decision_pending");
    for (const id of ["b", "ghost"]) k.st.port.run("INSERT INTO task_dependency (task_id,depends_on_task_id,kind,created_at,updated_at,created_by) VALUES ('x',?,'finish_to_start',1,1,'seed')", [id]);
    unavailable();
  });

  it.each(["assignment", "execution_attempt"])(`T980-03 ${type} — конфликт узлов %s`, table => {
    seedLinks();
    pause();
    k.st.port.run("INSERT INTO cluster_node (node_id,cluster_id,role,key_fingerprint,admission,link_state,created_at,updated_at,created_by) VALUES ('node-3','c','participant','q','quarantined','up',1,1,'seed')");
    k.st.port.run(table === "assignment" ? "UPDATE assignment SET assignee_node_id='node-3'" : "UPDATE execution_attempt SET node_id='node-3'");
    unavailable();
  });

  it(`T980-03 ${type} — проверяется также назначение самой попытки`, () => {
    seedLinks();
    pause();
    k.st.port.run("UPDATE task SET current_assignment_id=NULL WHERE id='x'");
    k.st.port.run("UPDATE assignment SET assignee_node_id='node-3'");
    unavailable();
  });

  it(`T979-04 ${type} — отсутствует назначенный узел`, () => {
    k.seedAttempt("x", "att", "running");
    pause();
    unavailable();
  });

  it(`T979-04 ${type} — A0 до чтения цели и формы`, () => {
    pause();
    const sql = watchReads();
    expect(run(type + ".resume", { scope: target, actor: ANON, payload: { bad: true } }).error?.params.reason).toBe("assurance_too_low");
    expect(sql).toHaveLength(1);
    expect(sql[0]).toMatch(/FROM command_log/i);
  });

  it(`T979-04 ${type} — одинаковый localId другого узла`, () => {
    const actor = agent("worker");
    expect(run(type + ".pause", { scope: target, actor }).status).toBe("ok");
    // Тред чужого узла свидетельством не называется: чужим узлом помечена более поздняя запись той же постановки.
    const node = (id: string, seq: number) => k.st.port.run(`INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts,
      confidence, actor_json, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by)
      SELECT 'node-' || ?, origin_node_id, ?, source_ts, received_ts, confidence, json_set(actor_json, '$.thread_ref.nodeId', ?), action,
        entity_refs_json, result, json_set(payload_json, '$.claimed_thread.nodeId', ?), 1, 1, 'seed'
      FROM event WHERE action = ? ORDER BY seq DESC LIMIT 1`, [seq, seq, id, id, type + ".pause"]);
    node("other", 100);
    expect(run(type + ".resume", { scope: target, actor }).error?.code).toBe("pause_thread_mismatch");
    node("node-1", 101);
    expect(run(type + ".resume", { scope: target, actor }).status).toBe("ok");
  });

  it(`T980-04 ${type} — недопустимое тело до чтения цели`, () => {
    pause();
    const sql = watchReads();
    for (const area of [target, { [type]: "ghost" }]) {
      expect(run(type + ".resume", { scope: area, payload: { bad: true } }).error?.code).toBe("invalid_payload");
    }
    expect(sql.map(query => /FROM (\w+)/.exec(query)?.[1])).toEqual([...OWNER_READS, ...OWNER_READS]);
  });

  it.each(["", " "])(`T979-03 ${type} — объект вместо массива ссылок %j`, space => {
    pause();
    k.st.port.run(`INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence,
      actor_json, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by)
      SELECT 'broken', origin_node_id, 100, source_ts, received_ts, confidence, actor_json, action,
        replace(json_extract(entity_refs_json,'$[0]'), ':', ':' || ?), result, payload_json, 1, 1, 'seed' FROM event`, [space]);
    unavailable();
  });
}

it("T979-05 — другой регистр не вытесняет источник паузы", () => {
  k.seedTask("X");
  expect(run("task.pause", { scope }).status).toBe("ok");
  for (let i = 0; i < 25; i++) {
    expect(run("task.pause", { scope: { task: "X" } }).status).toBe("ok");
    expect(run("task.resume", { scope: { task: "X" } }).status).toBe("ok");
  }
  expect(run("task.resume", { scope }).new_rev).toBe(3);
});


it("T980-04 — копия субъекта при повторной проверке не даёт снять чужую паузу", () => {
  const execute = setup(undefined, "copy");
  expect(execute("task.pause", { scope, actor: agent("worker") }).status).toBe("ok");
  // Тред переходит к другому субъекту: две идущие попытки одного треда — конфликт оснований.
  k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'att-worker'");
  const actor = agent("other", "A1attested", "th-worker");
  expect(execute("task.resume", { scope, actor }).error?.params.reason).toBe("pause_owned_by_owner");
  expect(state()?.rev).toBe(2);
});

it("T980-04 — потеря признака второго этапа не даёт разрешения", () => {
  const execute = setup(undefined, "omit");
  expect(execute("task.pause", { scope, actor: agent("worker") }).status).toBe("ok");
  k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'att-worker'");
  const actor = agent("other", "A1attested", "th-worker");
  expect(execute("task.resume", { scope, actor }).error?.params.reason).toBe("snapshot_unavailable");
  expect(state()?.rev).toBe(2);
});

it("T996 — карта из 19 готовых флагов запрещена", () => {
  run("task.pause", { scope });
  facts = clear;
  expect(run("task.resume", { scope }).error?.params.reason).toBe("snapshot_unavailable");
  expect(state()?.rev).toBe(2);
});

it("T996 — согласование без связи со второй задачей откатывает всю кампанию", () => {
  k.seedTask("y");
  changed.add("approval_required");
  alter = data => data.task === "y" ? { ...data, approvals: [{ action: "write", state: "pending" }] } : data;
  expect(run("campaign.pause", { scope: campaign }).status).toBe("ok");
  expect(run("campaign.resume", { scope: campaign })).toMatchObject({ status: "rejected", error: {
    code: "permission_denied", retryable: true, params: { reason: "snapshot_unavailable" },
  } });
  expect(reads).toEqual(["x", "y"]);
  expect(counts()).toEqual({ commands: 1, events: 1, intents: 0 });
  expect(k.row("SELECT state, rev FROM campaign")).toEqual({ state: "paused", rev: 2 });
  expect(k.rows("SELECT rev,block_reason FROM task ORDER BY id")).toEqual([{ rev: 1, block_reason: null }, { rev: 1, block_reason: null }]);
});

it.each([{ task: "foreign" }, { rev: 1 }, { at: 0 }, { complete: false }, { extra: true }, { questions: undefined },
  { approvals: [{ task: "y", action: "write", state: "pending" }] }, { pools: [{ id: "main", spent: 1, reserved: 0, limit: 3, complete: false }] },
  { node_quarantined: false }, { safe_mode: false }, { credentials: [] }])
("T996 — неполный, чужой или устаревший набор %j", patch => {
  alter = data => ({ ...data, ...patch });
  run("task.pause", { scope });
  expect(run("task.resume", { scope }).error?.params.reason).toBe("snapshot_unavailable");
  expect(counts()).toEqual({ commands: 1, events: 1, intents: 0 });
});

it.each(["throw", "revision", "node", "array", "missing approval", "duplicate rule"])("T996 — ошибка источника %s", fault => {
  seedLinks();
  alter = data => {
    if (fault === "throw") throw new Error("offline");
    if (fault === "revision") data.required.revision = "rev-2";
    if (fault === "node") data.node!.id = "foreign";
    if (fault === "array") Object.assign(data.approvals, { extra: false });
    if (fault === "missing approval") data.approvals = [];
    if (fault === "duplicate rule") data.rules.push({ action: "write", effect: "deny" });
    return data;
  };
  run("task.pause", { scope });
  expect(run("task.resume", { scope })).toMatchObject({ status: "rejected", error: {
    code: "permission_denied", retryable: true, params: { reason: "snapshot_unavailable" },
  } });
  expect(counts()).toEqual({ commands: 1, events: 1, intents: 0 });
});

it("T996 — на границе лимита и с собственной областью запись допустима", () => {
  alter = data => {
    data.pools[0]!.spent = 8;
    data.occupied = [{ owner: "x", path: "src/lib" }];
    return data;
  };
  run("task.pause", { scope });
  expect(run("task.resume", { scope }).status).toBe("ok");
  expect(state()).toEqual({ availability: "runnable", block_reason: null, rev: 3 });
});

it("T996 — без поставщика или с подставным пустым снимком обе операции отключены", () => {
  for (const resumeFacts of [createResumeFacts(undefined as never), { read: () => ({}) } as never]) {
    const ops = createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED, resumeFacts });
    expect(ops.filter(op => op.name.endsWith(".resume"))).toEqual([]);
  }
});
