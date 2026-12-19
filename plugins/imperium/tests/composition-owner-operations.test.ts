// P3B-03, QA D-02: операции ключа владельца зарегистрированы в реестре с закрытым словарём и защищены правами (permissions.md §2).
import { describe, expect, it } from "vitest";
import { createEnv, KDF, ownerKey, PHRASE_2, RECOVERY_HASH, RECOVERY_HASH_2, T0, RECOVERY_CODE } from "./support/assurance-kit.ts";
import { composeApplication } from "../src/composition/application.ts";
import type { ResolvedActor } from "../src/core/application/envelope.ts";
import type { PermissionSnapshot } from "../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../src/core/application/permissions/vocab.ts";
import { createOwnerOperations, registerOwnerOperations } from "../src/core/application/assurance/key-lifecycle.ts";
import { setupOwner } from "../src/core/application/assurance/setup.ts";

const open = { allow: "all" as const };
const SNAP: PermissionSnapshot = { layers: { organization: open, project: open, role: open, task: open, platform: open }, invariantClass: "ordinary", profileId: "p" };
const owner = (over: Partial<ResolvedActor> = {}): ResolvedActor => ({ kind: "user", id: "owner", via: "ui", assurance: "A2", ...over });

function build(flags: { enabled?: boolean; verified?: boolean } = {}) {
  const env = createEnv();
  const k = ownerKey(env);
  setupOwner({ uow: env.uow, crypto: env.crypto, originNodeId: "n", newId: env.newId }, { public_key: k.public_key, kdf_params: KDF, via: "ui", actor_id: "owner", actor_kind: "user", recovery_hash: RECOVERY_HASH, correlation_id: "c0", now: T0 });
  const c = composeApplication({
    uow: env.uow, originNodeId: "n", now: () => T0, newId: env.newId, reportPersistFailure: () => undefined,
    loadSnapshot: () => SNAP, ownerConfigured: () => true, ownerProofEnabled: flags.enabled ?? true, ownerProofVerified: () => flags.verified ?? true, ownerEnvMode: () => "P",
  });
  registerOwnerOperations(c, createOwnerOperations({ crypto: env.crypto, ownerProofEnabledSince: () => (flags.enabled ?? true ? T0 - 1 : undefined), originNodeId: "n", delegations: env.store, envMode: () => "P", fileCeremonyConfirmed: () => false }));
  let n = 0;
  const cmd = (name: string, payload: unknown) => ({ command_id: `01930000-0000-7000-8000-${String((n += 1)).padStart(12, "0")}`, name, scope: {}, payload, issued_at: T0, correlation_id: "c" });
  const newKey = ownerKey(env, PHRASE_2, { ...KDF, salt: "ffeeddccbbaa99887766554433221100" });
  const keyPayload = { public_key: newKey.public_key, kdf_params: { ...KDF, salt: "ffeeddccbbaa99887766554433221100" } };
  return { c, cmd, keyPayload, env };
}

describe("D-02: регистрация и права", () => {
  it("в закрытом словаре есть пять действий owner.*", () => {
    expect(PERMISSION_ACTIONS.filter((a) => a.startsWith("owner.")).sort()).toEqual([
      "owner.recover.apply", "owner.recover.cancel", "owner.recover.request", "owner.recovery_code.reissue", "owner.rotate",
    ]);
  });
  it("реестр принимает операции; повторная регистрация и регистрация после ready — отказ", () => {
    const { c } = build();
    c.ready();
    expect(() => c.registerOperation("owner.rotate", () => ({ entityRefs: [] }), "owner.rotate")).toThrow();
  });
  it("owner.rotate: владелец с проверенным доказательством через ui — ok", () => {
    const { c, cmd, keyPayload } = build();
    expect(c.application.execute(cmd("owner.rotate", keyPayload), owner()).status).toBe("ok");
  });
  it.each([["cli"], ["tool"], ["federation"]] as const)("owner.rotate через %s → отказ", (via) => {
    const { c, cmd, keyPayload } = build();
    expect(c.application.execute(cmd("owner.rotate", keyPayload), owner({ via })).status).toBe("rejected");
  });
  it("owner.rotate без проверенного доказательства → approval_required; ownerProofEnabled=false → approval_required даже с доказательством", () => {
    const a = build({ verified: false });
    expect(a.c.application.execute(a.cmd("owner.rotate", a.keyPayload), owner())).toMatchObject({ error: { params: { reason: "approval_required" } } });
    const b = build({ enabled: false });
    expect(b.c.application.execute(b.cmd("owner.rotate", b.keyPayload), owner())).toMatchObject({ error: { params: { reason: "approval_required" } } });
  });
  it("агент и автоматизация владельческих операций не получают", () => {
    const { c, cmd, keyPayload } = build();
    for (const actor of [{ kind: "agent", id: "a", via: "tool", assurance: "A1attested", attempt_id: "x" }, { kind: "automation", id: "s", via: "scheduler", assurance: "internal" }] as ResolvedActor[]) {
      expect(c.application.execute(cmd("owner.rotate", keyPayload), actor)).toMatchObject({ status: "rejected", error: { params: { reason: "unknown_action_for_subject" } } });
    }
  });
  it("B-03: owner.recover.request при закрытом ownerProofEnabled закрыт (как cancel и rotate); при открытом — ok через ui, отказ через cli", () => {
    const closed = build({ enabled: false, verified: false });
    const payload = (b: ReturnType<typeof build>) => ({ recovery_code: RECOVERY_CODE, new_recovery_hash: RECOVERY_HASH_2, ...b.keyPayload });
    expect(closed.c.application.execute(closed.cmd("owner.recover.request", payload(closed)), owner({ assurance: "A0" }))).toMatchObject({ status: "rejected", error: { params: { reason: "approval_required" } } });
    const opened = build({ verified: false });
    expect(opened.c.application.execute(opened.cmd("owner.recover.request", payload(opened)), owner({ assurance: "A0" })).status).toBe("ok");
    const viaCli = build({ verified: false });
    expect(viaCli.c.application.execute(viaCli.cmd("owner.recover.request", payload(viaCli)), owner({ assurance: "A0", via: "cli" })).status).toBe("rejected");
  });
  it("owner.recover.request агентом через tool → отказ (субъект)", () => {
    const { c, cmd, keyPayload } = build();
    const agent: ResolvedActor = { kind: "agent", id: "a", via: "tool", assurance: "A1attested", attempt_id: "x" };
    expect(c.application.execute(cmd("owner.recover.request", { recovery_code: RECOVERY_CODE, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload }), agent)).toMatchObject({ status: "rejected" });
  });
  it.each(["owner.rotate", "owner.recovery_code.reissue", "owner.recover.request", "owner.recover.apply", "owner.recover.cancel"])("%s зарегистрирована: не unknown_operation", (name) => {
    const { c, cmd } = build();
    const r = c.application.execute(cmd(name, {}), owner());
    expect(r.error?.code).not.toBe("unknown_operation");
  });
  it("owner.recover.apply без запроса — recovery_not_pending (обработчик достигнут через реестр и guard)", () => {
    const { c, cmd } = build();
    expect(c.application.execute(cmd("owner.recover.apply", {}), owner({ assurance: "A0" }))).toMatchObject({ status: "rejected", error: { code: "recovery_not_pending" } });
  });
});
