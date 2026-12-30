// P3B-03: гейт OwnerProof после реализации механизма (T257 N-01, N-02, N-03; permissions.md §5, §5а, §5в; ADR-0011 §2.2).
import { describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import type { GuardRequest } from "../execute.ts";
import type { PermissionLayers } from "./effective.ts";
import { check as rawCheck, createPermissionGuard, subjectFromActor, type PermissionSnapshot } from "./guard.ts";
/** Флаги S-03/S-04 открыты: тесты ниже проверяют правила по существу; закрытое состояние по умолчанию — в блоках S2-01. */
const check: typeof rawCheck = (input) => rawCheck({ ownerConfigured: true, ownerProofEnabled: true, ...input });
import { PERMISSION_ACTIONS } from "./vocab.ts";

const open = { allow: "all" as const };
/** Факты команды, доказательство владельца которой проверено в режиме П. */
const PROVEN = { commandId: "c-1", requestHash: "h-1", assurance: "A2", basis: undefined, ownerProof: { envMode: "P", kind: "primary", not_after: 5 } } as const;
const L: PermissionLayers = { organization: open, project: open, role: open, task: open, platform: open };
const snap = (over: Partial<PermissionSnapshot> = {}): PermissionSnapshot => ({
  layers: L, invariantClass: "ordinary", profileId: "prof-b", facts: { resultAuthors: [{ profile_id: "prof-a", attempt_id: "att-a" }], pause: null, taskAuthor: { actor_id: "z" } }, ...over,
});
const owner = (over: Partial<CommandActor> = {}): CommandActor => ({ kind: "user", id: "owner", via: "ui", assurance: "A2", env_mode: "P", ...over });
const agent = (assurance: CommandActor["assurance"], over: Partial<CommandActor> = {}): CommandActor => ({ kind: "agent", id: "ag", via: "tool", assurance, env_mode: "P", id_permanent: true, ...over });
const run = (actor: CommandActor, action: string, o: { proof?: boolean; ownerEnv?: "P" | "G"; attemptId?: string | undefined; snapshot?: PermissionSnapshot } = {}) =>
  check({ actor, attemptId: "attemptId" in o ? o.attemptId : "att-b", action, scope: {}, now: 5, snapshot: o.snapshot ?? snap(), ...(o.proof === undefined ? {} : { ownerProofVerified: o.proof }), ...(o.ownerEnv === undefined ? {} : { ownerEnvMode: o.ownerEnv }) });

describe("N-01: A2 без проверенного OwnerProof понижается до A0", () => {
  it("subjectFromActor: A2 без доказательства → A0; с доказательством → A2", () => {
    expect(subjectFromActor(owner(), undefined, snap()).assurance).toBe("A0");
    expect(subjectFromActor(owner(), undefined, snap(), true).assurance).toBe("A2");
  });
  it.each(["task.resume", "profile.publish", "task.update", "task.create"])("user/A2 без доказательства: %s → assurance_too_low", (action) => {
    expect(run(owner(), action, { attemptId: undefined })).toEqual({ allowed: false, code: "assurance_too_low" });
  });
  it("user/A2 с доказательством: task.resume и profile.publish разрешены", () => {
    expect(run(owner(), "task.resume", { attemptId: undefined, proof: true }).allowed).toBe(true);
    expect(run(owner(), "profile.publish", { attemptId: undefined, proof: true }).allowed).toBe(true);
  });
  it("чтение и ограничивающие действия остаются доступны непроверенному A2 (как A0)", () => {
    for (const a of ["task.view", "task.pause", "campaign.pause", "request_stop", "comment.add"]) expect(run(owner(), a, { attemptId: undefined }).allowed, a).toBe(true);
  });
  it("govern/admin без доказательства — approval_required (код сохранён)", () => {
    expect(run(owner(), "grant.expand", { attemptId: undefined })).toEqual({ allowed: false, code: "approval_required" });
    expect(run(owner(), "change.decide", { attemptId: undefined })).toEqual({ allowed: false, code: "approval_required" });
  });
  it("execute-guard: тот же результат, проверенное доказательство в фактах открывает A2", () => {
    const req = (action: string): GuardRequest => ({ action, name: "x.y", actor: owner(), scope: {}, attemptId: undefined, now: 5, reader: undefined as never });
    const g = createPermissionGuard({ loadSnapshot: () => snap() });
    expect(g.forExecute(req("task.resume"))).toEqual({ allowed: false, code: "assurance_too_low" });
    const g2 = createPermissionGuard({ loadSnapshot: () => snap(), ownerConfigured: () => true, ownerProofEnabled: true });
    expect(g2.forExecute({ ...req("task.resume"), facts: PROVEN }).allowed).toBe(true);
  });
});

describe("N-02: приёмка A1 attested без OwnerProof; A2 — только с доказательством", () => {
  it.each(["review.verify", "acceptance.record"])("%s: agent A1 attested, другая идентичность, без доказательства → разрешено, независимость advisory", (action) => {
    expect(run(agent("A1attested"), action)).toEqual({
      allowed: true,
      permission: { action, class: "govern", layers: ["organization", "project", "role", "task", "platform"], env_mode: "P", independence: "advisory" },
    });
  });
  it("автор приёмки (тот же профиль) — separation_violation, доказательство роли не меняет", () => {
    expect(run(agent("A1attested", {}), "review.verify", { snapshot: snap({ profileId: "prof-a" }) })).toEqual({ allowed: false, code: "separation_violation" });
  });
  it.each(["review.verify", "acceptance.record"])("%s: user A2 без доказательства → approval_required; с доказательством в режиме Г → guaranteed", (action) => {
    expect(run(owner(), action, { attemptId: undefined })).toEqual({ allowed: false, code: "approval_required" });
    const r = run(owner({ env_mode: "G" }), action, { attemptId: undefined, proof: true, ownerEnv: "G" });
    expect(r).toMatchObject({ allowed: true, permission: { env_mode: "G", independence: "guaranteed" } });
  });
  it("A1 attested никогда не получает остальные govern и admin", () => {
    for (const a of ["change.decide", "requirement.modify", "special.assassinorum.authorize"]) {
      expect(run(agent("A1attested"), a, { proof: true }), a).toEqual({ allowed: false, code: "assurance_too_low" });
    }
    expect(run(agent("A1attested"), "grant.expand", { proof: true })).toEqual({ allowed: false, code: "unknown_action_for_subject" });
  });
  it("A1 claimed не получает приёмку", () => {
    expect(run(agent("A1claimed"), "review.verify", { proof: true })).toEqual({ allowed: false, code: "claimed_closed_set" });
  });
  it("зависимость ownerConfigured=false (режим unconfigured) закрывает приёмку агента и govern/admin", () => {
    const req: GuardRequest = { action: "review.verify", name: "x.y", actor: agent("A1attested"), scope: {}, attemptId: "att-b", now: 5, reader: undefined as never };
    expect(createPermissionGuard({ loadSnapshot: () => snap(), ownerConfigured: () => false }).forExecute(req)).toEqual({ allowed: false, code: "approval_required" });
    expect(createPermissionGuard({ loadSnapshot: () => snap(), ownerConfigured: () => true, ownerProofEnabled: true }).forExecute(req).allowed).toBe(true);
    const obs: GuardRequest = { ...req, action: "task.view" };
    expect(createPermissionGuard({ loadSnapshot: () => snap(), ownerConfigured: () => false }).forExecute(obs).allowed).toBe(true);
  });
});

describe("метка подтверждения владельца в разрешении govern/admin (ADR-0011 §0)", () => {
  it("A2 в режиме П — advisory с ключом «не гарантировано»; в режиме Г — owner_secret", () => {
    expect(run(owner(), "grant.expand", { attemptId: undefined, proof: true, ownerEnv: "P" })).toMatchObject({
      allowed: true, permission: { env_mode: "P", owner_level: "advisory", caveat_key: "assurance.level.advisory" },
    });
    expect(run(owner({ env_mode: "G" }), "grant.expand", { attemptId: undefined, proof: true, ownerEnv: "G" })).toMatchObject({
      allowed: true, permission: { env_mode: "G", owner_level: "owner_secret", caveat_key: "assurance.level.owner_secret" },
    });
  });
  it("A2 govern/admin без env_mode → env_mode_required (метка обязательна)", () => {
    const a = owner();
    const { env_mode: _drop, ...bare } = a;
    expect(run(bare as CommandActor, "grant.expand", { attemptId: undefined, proof: true })).toEqual({ allowed: false, code: "env_mode_required" });
  });
});

describe("A1 claimed — закрытый набор (permissions.md §5а), литерал", () => {
  const CLOSED = [
    "task.view", "campaign.view", "history.view", "journal.view", "node.view", "comment.add", "context.request", "change.create",
    "task.pause", "campaign.pause", "freeze_new", "request_stop", "result.report",
  ];
  it("разрешены ровно действия набора; всё остальное закрыто", () => {
    const allowed = PERMISSION_ACTIONS.filter((a) => run(agent("A1claimed"), a, { proof: true }).allowed);
    expect([...allowed].sort()).toEqual([...CLOSED].sort());
  });
});

describe("форма requestInput — только уведомление; автосогласия нет", () => {
  it("govern от A2 без доказательства остаётся закрытым, сколько бы времени ни прошло", () => {
    for (const now of [5, 5 + 86_400_000, 5 + 10 * 86_400_000]) {
      expect(check({ actor: owner(), attemptId: undefined, action: "grant.expand", scope: {}, now, snapshot: snap() })).toEqual({ allowed: false, code: "approval_required" });
    }
  });
});

describe("транспорты: govern без подписи отклонён, CLI не даёт разрешающих действий (ADR11:ASR-T6, N-07)", () => {
  const GOVERN_ADMIN = PERMISSION_ACTIONS.filter((a) => ["change.decide", "requirement.modify", "criteria.modify", "review.verify", "acceptance.record",
    "special.assassinorum.authorize", "upstream.accept", "release.publish", "node.admit", "grant.expand", "budget.raise"].includes(a));
  const transports: [string, CommandActor][] = [
    ["ui (RPC)", owner({ via: "ui" })],
    ["cli", owner({ via: "cli" })],
    ["tool (MCP)", agent("A1claimed", { via: "tool" })],
    ["federation", { kind: "peer_node", id: "n2", via: "federation", assurance: "A0" }],
  ];
  it.each(transports)("%s: ни одно govern/admin без подписи не разрешено", (_name, actor) => {
    for (const action of GOVERN_ADMIN) expect(run(actor, action, { attemptId: actor.kind === "agent" ? "att-b" : undefined }).allowed, action).toBe(false);
  });
  it("CLI: даже при проверенном доказательстве и заявленном A2 доступен только набор A0 (литерал)", () => {
    const A0 = ["task.view", "campaign.view", "history.view", "journal.view", "node.view", "comment.add", "context.request", "change.create", "task.pause", "campaign.pause", "freeze_new", "request_stop"];
    for (const actor of [owner({ via: "cli" }), agent("A1attested", { via: "cli" })]) {
      const allowed = PERMISSION_ACTIONS.filter((a) => run(actor, a, { proof: true }).allowed);
      expect([...allowed].sort(), actor.kind).toEqual([...A0].sort());
    }
  });
});

describe("(9) ответ формы requestInput не даёт A2 (S-11): путь через execute и реальную БД", () => {
  it("команда A2 без проверенного доказательства (ответ формы approved:true) → approval_required, обработчик не вызван, approval нет", async () => {
    const { createEnv, count } = await import("../../../../tests/support/assurance-kit.ts");
    const { createTestEvidence } = await import("../../../../tests/support/ops-kit.ts");
    const { createOperationRegistry } = await import("../registry.ts");
    const env = createEnv();
    let called = 0;
    const registry = createOperationRegistry();
    registry.registerOperation("grant.go", () => { called += 1; return { entityRefs: [] }; }, "grant.expand");
    const guard = createPermissionGuard({ loadSnapshot: () => snap(), ownerConfigured: () => true, ownerProofEnabled: true });
    const app = createTestEvidence(env.st).application({ uow: env.uow, registry, guard: guard.forExecute, originNodeId: "n", now: () => 5, newId: env.newId, reportPersistFailure: () => undefined });
    const r = app.execute({ command_id: "01930000-0000-7000-8000-000000000001", name: "grant.go", scope: {}, payload: { approved: true }, issued_at: 1, correlation_id: "c" }, owner({ assurance: "A0" }));
    expect(r).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "approval_required" } } });
    expect(called).toBe(0);
    expect(count(env, "approval")).toBe(0);
  });
});

