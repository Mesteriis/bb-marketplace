// P3B-15: `team.limits.set` и `launch.settings.set` через `execute` на настоящей базе, с настоящими границей субъекта,
// сторожем прав и подписью владельца. Ожидания — литералы карточки (таблица исходов, Н4, Н7, Н8, А6) и D870.
import { afterEach, describe, expect, it } from "vitest";
import { buildProof, createEnv, KDF, ownerKey, T0, type Env } from "../../../../tests/support/assurance-kit.ts";
import { agent, ownerChannel, ownerEvidence } from "../../../../tests/support/ops-kit.ts";
import { giveOwnerKey } from "../../../../tests/support/owner-key.ts";
import type { CommandActor, CommandEnvelope, CommandScope } from "../envelope.ts";
import { createApplication } from "../execute.ts";
import { registerCatalogOperations } from "../ops/register.ts";
import { createPermissionGuard, type PermissionSnapshot } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createOperationRegistry } from "../registry.ts";
import { isExposed } from "../transports/exposure.ts";
import { parseRpcCall } from "../transports/rpc-schemas.ts";
import { executorLimit, launchAllowedProjects, launchAttestedProviders, reviewerLimit } from "./team-limits.ts";
import { createTeamOperations } from "./team-limits-ops.ts";

const owners = ownerChannel();
const open = { allow: "all" as const };
const SNAP: PermissionSnapshot = { layers: { organization: open, project: open, role: open, task: open, platform: open }, invariantClass: "ordinary", profileId: "p" };
const OWNER: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
const PANEL_UNSIGNED: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };
/** Кто без права или без доказательства и какую причину отказа получает. */
const DENIED: readonly (readonly [string, CommandActor, string])[] = [
  ["панель без подписи", PANEL_UNSIGNED, "approval_required"],
  ["CLI", { kind: "user", id: "cli", via: "cli", assurance: "A0" }, "assurance_too_low"],
  ["агент attested", agent("executor"), "unknown_action_for_subject"],
  ["автоматизация", { kind: "automation", id: "scheduler", via: "scheduler", assurance: "internal" }, "not_granted"],
];

const envs: Env[] = [];
afterEach(() => {
  for (const env of envs.splice(0)) env.st.close();
});

function world(options: { ownerProofEnabled?: boolean } = {}) {
  const env = createEnv();
  envs.push(env);
  const key = ownerKey(env);
  giveOwnerKey(env.uow, key.public_key, KDF, T0);
  const credentialId = "owner-1";
  const issuer = ownerEvidence(env);
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createTeamOperations());
  const permissions = createPermissionGuard({ loadSnapshot: () => SNAP, ownerConfigured: () => true, ownerProofEnabled: options.ownerProofEnabled ?? true });
  const app = createApplication({
    uow: env.uow, registry, guard: permissions.forExecute, originNodeId: "node-1", now: () => env.clock.now, newId: env.newId,
    reportPersistFailure: () => undefined, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof,
  });
  let n = 0;
  const command = (name: string, payload: unknown, over: { scope?: CommandScope; expected_rev?: number } = {}): CommandEnvelope => ({
    command_id: `01930000-0000-7000-9000-${String((n += 1)).padStart(12, "0")}`, name, scope: over.scope ?? {}, payload, issued_at: T0,
    correlation_id: `c${n}`, ...(over.expected_rev === undefined ? {} : { expected_rev: over.expected_rev }),
  } as CommandEnvelope);
  const send = (envelope: CommandEnvelope, actor: CommandActor = OWNER) => app.execute(envelope, issuer.evidence(actor, envelope));
  const settings = () => Object.fromEntries(env.st.port
    .all<{ key: string; value: string }>("SELECT key, value FROM meta WHERE key >= 'launch.' AND key < 'launch/' OR key >= 'team.' AND key < 'team/' ORDER BY key")
    .map((row) => [row.key, row.value]));
  const events = (action: string) => env.st.port
    .all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = ? ORDER BY seq", [action])
    .map((row) => JSON.parse(row.payload_json) as unknown);
  const seed = (values: Readonly<Record<string, string>>) => {
    for (const [name, value] of Object.entries(values)) {
      env.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [name, value]);
    }
  };
  const bind = (...ids: string[]) => {
    env.st.port.run("INSERT OR IGNORE INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'п', 1, 1, 'seed')");
    for (const id of ids) {
      env.st.port.run(
        "INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, 'p1', 'node-1', ?, 'active', 1, 1, 'seed')",
        [`bind-${id}`, id],
      );
    }
  };
  return { env, key, credentialId, issuer, app, command, send, settings, events, seed, bind };
}
type World = ReturnType<typeof world>;

