// P3B-03, третий заход (T313): матрица «флаг ownerProofEnabled × состояние ключа × ожидающее восстановление × операция владельца».
// Исходы — литералы по ADR-0011 §2.3 п.3, §2.4, §4 и permissions.md §2: при закрытом флаге или без ключа закрыты ВСЕ операции
// владельца (включая восстановление): держатель одного кода не получает ключ там, где владелец не может отменить.
import { describe, expect, it } from "vitest";
import { count, createEnv, KDF, ownerKey, PHRASE_2, RECOVERY_CODE, RECOVERY_HASH, RECOVERY_HASH_2, T0 } from "./support/assurance-kit.ts";
import { composeApplication } from "../src/composition/application.ts";
import type { ResolvedActor } from "../src/core/application/envelope.ts";
import type { PermissionSnapshot } from "../src/core/application/permissions/guard.ts";
import { createOwnerOperations, registerOwnerOperations } from "../src/core/application/assurance/key-lifecycle.ts";
import { setupOwner } from "../src/core/application/assurance/setup.ts";

const open = { allow: "all" as const };
const SNAP: PermissionSnapshot = { layers: { organization: open, project: open, role: open, task: open, platform: open }, invariantClass: "ordinary", profileId: "p" };
const SALT2 = "ffeeddccbbaa99887766554433221100";

// [флаг, ключ, ожидающее восстановление, операция, статус, код отказа или причина guard, ожидающее восстановление после]
const MATRIX: readonly (readonly [string, string, string, string, string, string, string])[] = [
  ["off", "unconfigured", "none", "owner.rotate", "rejected", "approval_required", "none"],
  ["off", "unconfigured", "none", "owner.recovery_code.reissue", "rejected", "approval_required", "none"],
  ["off", "unconfigured", "none", "owner.recover.cancel", "rejected", "approval_required", "none"],
  ["off", "unconfigured", "none", "owner.recover.request", "rejected", "approval_required", "none"],
  ["off", "unconfigured", "none", "owner.recover.apply", "rejected", "approval_required", "none"],
  ["off", "unconfigured", "pending", "owner.rotate", "rejected", "approval_required", "pending"],
  ["off", "unconfigured", "pending", "owner.recovery_code.reissue", "rejected", "approval_required", "pending"],
  ["off", "unconfigured", "pending", "owner.recover.cancel", "rejected", "approval_required", "pending"],
  ["off", "unconfigured", "pending", "owner.recover.request", "rejected", "approval_required", "pending"],
  ["off", "unconfigured", "pending", "owner.recover.apply", "rejected", "approval_required", "pending"],
  ["off", "configured", "none", "owner.rotate", "rejected", "approval_required", "none"],
  ["off", "configured", "none", "owner.recovery_code.reissue", "rejected", "approval_required", "none"],
  ["off", "configured", "none", "owner.recover.cancel", "rejected", "approval_required", "none"],
  ["off", "configured", "none", "owner.recover.request", "rejected", "approval_required", "none"],
  ["off", "configured", "none", "owner.recover.apply", "rejected", "approval_required", "none"],
  ["off", "configured", "pending", "owner.rotate", "rejected", "approval_required", "pending"],
  ["off", "configured", "pending", "owner.recovery_code.reissue", "rejected", "approval_required", "pending"],
  ["off", "configured", "pending", "owner.recover.cancel", "rejected", "approval_required", "pending"],
  ["off", "configured", "pending", "owner.recover.request", "rejected", "approval_required", "pending"],
  ["off", "configured", "pending", "owner.recover.apply", "rejected", "approval_required", "pending"],
  ["on", "unconfigured", "none", "owner.rotate", "rejected", "approval_required", "none"],
  ["on", "unconfigured", "none", "owner.recovery_code.reissue", "rejected", "approval_required", "none"],
  ["on", "unconfigured", "none", "owner.recover.cancel", "rejected", "approval_required", "none"],
  ["on", "unconfigured", "none", "owner.recover.request", "rejected", "approval_required", "none"],
  ["on", "unconfigured", "none", "owner.recover.apply", "rejected", "approval_required", "none"],
  ["on", "unconfigured", "pending", "owner.rotate", "rejected", "approval_required", "pending"],
  ["on", "unconfigured", "pending", "owner.recovery_code.reissue", "rejected", "approval_required", "pending"],
  ["on", "unconfigured", "pending", "owner.recover.cancel", "rejected", "approval_required", "pending"],
  ["on", "unconfigured", "pending", "owner.recover.request", "rejected", "approval_required", "pending"],
  ["on", "unconfigured", "pending", "owner.recover.apply", "rejected", "approval_required", "pending"],
  ["on", "configured", "none", "owner.rotate", "ok", "", "none"],
  ["on", "configured", "none", "owner.recovery_code.reissue", "ok", "", "none"],
  ["on", "configured", "none", "owner.recover.cancel", "rejected", "recovery_not_pending", "none"],
  ["on", "configured", "none", "owner.recover.request", "ok", "", "pending"],
  ["on", "configured", "none", "owner.recover.apply", "rejected", "recovery_not_pending", "none"],
  ["on", "configured", "pending", "owner.rotate", "ok", "", "none"],
  ["on", "configured", "pending", "owner.recovery_code.reissue", "ok", "", "none"],
  ["on", "configured", "pending", "owner.recover.cancel", "ok", "", "none"],
  ["on", "configured", "pending", "owner.recover.request", "rejected", "recovery_pending", "pending"],
  ["on", "configured", "pending", "owner.recover.apply", "rejected", "recovery_too_early", "pending"],
];