describe("S-02: метка «с гарантией» — только из результата проверки доказательства", () => {
  it("actor.env_mode=G, проверка дала P → advisory; actor.env_mode=P, проверка дала G → owner_secret", () => {
    expect(run(owner({ env_mode: "G" }), "grant.expand", { attemptId: undefined, proof: true, ownerEnv: "P" })).toMatchObject({
      allowed: true, permission: { env_mode: "P", owner_level: "advisory", caveat_key: "assurance.level.advisory" },
    });
    expect(run(owner({ env_mode: "P" }), "grant.expand", { attemptId: undefined, proof: true, ownerEnv: "G" })).toMatchObject({
      allowed: true, permission: { env_mode: "G", owner_level: "owner_secret" },
    });
  });
  it("приёмка владельцем: «с гарантией» по среде проверки, не по actor.env_mode", () => {
    expect(run(owner({ env_mode: "G" }), "acceptance.record", { attemptId: undefined, proof: true, ownerEnv: "P" })).toMatchObject({ allowed: true, permission: { independence: "advisory" } });
  });
  it("проверка прошла, среда проверки не названа → env_mode_required (actor.env_mode не подставляется)", () => {
    expect(run(owner({ env_mode: "G" }), "grant.expand", { attemptId: undefined, proof: true })).toEqual({ allowed: false, code: "env_mode_required" });
  });
});

