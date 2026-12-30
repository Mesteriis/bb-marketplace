// P6A-10b: роли и агенты через `execute` на настоящей базе — граница субъекта, подпись владельца, право, функции
// `organization` и хранилище настоящие; каталог моделей и запись среды подаёт тест. Ожидания — литералы карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProof, CLUSTER, ownerKey, KDF, type Env, type ProofOpts } from "./support/assurance-kit.ts";
import { createTestSubjects, OPEN_LAYERS } from "./support/ops-kit.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { createApplication, type Application } from "../src/core/application/execute.ts";
import type { ChannelEvidence, CommandScope } from "../src/core/application/envelope.ts";
import { createPermissionGuard } from "../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../src/core/application/permissions/vocab.ts";
import { createOperationRegistry } from "../src/core/application/registry.ts";
import type { Result } from "../src/core/application/result.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { DEPARTMENT_TEMPLATES } from "../src/core/application/permissions/templates.ts";
import { authorizeWithGuard, createRosterOperations, registerCatalogOperations } from "../src/core/application/ops/register.ts";
import type { RosterOrganization } from "../src/core/application/ops/roster.ts";
import type { PreflightRecord } from "../src/core/application/assurance/environment/mode.ts";
import { recordHostPreflight } from "../src/core/application/assurance/environment/record.ts";
import { outsideTemplate, roleNameKey } from "../src/core/organization/role.ts";
import { appraiseDraft, matchesSource } from "../src/core/organization/s1-publication.ts";
import { buildS1Revision, s1Rights, S1_TOOL_ACTIONS } from "../src/core/organization/s1-revision.ts";
import { contentHash, type AgentProfileRevision } from "../src/core/organization/revision.ts";
import type { ModelCatalog } from "../src/core/ports/roster.ts";
import { canonicalJson } from "../src/core/storage/hash-chain.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { readAgents } from "../src/core/application/view/roster-read.ts";
import { readAssignOptions } from "../src/core/application/view/board-lists-read.ts";
import { readPipelineProfile } from "../src/core/application/ops/pipeline-profiles.ts";
import { openRunUsingPair } from "../src/core/orchestration/pipeline/roles.ts";

const ORGANIZATION: RosterOrganization = {
  outside: outsideTemplate, nameKey: roleNameKey, rights: s1Rights, assemble: buildS1Revision, matches: matchesSource, appraise: appraiseDraft,
};

/** Шаблон без трёх прав исполнителя: инструменты в нём не помещаются. */
const NARROW = { base: ["task.view", "workspace.write", "command.run", "thread.send", "task.estimate.set"], denied: ["acceptance.record", "criteria.modify"] };

const MODEL = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const CATALOG: ModelCatalog = {
  models: [{ providerId: "claude-code", modelId: "claude-sonnet-5-6" }, { providerId: "claude-code", modelId: "claude-haiku-5-5" }],
  unreadable: [],
};
const TOOLS = ["result.report", "task.transition"];
const RIGHTS = ["task.view", "workspace.write", "result.report", "task.update", "review.request"];

const FIRST_WIDENED = [
  "change_requirements:forbid", "delivery:either", "host:h1", "isolation:profile:advisory", "isolation:requires_enforced:false",
  "model.reasoning:default", "model.session:{}", "model:claude-code:claude-sonnet-5-6", "node:n1",
  "permission:result.report", "permission:review.request", "permission:task.update", "permission:task.view", "permission:workspace.write",
  "project:*", "workspace:worktree", "write:.",
];

interface Options {
  organization?: RosterOrganization;
  /** Вместо настоящего шаблона `mechanicus`. */
  mechanicus?: typeof NARROW;
  hosts?: readonly string[];
}

interface Send {
  rev?: number;
  /** `null` — команда панели без доказательства. */
  proof?: ProofOpts | null;
  id?: string;
  evidence?: ChannelEvidence;
  scope?: CommandScope;
}

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

function preflight(uow: UnitOfWork, hostId: string, bootId: string, ids: () => string): void {
  const record: PreflightRecord = {
    hostId, env_mode: "P", isolation: "gateway_only", topology_checked: false, evidence_level: "none", method: "unavailable",
    unavailable_on_host: false, reasons: [], facts: {} as never, factsKey: "",
  };
  expect(recordHostPreflight({ uow, nodeId: "n1", bootId, clock: { now: () => 100 }, newId: ids }, {
    preflight: record, collected: { unverified: [], permissions: [], unanswered: [] }, hostProbe: "disabled",
  })).toMatchObject({ ok: true });
}