describe.each(["admin", "recovery"] as const)("матрица операций владельца (%s)", (group) => {
  const rows = MATRIX.filter((r) => (r[3] === "owner.recover.request" || r[3] === "owner.recover.apply") === (group === "recovery"));
  it.each(rows)("флаг %s, ключ %s, ожидание %s, %s → %s %s, после: ожидание %s", (enabled, key, pending, op, status, code, pendingAfter) => {
    const env = createEnv();
    const k = ownerKey(env);
    if (key === "configured") {
      setupOwner({ uow: env.uow, crypto: env.crypto, originNodeId: "n", newId: env.newId }, { public_key: k.public_key, kdf_params: KDF, via: "ui", actor_id: "owner", actor_kind: "user", recovery_hash: RECOVERY_HASH, correlation_id: "c0", now: T0 });
    }
    const newKey = ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 });
    if (pending === "pending") {
      env.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('owner_recovery_pending', ?, ?, ?, 't')", [
        JSON.stringify({ public_key: newKey.public_key, kdf_params: { ...KDF, salt: SALT2 }, base_credential_id: "owner-1", new_recovery_hash: RECOVERY_HASH_2, requested_at: T0 - 1000, effective_at: T0 + 3_600_000 }), T0, T0,
      ]);
    }
    const isOn = enabled === "on";
    const c = composeApplication({
      uow: env.uow, originNodeId: "n", now: () => T0, newId: env.newId, reportPersistFailure: () => undefined, loadSnapshot: () => SNAP,
      ownerConfigured: () => key === "configured", ownerProofEnabled: isOn, ownerProofVerified: () => true, ownerEnvMode: () => "P",
    });
    registerOwnerOperations(c, createOwnerOperations({ crypto: env.crypto, originNodeId: "n", delegations: env.store, envMode: () => "P", fileCeremonyConfirmed: () => false, ownerProofEnabledSince: () => (isOn ? T0 - 10_000 : undefined) }));
    const actor: ResolvedActor = group === "admin" ? { kind: "user", id: "owner", via: "ui", assurance: "A2" } : { kind: "user", id: "owner", via: "ui", assurance: "A0" };
    const keyPayload = { public_key: newKey.public_key, kdf_params: { ...KDF, salt: SALT2 } };
    const payload: Record<string, unknown> = {
      "owner.rotate": { ...keyPayload, new_recovery_hash: RECOVERY_HASH_2 }, "owner.recovery_code.reissue": { new_recovery_hash: RECOVERY_HASH_2 }, "owner.recover.cancel": {},
      "owner.recover.request": { recovery_code: RECOVERY_CODE, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload }, "owner.recover.apply": {},
    };
    const r = c.application.execute({ command_id: "01930000-0000-7000-8000-000000000001", name: op, scope: {}, payload: payload[op], issued_at: T0, correlation_id: "c" }, actor);
    expect(r.status).toBe(status);
    if (status === "rejected") expect(code === "approval_required" ? r.error?.params.reason : r.error?.code).toBe(code);
    expect(count(env, "meta", "key='owner_recovery_pending'") === 1 ? "pending" : "none").toBe(pendingAfter);
  });
});

describe("матрица: размер", () => {
  it("2 × 2 × 2 × 5 = 40 ячеек", () => {
    expect(MATRIX.length).toBe(40);
  });
});
