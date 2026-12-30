// P3B-02: guard — единая проверка для execute, gateway, ingress, диспетчера; метки среды приёмки (§5в, (9)).
import { describe, expect, it } from "vitest";
import { APPLICATION_KEYS } from "../../i18n/keys/application.ts";
import type { CommandActor } from "../envelope.ts";
import type { GuardRequest } from "../execute.ts";
import { DENY_CODES } from "./effective.ts";
import { check as rawCheck, createPermissionGuard, subjectFromActor, type PermissionSnapshot } from "./guard.ts";
/** Флаги S-03/S-04 открыты: тесты ниже проверяют правила по существу; закрытое состояние по умолчанию — в блоках S2-01. */
const check: typeof rawCheck = (input) => rawCheck({ ownerConfigured: true, ownerProofEnabled: true, ...input });
import type { PermissionLayers } from "./effective.ts";

const open = { allow: "all" as const };
const LAYERS: PermissionLayers = { organization: open, project: open, role: open, task: open, platform: open };
const SNAP: PermissionSnapshot = { layers: LAYERS, invariantClass: "ordinary", profileId: "prof-1", facts: { resultAuthors: [{ actor_id: "someone-else" }] } };
const actor = (over: Partial<CommandActor> = {}): CommandActor => ({ kind: "agent", id: "ag1", via: "tool", assurance: "A1attested", id_permanent: true, ...over });
const run = (a: CommandActor, action: string, o: { attemptId?: string | undefined; snapshot?: PermissionSnapshot | undefined } = { attemptId: "att-1", snapshot: SNAP }) =>
  check({ actor: a, attemptId: o.attemptId, action, scope: {}, now: 5, snapshot: o.snapshot, ownerProofVerified: true });
const noAttempt = { attemptId: undefined, snapshot: SNAP };

describe("check", () => {
  it("нет снимка состояния → отказ snapshot_unavailable", () => {
    expect(run(actor(), "task.view", { attemptId: "att-1", snapshot: undefined })).toEqual({ allowed: false, code: "snapshot_unavailable" });
  });
  it("неизвестное действие → unknown_action", () => {
    expect(run(actor(), "code.write")).toEqual({ allowed: false, code: "unknown_action" });
  });
  it("разрешённое: возвращает действие, класс и слои для permission_json", () => {
    expect(run(actor(), "task.update")).toEqual({
      allowed: true,
      permission: { action: "task.update", class: "operate", layers: ["organization", "project", "role", "task", "platform"] },
    });
  });
  it("агент без попытки теряет A1: operate закрыт, чтение открыто", () => {
    expect(run(actor(), "task.update", noAttempt)).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(run(actor({ assurance: "A1claimed" }), "result.report", noAttempt)).toEqual({ allowed: false, code: "assurance_too_low" });
    expect(run(actor(), "task.view", noAttempt).allowed).toBe(true);
    expect(subjectFromActor(actor(), undefined, SNAP).assurance).toBe("A0");
    expect(subjectFromActor(actor(), "att-1", SNAP).assurance).toBe("A1attested");
  });
  it("(8) агент ACP под чужим threadId (A1claimed) не получает прав профиля", () => {
    for (const a of ["review.verify", "acceptance.record", "task.assign", "mcp.call", "workspace.write"]) {
      expect(run(actor({ assurance: "A1claimed" }), a)).toEqual({ allowed: false, code: "claimed_closed_set" });
    }
  });
});

describe("(9) среда приёмки", () => {
  it("review.verify и acceptance.record несут env_mode исполнителя-приёмщика и метку advisory (агент всегда advisory)", () => {
    for (const mode of ["P", "G"] as const) {
      for (const action of ["review.verify", "acceptance.record"]) {
        const r = run(actor({ env_mode: mode }), action);
        expect(r).toMatchObject({ allowed: true, permission: { action, env_mode: mode, independence: "advisory" } });
      }
    }
  });
  it("метка «с гарантией» — только A2 на экземпляре в режиме Г", () => {
    const owner = actor({ kind: "user", id: "owner", via: "ui", assurance: "A2" });
    const verified = (envMode: "G" | "P") => check({ actor: owner, attemptId: undefined, action: "acceptance.record", scope: {}, now: 5, snapshot: SNAP, ownerProofVerified: true, ownerEnvMode: envMode });
    expect(verified("G")).toMatchObject({ allowed: true, permission: { env_mode: "G", independence: "guaranteed" } });
    expect(verified("P")).toMatchObject({ allowed: true, permission: { env_mode: "P", independence: "advisory" } });
  });
  it("среда исполнителя, не controller: значение берётся из субъекта, а снимок и другие входы его не меняют", () => {
    const withControllerG = { ...SNAP, facts: { resultAuthors: [] } };
    expect(run(actor({ env_mode: "P" }), "review.verify", { attemptId: "att-1", snapshot: withControllerG })).toMatchObject({ permission: { env_mode: "P" } });
  });
  it("без env_mode метку поставить нельзя → env_mode_required", () => {
    expect(run(actor(), "review.verify")).toEqual({ allowed: false, code: "env_mode_required" });
  });
  it("прочие действия env_mode и independence не несут", () => {
    expect(run(actor({ env_mode: "G" }), "task.update")).toEqual({ allowed: true, permission: expect.not.objectContaining({ env_mode: expect.anything() }) });
  });
});