describe("S-03, S-04: отказ по умолчанию", () => {
  const req = (actor: CommandActor): GuardRequest => ({ action: "review.verify", name: "x.y", actor, scope: {}, attemptId: "att-b", now: 5, reader: undefined as never });
  const ownerReq = (action: string): GuardRequest => ({ action, name: "x.y", actor: owner(), scope: {}, attemptId: undefined, now: 5, reader: undefined as never });
  it("без зависимостей govern/admin закрыты всем, включая приёмку агентом и владельца с доказательством", () => {
    const g = createPermissionGuard({ loadSnapshot: () => snap() });
    expect(g.forExecute(req(agent("A1attested")))).toEqual({ allowed: false, code: "approval_required" });
    expect(g.forExecute({ ...ownerReq("grant.expand"), facts: PROVEN })).toEqual({ allowed: false, code: "approval_required" });
  });
  it("ownerConfigured без ownerProofEnabled (ASR-T1…T10 не приняты) — всё ещё закрыто", () => {
    const g = createPermissionGuard({ loadSnapshot: () => snap(), ownerConfigured: () => true });
    expect(g.forExecute({ ...ownerReq("grant.expand"), facts: PROVEN })).toEqual({ allowed: false, code: "approval_required" });
  });
  it("оба условия + проверенное доказательство — открыто; непроверенное — approval_required", () => {
    const open = { loadSnapshot: () => snap(), ownerConfigured: () => true, ownerProofEnabled: true };
    expect(createPermissionGuard(open).forExecute({ ...ownerReq("grant.expand"), facts: PROVEN }).allowed).toBe(true);
    expect(createPermissionGuard(open).forExecute(ownerReq("grant.expand"))).toEqual({ allowed: false, code: "approval_required" });
  });
  it("наблюдение и ограничивающие действия от закрытия не зависят", () => {
    const g = createPermissionGuard({ loadSnapshot: () => snap() });
    expect(g.forExecute({ ...ownerReq("task.view") }).allowed).toBe(true);
    expect(g.forExecute({ ...ownerReq("task.pause") }).allowed).toBe(true);
  });
});