function harness(options: Options = {}) {
  const uow = createUnitOfWork(st.port, () => null);
  const clock = { now: 10_000 };
  let ids = 0;
  const newId = (): string => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`;
  for (const [key, value] of [["instance_uuid", "u1"], ["node_id", "n1"], ["role", "standalone"], ["persist_gen", "0"], ["key_state", "ok"]]) {
    st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key!, value!]);
  }
  for (const hostId of options.hosts ?? ["h1"]) preflight(uow, hostId, "b1", newId);

  const subjects = createTestSubjects(st, {}, clock);
  const env = { crypto: subjects.ownerProof.crypto, clock, seq: 0, envMode: "P" } as unknown as Env;
  const key = ownerKey(env);
  st.port.run(
    "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-1', 'passphrase_scrypt', ?, ?, NULL, 1, 1, 'seed')",
    [key.public_key, JSON.stringify(KDF)],
  );

  let catalog: ModelCatalog | undefined = CATALOG;
  const guard = createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "p" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createRosterOperations({
    runUsingPair: openRunUsingPair, allowedRoleServers: () => [],
    authorize: authorizeWithGuard(guard), organization: options.organization ?? ORGANIZATION,
    templates: { ...DEPARTMENT_TEMPLATES, ...(options.mechanicus === undefined ? {} : { mechanicus: options.mechanicus }) }, bootId: "b1", catalog: () => catalog,
  }));
  const app: Application = createApplication({
    uow, registry, guard, originNodeId: "n1", now: () => clock.now, newId, reportPersistFailure: () => undefined,
    boundary: subjects.boundary, ownerProof: { ...subjects.ownerProof, nodeId: "n1" },
  });

  let commands = 0;
  const envelope = (name: string, payload: unknown, over: Send = {}) => ({
    command_id: over.id ?? `01930000-0000-7000-9000-${String(++commands).padStart(12, "0")}`, name, scope: over.scope ?? {}, payload,
    issued_at: 1, correlation_id: "c", ...(over.rev === undefined ? {} : { expected_rev: over.rev }),
  });
  const sign = (body: ReturnType<typeof envelope>, over: ProofOpts = {}) => buildProof(env, key, body as unknown as Parameters<typeof buildProof>[2], { node: "n1", ...over });
  const send = (name: string, payload: unknown, over: Send = {}): Result => {
    const body = envelope(name, payload, over);
    return app.execute(body, over.evidence ?? subjects.rpc(over.proof === null ? undefined : sign(body, over.proof)));
  };

  const count = (table: string): number => st.port.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)!.n;
  const domain = () => ["agent_role", "agent_profile", "agent_profile_revision", "agent_profile_revision_source"].map(count);
  const events = (action: string) => st.port.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = ? ORDER BY seq", [action])
    .map((row) => JSON.parse(row.payload_json) as Record<string, unknown>);
  const profile = (id: string) => st.port.get<{ rev: number; current_published_rev: string | null; name: string; slug: string; department: string; kind: string; description: string }>(
    "SELECT rev, current_published_rev, name, slug, department, kind, description FROM agent_profile WHERE id = ?", [id])!;
  const revision = (id: string) => {
    const row = st.port.get<{ state: string; rev_no: number; content_hash: string; supersedes_rev: string | null; body_json: string }>(
      "SELECT state, rev_no, content_hash, supersedes_rev, body_json FROM agent_profile_revision WHERE id = ?", [id])!;
    return { ...row, body: JSON.parse(row.body_json) as AgentProfileRevision };
  };
  return { uow, clock, app, send, envelope, sign, subjects, count, domain, events, profile, revision, newId, setCatalog: (next: ModelCatalog | undefined) => void (catalog = next) };
}
type Harness = ReturnType<typeof harness>;

const refIds = (result: Result): string[] => result.entity_refs.map((ref) => ref.id);
const okOf = (result: Result): Result => {
  expect(result).toMatchObject({ status: "ok" });
  return result;
};
const refused = (code: string, params: object = {}, retryable = false) => ({ status: "rejected", error: { code, retryable, params } });
const denied = (reason: string) => ({ status: "rejected", error: { code: "permission_denied", params: { reason } } });

const ROLE = { name: "Исполнитель", department: "mechanicus", permissions: ["task.view", "workspace.write"] };
const createRole = (h: Harness, over: Partial<typeof ROLE> = {}): string => refIds(okOf(h.send("role.create", { ...ROLE, ...over })))[0]!;

/** Роль и агент сквозного литерала: черновик первой ревизии. */
function agentOf(h: Harness, over: { tools?: string[]; role?: Partial<typeof ROLE> } = {}) {
  const roleId = createRole(h, over.role);
  const [profileId, revisionId] = refIds(okOf(h.send("profile.create", { name: "Механик-1", role_id: roleId, model: MODEL, tools: over.tools ?? TOOLS })));
  return { roleId, profileId: profileId!, revisionId: revisionId! };
}

const publish = (h: Harness, agent: { profileId: string; revisionId: string }, rev: number, grant?: unknown, over: Send = {}) =>
  h.send("profile.publish", { profile_id: agent.profileId, revision_id: agent.revisionId, ...(grant === undefined ? {} : { grant }) }, { ...over, rev });

/** Подтверждение ровно того, что сервер показал в отказе строки 15. */
function grantFrom(result: Result): { content_hash: string; widened: string[] } {
  expect(result).toMatchObject({ error: { code: "grant_expand_required" } });
  const params = result.error!.params as { content_hash: string; widened_json: string };
  return { content_hash: params.content_hash, widened: JSON.parse(params.widened_json) as string[] };
}

/** Первая публикация двумя командами; возвращает подтверждение. */
function published(h: Harness, agent: { profileId: string; revisionId: string }, rev: number) {
  const grant = grantFrom(publish(h, agent, rev));
  okOf(publish(h, agent, rev, grant));
  return grant;
}

const edit = (h: Harness, profileId: string, rev: number, change: object) => refIds(okOf(h.send("profile.edit", { profile_id: profileId, ...change }, { rev })))[1]!;

describe("архив профиля и возврат", () => {
  const setArchive = (h: Harness, profileId: string, archived: boolean, rev: number) =>
    h.send("profile.archive", { profile_id: profileId, archived }, { rev });
  const assignments = () => {
    const result = readAssignOptions(st.port, { allowsTarget: () => true }, { bootId: "b1" }, { taskId: "t" });
    expect(result.ok).toBe(true);
    return result.ok ? result.value.options : undefined;
  };
  const task = () => {
    st.port.run("INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, admission, created_at, updated_at, created_by) VALUES ('n1', 'c', 'controller', 'ключ', 'admitted', 1, 1, 'seed')");
    st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p', 'Проект', 1, 1, 'seed')");
    st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c', 'p', 'Заявка', 'active', 1, 1, 'seed')");
    st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('t', 'c', 'p', 'Работа', 'ready', 'runnable', 1, 1, 'seed')");
  };

  it("архив убирает опубликованного агента из назначений, возврат восстанавливает ту же ревизию", () => {
    const h = harness();
    const agent = agentOf(h);
    published(h, agent, 1);
    const before = h.revision(agent.revisionId);
    task();
    const offered = [{ profileRevisionId: agent.revisionId, profileName: "Механик-1", nodeId: "n1", hostId: "h1" }];
    expect(assignments()).toEqual(offered);
    expect(setArchive(h, agent.profileId, true, 2)).toMatchObject({ status: "ok", new_rev: 3 });
    expect(assignments()).toEqual([]);
    expect(st.port.get("SELECT archived FROM agent_profile WHERE id = ?", [agent.profileId])).toEqual({ archived: 1 });
    expect(setArchive(h, agent.profileId, false, 2)).toMatchObject({ status: "conflict" });
    expect(setArchive(h, agent.profileId, false, 3)).toMatchObject({ status: "ok", new_rev: 4 });
    expect(assignments()).toEqual(offered);
    expect(h.revision(agent.revisionId)).toMatchObject({ state: "published", rev_no: 1, supersedes_rev: null });
    expect(h.revision(agent.revisionId)).toEqual(before);
    expect(h.events("profile.archive")).toEqual([
      { profile_id: agent.profileId, archived: true }, { profile_id: agent.profileId, archived: false },
    ]);
  });

  it("назначение на прежнюю ревизию тоже блокирует архив, выполняемая попытка называет занятость", () => {
    const h = harness();
    task();
    const agent = agentOf(h);
    published(h, agent, 1);
    edit(h, agent.profileId, 2, { model: { ...MODEL, model_id: "claude-haiku-5-5" } });
    st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as', 't', ?, 'n1', '{}', 'offered', 1, 1, 'seed')", [agent.revisionId]);
    expect(setArchive(h, agent.profileId, true, 3)).toMatchObject(refused("profile_assigned"));
    st.port.run("UPDATE assignment SET state = 'active' WHERE id = 'as'");
    st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at', 't', 'as', 1, 'n1', 1, 1, 'running', 1, 1, 'seed')");
    expect(setArchive(h, agent.profileId, true, 3)).toMatchObject(refused("profile_busy"));
    expect(st.port.get("SELECT archived, rev FROM agent_profile WHERE id = ?", [agent.profileId])).toEqual({ archived: 0, rev: 3 });
    st.port.run("UPDATE task SET phase = 'cancelled' WHERE id = 't'");
    expect(setArchive(h, agent.profileId, true, 3)).toMatchObject(refused("profile_busy"));
    st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'at'");
    expect(setArchive(h, agent.profileId, true, 3)).toMatchObject({ status: "ok", new_rev: 4 });
    expect(st.port.get("SELECT id, state FROM assignment")).toEqual({ id: "as", state: "active" });
    expect(st.port.get("SELECT id, execution_state FROM execution_attempt")).toEqual({ id: "at", execution_state: "finished" });
  });

  it("у встроенной пары должен остаться готовый профиль на той же машине", () => {
    const h = harness();
    st.port.run("INSERT INTO agent_role (id, name, name_key, department, permissions_json, created_at, updated_at, created_by) VALUES ('imperium-developer', 'Разработчик', 'разработчик', 'mechanicus', ?, 1, 1, 'imperium')", [JSON.stringify(ROLE.permissions)]);
    const pair = { role: "imperium-developer", model: MODEL };
    const create = (name: string) => {
      const [profileId, revisionId] = refIds(okOf(h.send("profile.create", { name, role_id: pair.role, model: MODEL, tools: TOOLS })));
      const agent = { profileId: profileId!, revisionId: revisionId! };
      published(h, agent, 1);
      return agent;
    };
    const first = create("Первый");
    expect(setArchive(h, first.profileId, true, 2)).toMatchObject(refused("profile_pipeline_required"));
    const second = create("Второй");
    expect(setArchive(h, first.profileId, true, 2)).toMatchObject({ status: "ok" });
    expect(readPipelineProfile(st.port, pair, "h1")).toBe(second.revisionId);
  });

  it.each(["running", "paused", "waiting_owner", "backlog"])("закреплённая версия заявки в %s защищает профиль проверяющего до появления замены", (state) => {
    const h = harness();
    task();
    const agent = agentOf(h);
    published(h, agent, 1);
    const createReplacement = () => {
      const [profileId, revisionId] = refIds(okOf(h.send("profile.create", { name: "Замена", role_id: agent.roleId, model: MODEL, tools: TOOLS })));
      const replacement = { profileId: profileId!, revisionId: revisionId! };
      published(h, replacement, 1);
      return replacement;
    };
    const pinned = { stages: [{ kind: "fanout", roles: [], verify: [{ kind: "agent", role: agent.roleId, model: MODEL }] }] };
    const head = { stages: [{ kind: "owner", key: "done" }] };
    st.port.run("INSERT INTO pipeline (id, name, state, head_version, created_at, updated_at, created_by) VALUES ('line', 'Проверка', 'active', 2, 1, 1, 'seed')");
    for (const [version, definition] of [[1, pinned], [2, head]] as const) {
      st.port.run("INSERT INTO pipeline_version (pipeline_id, version, body_json, created_at, updated_at, created_by) VALUES ('line', ?, ?, 1, 1, 'seed')", [version, JSON.stringify(definition)]);
    }
    st.port.run("INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, created_at, updated_at, created_by) VALUES ('c', 'line', 1, 'imperium/c', ?, 1, 1, 'seed')", [state]);
    expect(setArchive(h, agent.profileId, true, 2)).toMatchObject(refused("profile_run_required", { campaign: "Заявка" }));
    const replacement = createReplacement();
    expect(setArchive(h, agent.profileId, true, 2)).toMatchObject({ status: "ok", new_rev: 3 });
    expect(readPipelineProfile(st.port, { role: agent.roleId, model: MODEL }, "h1")).toBe(replacement.revisionId);
    st.port.run("UPDATE pipeline_run SET state = ? WHERE campaign_id = 'c'", [state === "paused" ? "stopped" : "done"]);
    expect(setArchive(h, replacement.profileId, true, 2)).toMatchObject({ status: "ok", new_rev: 3 });
  });
});

describe("(1) сквозной литерал", () => {
  it("роль, агент, отказ с перечнем, отказы по доказательству, публикация основным ключом на десять минут", () => {
    const h = harness();
    const role = okOf(h.send("role.create", ROLE));
    const roleId = refIds(role)[0]!;
    expect(role.entity_refs).toEqual([{ type: "agent_role", id: roleId, rev: 1 }]);

    const created = okOf(h.send("profile.create", { name: "Механик-1", role_id: roleId, model: MODEL, tools: TOOLS }));
    const [profileId, revisionId] = refIds(created);
    expect(created.entity_refs).toEqual([{ type: "agent_profile", id: profileId, rev: 1 }, { type: "agent_profile_revision", id: revisionId, rev: 1 }]);
    expect(h.profile(profileId!)).toMatchObject({ rev: 1, current_published_rev: null, name: "Механик-1", department: "mechanicus", kind: "specialist", description: "" });
    expect(h.profile(profileId!).slug).toMatch(/^p-[0-9a-f]{16}$/);
    const draft = h.revision(revisionId!);
    expect(draft).toMatchObject({ state: "draft", rev_no: 1, supersedes_rev: null });
    expect(draft.body.authority.permissions.map((p) => p.action)).toEqual(RIGHTS);
    expect(draft.body).toMatchObject({ execution: { hosts: ["h1"], allowed_nodes: ["n1"], workspace: "worktree" }, skills: [], mcp: { grants: [] } });
    expect(st.port.all("SELECT revision_id, role_id, tools_json, host_id, provider_id, model_id FROM agent_profile_revision_source")).toEqual([{
      revision_id: revisionId, role_id: roleId, tools_json: "[\"result.report\",\"task.transition\"]", host_id: "h1",
      provider_id: "claude-code", model_id: "claude-sonnet-5-6",
    }]);

    const agent = { profileId: profileId!, revisionId: revisionId! };
    const before = h.domain();
    const first = publish(h, agent, 1);
    expect(first).toMatchObject(refused("grant_expand_required", { content_hash: draft.content_hash, widened_json: canonicalJson(FIRST_WIDENED) }));
    expect(Object.values(first.error!.params).some(Array.isArray)).toBe(false);
    expect([h.domain(), h.events("profile.publish"), h.revision(revisionId!).state]).toEqual([before, [], "draft"]);

    const grant = grantFrom(publish(h, agent, 1));
    const body = { profile_id: profileId, revision_id: revisionId, grant };
    const approvals = h.count("approval");
    expect(publish(h, agent, 1, grant, { proof: { ttl: 600_001 } })).toMatchObject(denied("proof_ttl_too_long"));
    expect([h.count("approval"), h.revision(revisionId!).state, h.profile(profileId!).rev]).toEqual([approvals, "draft", 1]);

    okOf(publish(h, agent, 1, grant, { proof: { ttl: 600_000 } }));
    // Одна проверка доказательства на оба действия: одна запись о расходе.
    expect(h.count("approval")).toBe(approvals + 1);
    expect(h.revision(revisionId!)).toMatchObject({ state: "published", content_hash: draft.content_hash });
    expect(h.profile(profileId!)).toMatchObject({ rev: 2, current_published_rev: revisionId });
    expect(h.events("profile.publish")).toEqual([{ profile_id: profileId, revision_id: revisionId, content_hash: draft.content_hash, widened: FIRST_WIDENED }]);
  });
});

describe("(2) строки таблицы исходов", () => {
  it.each([
    ["действие в denied шаблона", ["task.view", "acceptance.record"], ["acceptance.record"]],
    ["действие агентам не выдаётся", ["budget.raise"], ["budget.raise"]],
    ["незнакомое действие", ["future:x"], ["future:x"]],
  ])("9: %s → rights_outside_template с перечнем", (_label, permissions, outside) => {
    const h = harness();
    expect(h.send("role.create", { ...ROLE, permissions })).toMatchObject(refused("rights_outside_template", { actions_json: canonicalJson(outside) }));
    expect(h.domain()).toEqual([0, 0, 0, 0]);
  });

  it("9: настоящий шаблон исполнителя не даёт отмену и архивацию (D422)", () => {
    const h = harness();
    expect(h.send("role.create", { ...ROLE, permissions: ["task.view", "task.cancel", "task.archive"] }))
      .toMatchObject(refused("rights_outside_template", { actions_json: "[\"task.archive\",\"task.cancel\"]" }));
  });

  it("9: инструменты вне шаблона — права шире ведомства не выдаются", () => {
    const h = harness({ mechanicus: NARROW });
    const roleId = createRole(h);
    expect(h.send("profile.create", { name: "М", role_id: roleId, model: MODEL, tools: TOOLS }))
      .toMatchObject(refused("rights_outside_template", { actions_json: "[\"result.report\",\"review.request\",\"task.update\"]" }));
    expect(h.domain()).toEqual([1, 0, 0, 0]);
  });

  it("9 при публикации: черновик с правом вне шаблона, созданный в обход сохранения, не публикуется", () => {
    const h = harness();
    const agent = agentOf(h);
    // Роль и черновик переписаны напрямую и согласованы между собой: пересборка из источника такой черновик принимает.
    const permissions = ["task.view", "workspace.write", "acceptance.record"];
    st.port.run("UPDATE agent_role SET permissions_json = ? WHERE id = ?", [canonicalJson(permissions), agent.roleId]);
    const { body } = h.revision(agent.revisionId);
    const forged = buildS1Revision({
      role: { name: ROLE.name, permissions }, tools: TOOLS, hostId: "h1", nodeId: "n1", model: MODEL,
      meta: { id: body.id, profile_id: body.profile_id, rev_no: body.rev_no, created_at: body.created_at, created_by: body.created_by, supersedes_rev: body.supersedes_rev },
    });
    st.port.run("UPDATE agent_profile_revision SET body_json = ?, content_hash = ? WHERE id = ?", [canonicalJson(forged), forged.content_hash, agent.revisionId]);

    const outside = refused("rights_outside_template", { actions_json: "[\"acceptance.record\"]" });
    expect(publish(h, agent, 1)).toMatchObject(outside);
    // Подтверждение владельца права шире шаблона не выдаёт.
    expect(publish(h, agent, 1, { content_hash: forged.content_hash, widened: FIRST_WIDENED })).toMatchObject(outside);
    expect([h.revision(agent.revisionId).state, h.profile(agent.profileId).current_published_rev, h.events("profile.publish")]).toEqual(["draft", null, []]);
  });

  it("T1494-rev п. 2: модель черновика, возвращённая в обход к действующей, — revision_mismatch; правка берёт модель источника", () => {
    const h = harness();
    const agent = agentOf(h);
    published(h, agent, 1);
    const chosen = { provider_id: "claude-code", model_id: "claude-haiku-5-5" };
    const draftId = edit(h, agent.profileId, 2, { model: chosen });
    const next = { profileId: agent.profileId, revisionId: draftId };
    // Тело переписано на действующую модель и пересчитано: расширения относительно действующей ревизии нет.
    const { body } = h.revision(draftId);
    const forged = buildS1Revision({
      role: { name: ROLE.name, permissions: ROLE.permissions }, tools: TOOLS, hostId: "h1", nodeId: "n1", model: MODEL,
      meta: { id: body.id, profile_id: body.profile_id, rev_no: body.rev_no, created_at: body.created_at, created_by: body.created_by, supersedes_rev: body.supersedes_rev },
    });
    st.port.run("UPDATE agent_profile_revision SET body_json = ?, content_hash = ? WHERE id = ?", [canonicalJson(forged), forged.content_hash, draftId]);

    expect(publish(h, next, 3)).toMatchObject(refused("revision_mismatch"));
    expect([h.revision(draftId).state, h.profile(agent.profileId).current_published_rev]).toEqual(["draft", agent.revisionId]);
    edit(h, agent.profileId, 3, { tools: TOOLS });
    expect(h.revision(draftId).body.model).toMatchObject(chosen);
  });

  it("3: имя занято без учёта краевых пробелов и регистра", () => {
    const h = harness();
    createRole(h);
    expect(h.send("role.create", { ...ROLE, name: " исполнитель " })).toMatchObject(refused("role_name_taken"));
    expect(h.count("agent_role")).toBe(1);
  });

  it("4, 5: нет роли, нет профиля", () => {
    const h = harness();
    expect(h.send("profile.create", { name: "М", role_id: "нет", model: MODEL, tools: [] })).toMatchObject(refused("role_not_found"));
    expect(h.send("profile.edit", { profile_id: "нет", tools: [] }, { rev: 1 })).toMatchObject(refused("profile_not_found"));
    expect(h.send("profile.publish", { profile_id: "нет", revision_id: "нет" }, { rev: 1 })).toMatchObject(refused("profile_not_found"));
    const agent = agentOf(h);
    st.port.run("UPDATE agent_profile SET archived = 1");
    expect(publish(h, agent, 1)).toMatchObject(refused("profile_archived"));
  });

  it("7: роль другого ведомства; ревизия без источника требует всех трёх полей (15)", () => {
    const h = harness();
    const agent = agentOf(h);
    const inquisitor = createRole(h, { name: "Инквизитор", department: "inquisition", permissions: ["task.view"] });
    expect(h.send("profile.edit", { profile_id: agent.profileId, role_id: inquisitor }, { rev: 1 })).toMatchObject(refused("department_change_denied"));
    st.port.run("DELETE FROM agent_profile_revision_source");
    expect(h.send("profile.edit", { profile_id: agent.profileId, tools: [] }, { rev: 1 })).toMatchObject(refused("source_required"));
    expect(h.send("profile.edit", { profile_id: agent.profileId, role_id: agent.roleId, model: MODEL }, { rev: 1 })).toMatchObject(refused("source_required"));
    expect(h.profile(agent.profileId).rev).toBe(1);
    edit(h, agent.profileId, 1, { role_id: agent.roleId, model: MODEL, tools: TOOLS });
    expect(h.count("agent_profile_revision_source")).toBe(1);
  });

  it("8: записей две и host не назван; названный без записи; записей нет; запись прошлого запуска не годится", () => {
    const two = harness({ hosts: ["h1", "h2"] });
    const roleId = createRole(two);
    const create = (h: Harness, role: string, host?: string) =>
      h.send("profile.create", { name: "М", role_id: role, model: MODEL, tools: [], ...(host === undefined ? {} : { host_id: host }) });
    expect(create(two, roleId)).toMatchObject(refused("host_required"));
    expect(create(two, roleId, "h9")).toMatchObject(refused("host_unknown"));
    okOf(create(two, roleId, "h2"));
    st.port.run("DELETE FROM host_environment WHERE host_id = 'h1'");
    st.port.run("DELETE FROM host_environment WHERE host_id = 'h2'");
    expect(create(two, roleId)).toMatchObject(refused("host_unknown"));
    preflight(two.uow, "h3", "b0", two.newId);
    expect(create(two, roleId)).toMatchObject(refused("host_unknown"));
    expect(create(two, roleId, "h3")).toMatchObject(refused("host_unknown"));
  });

  it("13: модель вне каталога узла — model_unavailable; провайдер молчит — не «нет», а catalog_unavailable", () => {
    const h = harness();
    const roleId = createRole(h);
    const [profileId, revisionId] = refIds(okOf(h.send("profile.create", { name: "М", role_id: roleId, model: { provider_id: "claude-code", model_id: "claude-opus-5-6" }, tools: [] })));
    const agent = { profileId: profileId!, revisionId: revisionId! };
    expect(publish(h, agent, 1)).toMatchObject(refused("model_unavailable"));
    h.setCatalog({ models: [], unreadable: ["claude-code"] });
    expect(publish(h, agent, 1)).toMatchObject(refused("catalog_unavailable", {}, true));
  });

  it("12: ячейки каталога нет — временный отказ, в журнал команд не сохраняется; повтор того же command_id проходит дальше", () => {
    const h = harness();
    const agent = agentOf(h);
    h.setCatalog(undefined);
    const logged = h.count("command_log");
    const id = "01930000-0000-7000-9000-0000000000c1";
    expect(publish(h, agent, 1, undefined, { id })).toMatchObject(refused("catalog_unavailable", {}, true));
    expect(h.count("command_log")).toBe(logged);
    h.setCatalog(CATALOG);
    expect(publish(h, agent, 1, undefined, { id })).toMatchObject({ error: { code: "grant_expand_required" } });
  });

  it("14: проверка ревизии не прошла — validation_failed, пути строкой (17)", () => {
    const h = harness({ organization: { ...ORGANIZATION, appraise: () => ({ ok: false, code: "validation_failed", paths: ["model.model_id"] }) } });
    expect(publish(h, agentOf(h), 1)).toMatchObject(refused("validation_failed", { paths_json: "[\"model.model_id\"]" }));
  });

  it("1, 2: тело, ревизия команды и область", () => {
    const h = harness();
    const agent = agentOf(h);
    for (const extra of [{ skills: [] }, { mcp: {} }, { permissions: [] }, { slug: "x" }]) {
      expect(h.send("profile.create", { name: "М", role_id: agent.roleId, model: MODEL, tools: [], ...extra })).toMatchObject({ error: { code: "invalid_payload" } });
    }
    expect(h.send("profile.create", { name: "М", role_id: agent.roleId, model: MODEL, tools: ["mcp.call"] })).toMatchObject({ error: { code: "invalid_payload" } });
    expect(h.send("profile.create", { name: "М", role_id: agent.roleId, model: MODEL, tools: ["result.report", "result.report"] })).toMatchObject({ error: { code: "invalid_payload" } });
    expect(h.send("role.create", { ...ROLE, name: "   " })).toMatchObject({ error: { code: "invalid_payload" } });
    expect(h.send("role.create", { ...ROLE, name: "я".repeat(81) })).toMatchObject({ error: { code: "invalid_payload" } });
    expect(h.send("role.create", { ...ROLE, name: "Б", department: "custom:x" })).toMatchObject({ error: { code: "invalid_payload" } });
    expect(h.send("role.create", { ...ROLE, name: "Б", permissions: [] })).toMatchObject({ error: { code: "invalid_payload" } });
    expect(h.send("role.create", { ...ROLE, name: "Б" }, { rev: 1 })).toMatchObject(refused("invalid_payload", { field: "expected_rev" }));
    expect(h.send("profile.edit", { profile_id: agent.profileId }, { rev: 1 })).toMatchObject({ error: { code: "invalid_payload" } });
    expect(h.send("profile.edit", { profile_id: agent.profileId, tools: [] })).toMatchObject(refused("invalid_payload", { field: "expected_rev" }));
    expect(h.send("profile.publish", { profile_id: agent.profileId, revision_id: agent.revisionId })).toMatchObject(refused("invalid_payload", { field: "expected_rev" }));
    for (const scope of [{ project: "p1" }, { campaign: "c1" }, { task: "t1" }, { node: "n1" }]) {
      expect(h.send("role.create", { ...ROLE, name: "Б" }, { scope })).toMatchObject(refused("scope_mismatch"));
    }
    expect(h.domain()).toEqual([1, 1, 1, 1]);
  });
});

describe("(3), (16)–(20) перечень подтверждения — от сервера", () => {
  it("без элемента, с лишним, с повтором, с чужим хэшем — grant_mismatch, публикации нет", () => {
    const h = harness();
    const agent = agentOf(h);
    const grant = grantFrom(publish(h, agent, 1));
    const wrong = [
      { ...grant, widened: grant.widened.slice(1) },
      { ...grant, widened: [...grant.widened, "permission:acceptance.record"] },
      { ...grant, widened: [...grant.widened, grant.widened[0]!] },
      { ...grant, content_hash: "0".repeat(64) },
    ];
    for (const bad of wrong) expect(publish(h, agent, 1, bad)).toMatchObject(refused("grant_mismatch"));
    expect([h.revision(agent.revisionId).state, h.events("profile.publish")]).toEqual(["draft", []]);
    // Порядок в подтверждении не важен: перечень сравнивается как множество.
    okOf(publish(h, agent, 1, { ...grant, widened: [...grant.widened].reverse() }));
  });

  it("(18) цепочка: отказ, его повтор тем же command_id байт в байт, подтверждение новой командой", () => {
    const h = harness();
    const agent = agentOf(h);
    const id = "01930000-0000-7000-9000-0000000000a1";
    const first = publish(h, agent, 1, undefined, { id });
    const again = publish(h, agent, 1, undefined, { id });
    expect(again.error!.params.widened_json).toBe(first.error!.params.widened_json);
    okOf(publish(h, agent, 1, grantFrom(first)));
  });

  it("(19) незнакомая приставка доходит до подтверждения без потери; без неё — grant_mismatch", () => {
    const h = harness({
      organization: {
        ...ORGANIZATION,
        appraise: (...args) => {
          const real = appraiseDraft(...(args as unknown as Parameters<typeof appraiseDraft>));
          return real.ok ? { ...real, widened: [...real.widened, "future:x"].sort() } : real;
        },
      },
    });
    const agent = agentOf(h);
    const grant = grantFrom(publish(h, agent, 1));
    expect(grant.widened).toContain("future:x");
    expect(publish(h, agent, 1, { ...grant, widened: grant.widened.filter((token) => token !== "future:x") })).toMatchObject(refused("grant_mismatch"));
    okOf(publish(h, agent, 1, grant));
  });

  it("(D940) подтверждение без расширения идёт через grant.expand: основной ключ — ok", () => {
    const h = harness();
    const agent = agentOf(h);
    published(h, agent, 1);
    const narrowed = { profileId: agent.profileId, revisionId: edit(h, agent.profileId, 2, { tools: ["result.report"] }) };
    const grant = { content_hash: h.revision(narrowed.revisionId).content_hash, widened: [] };
    expect(publish(h, narrowed, 3, { ...grant, widened: ["permission:task.view"] })).toMatchObject(refused("grant_mismatch"));
    okOf(publish(h, narrowed, 3, grant));
  });
});

describe("(4), (5), (9) расширение против действующей ревизии", () => {
  it("(4) меняется только модель: перечень из её токена, новых действий нет, подтверждение обязательно", () => {
    const h = harness();
    const agent = agentOf(h);
    published(h, agent, 1);
    const next = { profileId: agent.profileId, revisionId: edit(h, agent.profileId, 2, { model: { provider_id: "claude-code", model_id: "claude-haiku-5-5" } }) };
    const answer = publish(h, next, 3);
    expect(answer).toMatchObject(refused("grant_expand_required", { widened_json: "[\"model:claude-code:claude-haiku-5-5\"]" }));
    expect(h.revision(next.revisionId)).toMatchObject({ state: "draft", rev_no: 2, supersedes_rev: agent.revisionId });
    okOf(publish(h, next, 3, grantFrom(publish(h, next, 3))));
    expect(h.profile(agent.profileId)).toMatchObject({ rev: 4, current_published_rev: next.revisionId });
  });

  it("читает модель, узел, права и инструменты черновика и действующей ревизии отдельно", () => {
    const h = harness();
    const agent = agentOf(h);
    published(h, agent, 1);
    edit(h, agent.profileId, 2, { model: { provider_id: "claude-code", model_id: "claude-haiku-5-5" }, tools: ["result.report"] });
    expect(h.uow.read(readAgents)[0]?.comparison).toEqual({
      published: { model: { providerId: "claude-code", modelId: "claude-sonnet-5-6" }, nodes: ["n1"],
        permissions: ["task.view", "workspace.write", "result.report", "task.update", "review.request"], tools: ["result.report", "task.transition"] },
      draft: { model: { providerId: "claude-code", modelId: "claude-haiku-5-5" }, nodes: ["n1"],
        permissions: ["task.view", "workspace.write", "result.report"], tools: ["result.report"] },
    });
  });

  it("(5), (9) сужение публикуется без подтверждения, возврат инструмента его требует; прежние опубликованные не меняются и не архивируются", () => {
    const h = harness();
    const agent = agentOf(h);
    published(h, agent, 1);
    const first = h.revision(agent.revisionId);
    const second = { profileId: agent.profileId, revisionId: edit(h, agent.profileId, 2, { tools: ["result.report"] }) };
    expect(h.revision(second.revisionId)).toMatchObject({ state: "draft", rev_no: 2 });
    expect(h.revision(second.revisionId).body.authority.permissions.map((p) => p.action)).toEqual(["task.view", "workspace.write", "result.report"]);
    okOf(publish(h, second, 3));
    const third = { profileId: agent.profileId, revisionId: edit(h, agent.profileId, 4, { tools: TOOLS }) };
    expect(grantFrom(publish(h, third, 5)).widened).toEqual(["permission:review.request", "permission:task.update"]);
    expect(h.revision(agent.revisionId)).toEqual(first);
    expect(h.revision(second.revisionId).state).toBe("published");
  });

  it("(5) действие самой роли снятие инструмента не убирает", () => {
    const h = harness();
    const agent = agentOf(h, { role: { permissions: ["task.view", "task.update"] } });
    const next = edit(h, agent.profileId, 1, { tools: [] });
    expect(h.revision(next).body.authority.permissions.map((p) => p.action)).toEqual(["task.view", "task.update"]);
  });

  it("review.verify роль называет перечнем прав; агент с предложенными окном правами его не получает (К5, T1575)", () => {
    const h = harness();
    const checker = agentOf(h, { role: { name: "Ревьюер", permissions: ["task.view", "review.verify"] } });
    expect(h.revision(checker.revisionId).body.authority.permissions.map((p) => p.action)).toContain("review.verify");
    const roleId = createRole(h, { permissions: [...DEPARTMENT_TEMPLATES.mechanicus.base] });
    const [, revisionId] = refIds(okOf(h.send("profile.create", { name: "Механик-2", role_id: roleId, model: MODEL, tools: TOOLS })));
    expect(h.revision(revisionId!).body.authority.permissions.map((p) => p.action)).not.toContain("review.verify");
  });

  it("таблица инструментов операции равна таблице сборки", () => {
    const h = harness();
    const roleId = createRole(h);
    for (const tool of Object.keys(S1_TOOL_ACTIONS)) okOf(h.send("profile.create", { name: tool, role_id: roleId, model: MODEL, tools: [tool] }));
  });
});

describe("(6), (8), (21) ревизия записи профиля и гонки", () => {
  it("черновик правится на месте: профиль 2 при rev_no 1; прежняя ревизия команды — rev_conflict", () => {
    const h = harness();
    const agent = agentOf(h);
    expect(edit(h, agent.profileId, 1, { tools: ["result.report"] })).toBe(agent.revisionId);
    expect([h.profile(agent.profileId).rev, h.revision(agent.revisionId).rev_no, h.count("agent_profile_revision")]).toEqual([2, 1, 1]);
    expect(publish(h, agent, 1)).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(publish(h, agent, 2)).toMatchObject({ error: { code: "grant_expand_required" } });
  });

  it("(6) старое подтверждение после правки: с новой ревизией — grant_mismatch, со старой — rev_conflict раньше него", () => {
    const h = harness();
    const agent = agentOf(h);
    const grant = grantFrom(publish(h, agent, 1));
    edit(h, agent.profileId, 1, { tools: ["result.report"] });
    expect(publish(h, agent, 2, grant)).toMatchObject(refused("grant_mismatch"));
    expect(publish(h, agent, 1, grant)).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
  });

  it("(8) вторая публикация того же черновика — revision_not_draft; чужая ревизия — тоже", () => {
    const h = harness();
    const agent = agentOf(h);
    const grant = published(h, agent, 1);
    expect(publish(h, agent, 2, grant)).toMatchObject(refused("revision_not_draft"));
    const other = refIds(okOf(h.send("profile.create", { name: "Другой", role_id: agent.roleId, model: MODEL, tools: [] })));
    expect(publish(h, { profileId: agent.profileId, revisionId: other[1]! }, 2)).toMatchObject(refused("revision_not_draft"));
  });

  it("(10) черновик, не продолжающий действующую ревизию, — revision_not_draft", () => {
    const h = harness();
    const agent = agentOf(h);
    published(h, agent, 1);
    const next = edit(h, agent.profileId, 2, { tools: ["result.report"] });
    // Ссылка на предыдущую потеряна — и в колонке, и в теле: пересборка из источника такое тело приняла бы.
    const { body } = h.revision(next);
    const broken = { ...body, supersedes_rev: null };
    const hash = contentHash(broken);
    st.port.run("UPDATE agent_profile_revision SET supersedes_rev = NULL, body_json = ?, content_hash = ? WHERE id = ?", [canonicalJson({ ...broken, content_hash: hash }), hash, next]);
    expect(publish(h, { profileId: agent.profileId, revisionId: next }, 3)).toMatchObject(refused("revision_not_draft"));
  });

  it("(8) отказ записи события: ревизия осталась черновиком, указатель прежний", () => {
    const h = harness();
    const agent = agentOf(h);
    const grant = grantFrom(publish(h, agent, 1));
    st.port.run("CREATE TRIGGER test_no_event BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'boom'); END");
    expect(publish(h, agent, 1, grant).status).not.toBe("ok");
    expect([h.revision(agent.revisionId).state, h.profile(agent.profileId).current_published_rev, h.profile(agent.profileId).rev]).toEqual(["draft", null, 1]);
  });
});

describe("(7) черновик, изменённый в обход, не публикуется", () => {
  const changes: [string, (body: AgentProfileRevision) => void][] = [
    ["действие", (b) => void b.authority.permissions.push({ action: "acceptance.record" })],
    ["команда", (b) => void b.execution.commands.push("rm -rf")],
    ["узел", (b) => void b.execution.allowed_nodes.push("n2")],
  ];
  it.each(changes)("%s, хэш пересчитан и не пересчитан — revision_mismatch", (_label, change) => {
    for (const rehash of [true, false]) {
      const h = harness();
      const agent = agentOf(h);
      const { body } = h.revision(agent.revisionId);
      change(body);
      const hash = rehash ? contentHash(body) : body.content_hash!;
      st.port.run("UPDATE agent_profile_revision SET body_json = ?, content_hash = ? WHERE id = ?", [canonicalJson({ ...body, content_hash: hash }), hash, agent.revisionId]);
      expect(publish(h, agent, 1)).toMatchObject(refused("revision_mismatch"));
      st.close();
      st = createTestStorage();
      expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    }
  });
});

describe("(11), (12) право и повтор", () => {
  it("(11) без доказательства, агент и автоматизация — отказ; операции вне среза — неизвестны", () => {
    const h = harness();
    expect(h.send("role.create", ROLE, { proof: null })).toMatchObject(denied("assurance_too_low"));
    expect(h.send("role.create", ROLE, { evidence: h.subjects.tool("th-1", "claude-code") })).toMatchObject({ error: { code: "permission_denied" } });
    expect(h.send("role.create", ROLE, { evidence: h.subjects.automation("scheduler") })).toMatchObject({ error: { code: "permission_denied" } });
    for (const name of ["profile.clone", "profile.validate"]) {
      expect(h.send(name, {})).toMatchObject({ error: { code: "unknown_operation" } });
    }
    expect(h.domain()).toEqual([0, 0, 0, 0]);
  });

  it("(12) повтор успешной публикации без каталога — прежний ok; иное тело под тем же id — command_id_reused", () => {
    const h = harness();
    const agent = agentOf(h);
    const grant = grantFrom(publish(h, agent, 1));
    const id = "01930000-0000-7000-9000-0000000000b1";
    const done = okOf(publish(h, agent, 1, grant, { id }));
    h.setCatalog(undefined);
    expect(publish(h, agent, 1, grant, { id })).toEqual(done);
    expect(publish(h, agent, 1, { ...grant, widened: [] }, { id })).toMatchObject({ error: { code: "command_id_reused" } });
    expect(h.events("profile.publish")).toHaveLength(1);
  });

  it("(12) постоянный отказ — одна строка журнала команд, доменных строк и событий не прибавляется", () => {
    const h = harness();
    createRole(h);
    const before = [h.domain(), h.count("event"), h.count("command_log")] as const;
    const id = "01930000-0000-7000-9000-0000000000d1";
    for (let i = 0; i < 2; i += 1) expect(h.send("role.create", ROLE, { id })).toMatchObject(refused("role_name_taken"));
    expect([h.domain(), h.count("event"), h.count("command_log")]).toEqual([before[0], before[1], before[2] + 1]);
  });
});