const limits = (executors: unknown, reviewers: unknown, was: [unknown, unknown] = [5, 3]) =>
  ({ executors, reviewers, expected: { executors: was[0], reviewers: was[1] } });

describe("team.limits.set", () => {
  const set = (w: World, payload: unknown, over = {}) => w.command("team.limits.set", payload, over);

  it("сквозной литерал: запись, событие, повтор и конфликт по новому идентификатору", () => {
    const w = world();
    expect([w.env.uow.read(executorLimit), w.env.uow.read(reviewerLimit)]).toEqual([5, 3]);
    const command = set(w, limits(2, 1));
    const done = w.send(command);
    expect(done.status).toBe("ok");
    expect(w.settings()).toEqual({ "team.max_executors": "2", "team.max_reviewers": "1" });
    expect(w.events("team.limits.set")).toEqual([{ previous: { executors: 5, reviewers: 3 }, current: { executors: 2, reviewers: 1 } }]);
    expect(w.env.uow.read(executorLimit)).toBe(2);
    expect(w.send(command)).toEqual(done);
    expect(w.events("team.limits.set")).toHaveLength(1);
    expect(w.send(set(w, limits(2, 1)))).toMatchObject({ status: "rejected", error: { code: "team_limits_conflict", params: { executors: 2, reviewers: 1 } } });
  });

  it.each(DENIED)("%s — permission_denied, ключей и событий 0", (_name, actor, reason) => {
    const w = world();
    expect(w.send(set(w, limits(2, 2)), actor)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason } } });
    expect([w.settings(), w.events("team.limits.set")]).toEqual([{}, []]);
  });

  it("закрытые операции владельца — approval_required и с доказательством", () => {
    const closed = world({ ownerProofEnabled: false });
    expect(closed.send(set(closed, limits(2, 2)))).toMatchObject({ error: { params: { reason: "approval_required" } } });
    expect(closed.settings()).toEqual({});
  });

  it.each([
    ["executors 0", limits(0, 1)], ["executors 9", limits(9, 1)], ["executors 1.5", limits(1.5, 1)], ['executors "2"', limits("2", 1)],
    ["reviewers 9", limits(1, 9)], ["executors null", limits(null, 1)], ["поле note", { ...limits(2, 1), note: "x" }],
    ["expected 9", limits(2, 1, [9, 1])], ["без expected", { executors: 2, reviewers: 1 }],
  ])("%s — invalid_payload", (_name, payload) => {
    const w = world();
    expect(w.send(set(w, payload))).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
    expect(w.settings()).toEqual({});
  });

  it("expected_rev запрещён; область с ключом — scope_mismatch", () => {
    const w = world();
    expect(w.send(set(w, limits(2, 1), { expected_rev: 0 }))).toMatchObject({ error: { code: "invalid_payload" } });
    expect(w.send(set(w, limits(2, 1), { scope: { project: "p1" } }))).toMatchObject({ error: { code: "scope_mismatch" } });
    expect([w.settings(), w.events("team.limits.set")]).toEqual([{}, []]);
  });

  it("порядок: тело раньше области, область раньше сверки expected", () => {
    const w = world();
    expect(w.send(set(w, limits(9, 1, [5, 5]), { scope: { project: "p1" } }))).toMatchObject({ error: { code: "invalid_payload" } });
    expect(w.send(set(w, limits(2, 1, [5, 5]), { scope: { project: "p1" } }))).toMatchObject({ error: { code: "scope_mismatch" } });
  });

  it.each([[[2, 3]], [[5, 2]]] as const)("expected %j при текущих 5 и 3 — конфликт с текущими", (was) => {
    const w = world();
    expect(w.send(set(w, limits(3, 3, [was[0], was[1]])))).toMatchObject({ error: { code: "team_limits_conflict", params: { executors: 5, reviewers: 3 } } });
    expect(w.settings()).toEqual({});
  });

  it("новые значения равны текущим — ok, записей 0, событие одно", () => {
    const w = world();
    expect(w.send(set(w, limits(5, 3))).status).toBe("ok");
    expect(w.settings()).toEqual({});
    expect(w.events("team.limits.set")).toHaveLength(1);
  });

  it("понижение ниже числа живых идущие попытки не меняет", () => {
    const w = world();
    w.send(set(w, limits(2, 1)));
    w.env.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as1', 't1', 'r', 'node-1', '{}', 'active', 1, 1, 'seed')");
    for (const n of [1, 2]) {
      w.env.st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, 't1', 'as1', ?, 'node-1', 1, 1, 'running', 1, 1, 'seed')", [`a${n}`, n]);
    }
    const attempts = () => w.env.st.port.all("SELECT * FROM execution_attempt ORDER BY id");
    const before = attempts();
    expect(w.send(set(w, limits(1, 1, [2, 1]))).status).toBe("ok");
    expect([w.env.uow.read(executorLimit), attempts()]).toEqual([1, before]);
  });

  it("порченое значение чинится командой с expected null; числом его не угадать (D870)", () => {
    const w = world();
    w.seed({ "team.max_executors": "x" });
    expect(w.send(set(w, limits(2, 1, [1, 3])))).toMatchObject({ error: { code: "team_limits_conflict", params: { executors: null, reviewers: 3 } } });
    expect(w.send(set(w, limits(2, 1, [null, 3]))).status).toBe("ok");
    expect(w.settings()).toEqual({ "team.max_executors": "2", "team.max_reviewers": "1" });
    expect(w.events("team.limits.set")).toEqual([{ previous: { executors: null, reviewers: 3 }, current: { executors: 2, reviewers: 1 } }]);
  });

  it.each([
    ["team.max_executors", "1", [null, 3], { executors: 1, reviewers: 3 }],
    ["team.max_executors", "2", [null, 3], { executors: 2, reviewers: 3 }],
    ["team.max_reviewers", "1", [5, null], { executors: 5, reviewers: 1 }],
    ["team.max_reviewers", "8", [5, null], { executors: 5, reviewers: 8 }],
  ] as const)("expected null при годном %s = %j — конфликт (D878)", (name, raw, was, params) => {
    const w = world();
    w.seed({ [name]: raw });
    expect(w.send(set(w, limits(3, 3, [was[0], was[1]])))).toMatchObject({ error: { code: "team_limits_conflict", params } });
    expect(w.settings()).toEqual({ [name]: raw });
  });

  it.each([
    ["у исполнителей", [null, 3]], ["у проверок", [5, null]], ["у обоих", [null, null]],
  ] as const)("expected null при отсутствующем значении %s проходит (D878)", (_name, was) => {
    const w = world();
    expect(w.send(set(w, limits(2, 3, [was[0], was[1]]))).status).toBe("ok");
    expect(w.settings()).toEqual({ "team.max_executors": "2", "team.max_reviewers": "3" });
    expect(w.events("team.limits.set")).toEqual([{ previous: { executors: 5, reviewers: 3 }, current: { executors: 2, reviewers: 3 } }]);
  });
});