describe("S2-01: PermissionGuard.check без флагов — закрыто (R4)", () => {
  const bare = (actor: CommandActor, action: string, attemptId: string | undefined) =>
    rawCheck({ actor, attemptId, action, scope: {}, now: 5, snapshot: snap(), ownerProofVerified: true, ownerEnvMode: "P" });
  it("приёмка агентом, govern и admin владельца, recovery — approval_required без флагов", () => {
    expect(bare(agent("A1attested"), "review.verify", "att-b")).toEqual({ allowed: false, code: "approval_required" });
    expect(bare(owner(), "grant.expand", undefined)).toEqual({ allowed: false, code: "approval_required" });
    expect(bare(owner({ assurance: "A0" }), "owner.recover.request", undefined)).toEqual({ allowed: false, code: "approval_required" });
  });
  it("только один из двух флагов — всё ещё закрыто", () => {
    for (const flags of [{ ownerConfigured: true }, { ownerProofEnabled: true }, { ownerConfigured: true, ownerProofEnabled: false }, { ownerConfigured: false, ownerProofEnabled: true }]) {
      expect(rawCheck({ actor: owner(), attemptId: undefined, action: "grant.expand", scope: {}, now: 5, snapshot: snap(), ownerProofVerified: true, ownerEnvMode: "P", ...flags })).toEqual({ allowed: false, code: "approval_required" });
    }
  });
  it("наблюдение и ограничивающие действия от флагов не зависят", () => {
    expect(bare(owner({ assurance: "A0" }), "task.view", undefined).allowed).toBe(true);
    expect(bare(owner({ assurance: "A0" }), "task.pause", undefined).allowed).toBe(true);
  });
  it("оба флага — открыто", () => {
    expect(check({ actor: owner(), attemptId: undefined, action: "grant.expand", scope: {}, now: 5, snapshot: snap(), ownerProofVerified: true, ownerEnvMode: "P" }).allowed).toBe(true);
  });
});

describe("приёмщик без признака постоянного идентификатора (P3B-05b)", () => {
  it.each(["review.verify", "acceptance.record"])("A1 attested: %s → identity_not_permanent, с признаком разрешено", (action) => {
    const unmarked: CommandActor = { kind: "agent", id: "ag", via: "tool", assurance: "A1attested", env_mode: "P" };
    expect(run(unmarked, action)).toEqual({ allowed: false, code: "identity_not_permanent" });
    expect(run(agent("A1attested"), action).allowed).toBe(true);
  });
});