describe("адаптер для execute", () => {
  const request = (action: string, a: CommandActor = actor()): GuardRequest => ({
    action, name: "x.y", actor: a, scope: { project: "p" }, attemptId: "att-1", now: 5, reader: undefined as never,
  });
  it("разрешение: allowed === true и permission", () => {
    const g = createPermissionGuard({ loadSnapshot: () => SNAP }).forExecute;
    expect(g(request("task.view"))).toMatchObject({ allowed: true, permission: { action: "task.view" } });
  });
  it("отказ слоя называет слой в params; код — из закрытого перечня", () => {
    const l: PermissionLayers = { ...LAYERS, role: { allow: [{ action: "task.view" }] } };
    const g = createPermissionGuard({ loadSnapshot: () => ({ ...SNAP, layers: l }) }).forExecute;
    expect(g(request("task.update"))).toEqual({ allowed: false, code: "not_granted", params: { layer: "role" } });
  });
  it("загрузчик получает запрос и может вернуть undefined → отказ", () => {
    let seen: GuardRequest | undefined;
    const g = createPermissionGuard({ loadSnapshot: (r) => ((seen = r), undefined) }).forExecute;
    expect(g(request("task.view"))).toEqual({ allowed: false, code: "snapshot_unavailable" });
    expect(seen?.name).toBe("x.y");
  });
});

describe("F-11: у каждого кода отказа guard есть ключ области application и он доходит до результата", () => {
  const codes = [...DENY_CODES, "guard_invalid", "transport_not_allowed"] as const;
  it("перечень кодов — литерал (13 + guard_invalid + transport_not_allowed)", () => {
    expect(codes).toEqual([
      "unknown_action", "unknown_action_for_subject", "assurance_too_low", "claimed_closed_set", "explicit_deny", "not_granted", "expired",
      "separation_violation", "env_mode_required", "pause_owned_by_owner", "snapshot_unavailable", "approval_required", "identity_not_permanent", "guard_invalid", "transport_not_allowed",
    ]);
  });
  it.each(codes)("%s: execute отдаёт permission_denied с params.reason и ключ причины есть в области", async (code) => {
    const { createTestEvidence } = await import("../../../../tests/support/ops-kit.ts");
    const { createOperationRegistry } = await import("../registry.ts");
    const { createTestStorage } = await import("../../../../tests/support/sqlite-port.ts");
    const { runMigrations } = await import("../../storage/migrate.ts");
    const { MIGRATION_DEFS } = await import("../../storage/migrations/index.ts");
    const { createUnitOfWork } = await import("../../storage/unit-of-work.ts");
    const st = createTestStorage();
    try {
      expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
      const registry = createOperationRegistry();
      registry.registerOperation("task.update", () => ({ entityRefs: [] }), "task.update");
      let n = 1;
      const app = createTestEvidence(st).application({
        uow: createUnitOfWork(st.port, () => null), registry, guard: () => ({ allowed: false, code }), originNodeId: "n", now: () => 1,
        newId: () => `01930000-0000-7000-8000-${String(n++).padStart(12, "0")}`, reportPersistFailure: () => undefined,
      });
      const result = app.execute(
        { command_id: "01930000-0000-7000-8000-0000000000aa", name: "task.update", scope: {}, payload: {}, issued_at: 1, correlation_id: "c" },
        { kind: "agent", id: "a", via: "tool", assurance: "A0" },
      );
      expect(result).toMatchObject({ status: "rejected", error: { code: "permission_denied", i18n_key: "error.permission_denied", params: { reason: code } } });
      expect((APPLICATION_KEYS as readonly string[]).includes(`permission.reason.${result.error?.params.reason}`)).toBe(true);
      expect((APPLICATION_KEYS as readonly string[]).includes(result.error?.i18n_key ?? "")).toBe(true);
    } finally {
      st.close();
    }
  });
});

describe("признак постоянного идентификатора переносится в субъекта права (P3B-05b)", () => {
  it.each([[true, true], [false, false], [undefined, undefined]])("id_permanent=%s → idPermanent=%s", (given, expected) => {
    const unmarked: CommandActor = { kind: "agent", id: "ag1", via: "tool", assurance: "A1attested" };
    const subject = subjectFromActor(given === undefined ? unmarked : { ...unmarked, id_permanent: given }, "att-1", SNAP);
    expect((subject as { idPermanent?: boolean }).idPermanent).toBe(expected);
  });
});

describe("приёмка без признака постоянного идентификатора (P3B-05b)", () => {
  it("с попыткой и независимыми авторами → identity_not_permanent", () => {
    const unmarked: CommandActor = { kind: "agent", id: "ag1", via: "tool", assurance: "A1attested", env_mode: "P" };
    expect(run(unmarked, "review.verify")).toEqual({ allowed: false, code: "identity_not_permanent" });
  });
});