const launch = (over: Record<string, unknown> = {}, expected: Record<string, unknown> = {}) => ({
  permissionMode: "accept-edits", allowedProjects: ["bbp1"], attestedProviders: [], ...over,
  // Пока настройку не сохраняли: разрешён привязанный `bbp1`, подтверждены оба канала (D1181 и D1300).
  expected: { permissionMode: "accept-edits", allowedProjects: ["bbp1"], attestedProviders: ["claude-code", "codex"], ...expected },
});

describe("launch.settings.set", () => {
  const set = (w: World, payload: unknown, over = {}) => w.command("launch.settings.set", payload, over);
  const bound = () => {
    const w = world();
    w.bind("bbp1");
    return w;
  };
  const stored = { "launch.allowed_projects": '["bbp1"]', "launch.attested_providers": "[]", "launch.permission_mode": "accept-edits" };

  it("сквозной литерал: ключи записаны, чтение отдаёт список, событие с прежним и новым", () => {
    const w = bound();
    expect(w.send(set(w, launch())).status).toBe("ok");
    expect(w.settings()).toEqual(stored);
    expect(w.env.uow.read(launchAllowedProjects)).toEqual(["bbp1"]);
    expect(w.events("launch.settings.set")).toEqual([{
      previous: { permissionMode: "accept-edits", allowedProjects: ["bbp1"], attestedProviders: ["claude-code", "codex"] },
      current: { permissionMode: "accept-edits", allowedProjects: ["bbp1"], attestedProviders: [] },
    }]);
  });

  it("при правке режима сохраняется выбранный отдельно Codex", () => {
    const w = bound();
    expect(w.send(set(w, launch({ attestedProviders: ["codex"] }))).status).toBe("ok");
    expect(w.send(set(w, launch({ permissionMode: "auto", attestedProviders: ["codex"] }, { attestedProviders: ["codex"] }))).status).toBe("ok");
    expect(w.settings()["launch.attested_providers"]).toBe('["codex"]');
    expect(w.env.uow.read(launchAttestedProviders)).toEqual(["codex"]);
  });

  it("перечень провайдеров меняется доказательством основного ключа (А6)", () => {
    const w = bound();
    w.send(set(w, launch()));
    const change = launch({ attestedProviders: ["claude-code"] }, { attestedProviders: [] });
    expect(w.send(set(w, change)).status).toBe("ok");
    expect(w.settings()["launch.attested_providers"]).toBe('["claude-code"]');
    expect(w.env.uow.read(launchAttestedProviders)).toEqual(["claude-code"]);
  });

  it.each(DENIED)("%s — permission_denied, ключей 0", (_name, actor, reason) => {
    const w = bound();
    expect(w.send(set(w, launch()), actor)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason } } });
    expect(w.settings()).toEqual({});
  });

  it.each([["bypass"], [""], ["Full"]])("режим %j — permission_mode_invalid раньше прочих отказов тела", (permissionMode) => {
    const w = bound();
    for (const [payload, over] of [
      [launch({ permissionMode }), {}], [launch({ permissionMode, allowedProjects: [""], note: 1 }), {}],
      [launch({ permissionMode }), { expected_rev: 0 }], [launch({ permissionMode }), { scope: { project: "p1" } }],
    ] as const) {
      expect(w.send(set(w, payload, over))).toMatchObject({ error: { code: "permission_mode_invalid" } });
    }
    expect(w.settings()).toEqual({});
  });

  it.each([
    ["семнадцать проектов", launch({ allowedProjects: Array.from({ length: 17 }, (_, i) => `b${i}`) })],
    ["семнадцать одинаковых", launch({ allowedProjects: Array.from({ length: 17 }, () => "bbp1") })],
    ["пустой элемент", launch({ allowedProjects: [""] })],
    ["201 знак", launch({ allowedProjects: ["p".repeat(201)] })],
    ["не строка в списке", launch({ allowedProjects: [1] })],
    ["режим не строка", launch({ permissionMode: 1 })],
    ["чужой провайдер", launch({ attestedProviders: ["acp-x"] })],
    ["повтор провайдера", launch({ attestedProviders: ["claude-code", "claude-code"] })],
    ["провайдер не строка", launch({ attestedProviders: [1] })],
    ["без перечня провайдеров", { permissionMode: "accept-edits", allowedProjects: [], expected: launch().expected }],
    ["лишнее поле", { ...launch(), note: "x" }],
    ["лишнее поле в expected", launch({}, { note: "x" })],
  ])("%s — invalid_payload", (_name, payload) => {
    const w = bound();
    expect(w.send(set(w, payload))).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
    expect(w.settings()).toEqual({});
  });

  it("expected_rev — invalid_payload; область с ключом — scope_mismatch раньше привязки", () => {
    const w = bound();
    expect(w.send(set(w, launch(), { expected_rev: 0 }))).toMatchObject({ error: { code: "invalid_payload" } });
    expect(w.send(set(w, launch({ allowedProjects: ["bbp9"] }), { scope: { project: "p1" } }))).toMatchObject({ error: { code: "scope_mismatch" } });
    expect(w.settings()).toEqual({});
  });

  it("непривязанный проект — launch_project_unbound с идентификатором, раньше сверки expected", () => {
    const w = bound();
    expect(w.send(set(w, launch({ allowedProjects: ["bbp1", "bbp9"] }, { allowedProjects: ["zzz"] }))))
      .toMatchObject({ error: { code: "launch_project_unbound", params: { bb_project_id: "bbp9" } } });
    expect(w.settings()).toEqual({});
  });

  it.each([
    ["режим", { permissionMode: "auto" }], ["проекты", { allowedProjects: [] }], ["провайдеры", { attestedProviders: [] }],
  ])("expected расходится (%s) — launch_settings_conflict с текущими", (_name, expected) => {
    const w = bound();
    expect(w.send(set(w, launch({}, expected)))).toMatchObject({
      error: { code: "launch_settings_conflict", params: { permissionMode: "accept-edits", allowedProjects: '["bbp1"]', attestedProviders: '["claude-code","codex"]' } },
    });
    expect(w.settings()).toEqual({});
  });

  it("список сохраняется без повторов по возрастанию; expected сверяется в том же виде", () => {
    const w = world();
    w.bind("a", "b");
    expect(w.send(set(w, launch({ allowedProjects: ["b", "a", "b"] }, { allowedProjects: ["a", "b"] }))).status).toBe("ok");
    expect(w.settings()["launch.allowed_projects"]).toBe('["a","b"]');
    expect(w.send(set(w, launch({ permissionMode: "auto", allowedProjects: ["a", "b"] }, { allowedProjects: ["b", "a"], attestedProviders: [] }))).status).toBe("ok");
    expect(w.settings()["launch.permission_mode"]).toBe("auto");
  });

  it("значения равны текущим — ok, записей 0", () => {
    const w = bound();
    expect(w.send(set(w, launch({ attestedProviders: ["claude-code", "codex"] }))).status).toBe("ok");
    expect(w.settings()).toEqual({});
    expect(w.events("launch.settings.set")).toHaveLength(1);
  });

  it("смена настройки не трогает идущие попытки и привязки", () => {
    const w = bound();
    const tables = () => ["execution_attempt", "project_binding", "outbox"].map((t) => w.env.st.port.all(`SELECT * FROM ${t}`));
    const before = tables();
    w.send(set(w, launch({ permissionMode: "full" })));
    expect(tables()).toEqual(before);
  });

  it.each([
    ["launch.allowed_projects", { allowedProjects: null, attestedProviders: '["claude-code","codex"]' }],
    ["launch.attested_providers", { allowedProjects: '["bbp1"]', attestedProviders: null }],
  ])("порченый %s в конфликте — негодный (null), а не пустой список (ревью T1469)", (key, lists) => {
    const w = bound();
    w.seed({ [key]: "x" });
    expect(w.send(set(w, launch({}, { permissionMode: "auto" })))).toMatchObject({
      error: { code: "launch_settings_conflict", params: { permissionMode: "accept-edits", ...lists } },
    });
    expect(w.settings()).toEqual({ [key]: "x" });
  });

  it("порченые значения чинятся командой: негодный режим называется в expected как есть, порченые списки — пустыми", () => {
    const w = world();
    w.seed({ "launch.permission_mode": "bypass", "launch.allowed_projects": "x", "launch.attested_providers": '["acp-x"]' });
    const repair = launch({ allowedProjects: [] }, { permissionMode: "bypass", allowedProjects: [], attestedProviders: [] });
    expect(w.send(set(w, repair)).status).toBe("ok");
    expect(w.settings()).toEqual({ "launch.allowed_projects": "[]", "launch.attested_providers": "[]", "launch.permission_mode": "accept-edits" });
  });

  it("порченый список заменяется даже равным прочитанному: порча не остаётся в базе", () => {
    const w = world();
    w.seed({ "launch.allowed_projects": "x" });
    expect(w.send(set(w, launch({ allowedProjects: [] }, { allowedProjects: [] }))).status).toBe("ok");
    expect(w.settings()["launch.allowed_projects"]).toBe("[]");
  });
});

describe("каналы", () => {
  it.each(["team.limits.set", "launch.settings.set"])("%s: только rpc", (name) => {
    expect([isExposed(name, "rpc"), isExposed(name, "cli"), isExposed(name, "tool")]).toEqual([true, false, false]);
  });

  it("схема панели пропускает негодный режим и expected null: отказ называет обработчик", () => {
    const ids = { now: () => T0, newCommandId: () => "01930000-0000-7000-9000-000000000999" };
    const input = (payload: unknown) => ({ command_id: "01930000-0000-7000-9000-000000000998", scope: {}, payload });
    expect(parseRpcCall("launch.settings.set", input(launch({ permissionMode: "bypass" })), ids).ok).toBe(true);
    expect(parseRpcCall("team.limits.set", input(limits(2, 1, [null, 1])), ids).ok).toBe(true);
    expect(parseRpcCall("team.limits.set", input({ ...limits(2, 1), note: "x" }), ids).ok).toBe(false);
    expect(parseRpcCall("launch.settings.set", input({ ...launch(), note: "x" }), ids).ok).toBe(false);
  });
});
