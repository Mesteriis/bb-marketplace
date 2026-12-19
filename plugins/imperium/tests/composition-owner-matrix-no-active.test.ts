// P3B-03b (M-11): дополнение матрицы T313 ячейкой `no_active_credential` («ключ настроен, все ключи отозваны») × флаг × ожидание × операция.
// Операции под подписью владельца без проверенного доказательства (а проверить нечем — ключа нет) и при закрытом флаге → `approval_required` (ADR-0011 §2.3 п.3).
// Исходы — литералы по ADR-0011 §2.4 и карточке P3B-03b: выход из состояния — только `recover.request` → `apply` через 24 часа;
// операции под подписью владельца (rotate, reissue, cancel) закрыты — подписать нечем; при закрытом флаге закрыто всё.
import { describe, expect, it } from "vitest";
import { count, createEnv, KDF, ownerKey, PHRASE_2, RECOVERY_CODE, RECOVERY_HASH, RECOVERY_HASH_2, T0 } from "./support/assurance-kit.ts";
import { composeApplication } from "../src/composition/application.ts";
import type { ResolvedActor } from "../src/core/application/envelope.ts";
import type { PermissionSnapshot } from "../src/core/application/permissions/guard.ts";
import { createOwnerOperations, registerOwnerOperations } from "../src/core/application/assurance/key-lifecycle.ts";
import { ownerState, setupOwner } from "../src/core/application/assurance/setup.ts";

const open = { allow: "all" as const };
const SNAP: PermissionSnapshot = { layers: { organization: open, project: open, role: open, task: open, platform: open }, invariantClass: "ordinary", profileId: "p" };
const SALT2 = "ffeeddccbbaa99887766554433221100";

// [флаг, ожидание, операция, статус, код отказа или причина guard, ожидание после, действующий ключ после]
const MATRIX: readonly (readonly [string, string, string, string, string, string, string])[] = [
  ["on", "none", "owner.rotate", "rejected", "approval_required", "none", ""],
  ["on", "none", "owner.recovery_code.reissue", "rejected", "approval_required", "none", ""],
  ["on", "none", "owner.recover.cancel", "rejected", "approval_required", "none", ""],
  ["on", "none", "owner.recover.request", "ok", "", "pending", ""],
  ["on", "none", "owner.recover.apply", "rejected", "recovery_not_pending", "none", ""],
  ["on", "pending", "owner.rotate", "rejected", "approval_required", "pending", ""],
  ["on", "pending", "owner.recovery_code.reissue", "rejected", "approval_required", "pending", ""],
  ["on", "pending", "owner.recover.cancel", "rejected", "approval_required", "pending", ""],
  ["on", "pending", "owner.recover.request", "rejected", "recovery_pending", "pending", ""],
  ["on", "pending", "owner.recover.apply", "rejected", "recovery_too_early", "pending", ""],
  ["on", "matured", "owner.recover.apply", "ok", "", "none", "owner-2"],
  // созревшее ожидание (F-3 QA): подпись владельца невозможна, «request» видит ожидающий запрос
  ["on", "matured", "owner.rotate", "rejected", "approval_required", "pending", ""],
  ["on", "matured", "owner.recovery_code.reissue", "rejected", "approval_required", "pending", ""],
  ["on", "matured", "owner.recover.cancel", "rejected", "approval_required", "pending", ""],
  ["on", "matured", "owner.recover.request", "rejected", "recovery_pending", "pending", ""],
  ["off", "matured", "owner.rotate", "rejected", "approval_required", "pending", ""],
  ["off", "matured", "owner.recovery_code.reissue", "rejected", "approval_required", "pending", ""],
  ["off", "matured", "owner.recover.cancel", "rejected", "approval_required", "pending", ""],
  ["off", "matured", "owner.recover.request", "rejected", "approval_required", "pending", ""],
  // X1: созревшее ожидание, флаг включён ПОСЛЕ запроса → запрос снят (окно отмены непрерывно не было), ключ не выдан
  ["on", "matured_late_flag", "owner.recover.apply", "ok", "", "none", ""],
  // X3: запрос сделан до отзыва ключей (base = отозванный ключ), к apply действующего нет → key_changed, запрос снят
  ["on", "matured_old_base", "owner.recover.apply", "ok", "", "none", ""],
  // X2 (решение архитектора, T380): испорченную запись заменяет новый request по коду; apply, cancel, rotate, reissue её не трогают
  ["on", "malformed", "owner.recover.request", "ok", "", "pending", ""],
  ["on", "malformed", "owner.recover.apply", "rejected", "recovery_pending_malformed", "pending", ""],
  ["on", "malformed", "owner.recover.cancel", "rejected", "approval_required", "pending", ""],
  ["on", "malformed", "owner.rotate", "rejected", "approval_required", "pending", ""],
  ["on", "malformed", "owner.recovery_code.reissue", "rejected", "approval_required", "pending", ""],
  ["off", "none", "owner.rotate", "rejected", "approval_required", "none", ""],
  ["off", "none", "owner.recovery_code.reissue", "rejected", "approval_required", "none", ""],
  ["off", "none", "owner.recover.cancel", "rejected", "approval_required", "none", ""],
  ["off", "none", "owner.recover.request", "rejected", "approval_required", "none", ""],
  ["off", "none", "owner.recover.apply", "rejected", "approval_required", "none", ""],
  ["off", "pending", "owner.rotate", "rejected", "approval_required", "pending", ""],
  ["off", "pending", "owner.recovery_code.reissue", "rejected", "approval_required", "pending", ""],
  ["off", "pending", "owner.recover.cancel", "rejected", "approval_required", "pending", ""],
  ["off", "pending", "owner.recover.request", "rejected", "approval_required", "pending", ""],
  ["off", "pending", "owner.recover.apply", "rejected", "approval_required", "pending", ""],
  ["off", "matured", "owner.recover.apply", "rejected", "approval_required", "pending", ""],
];

describe("матрица: no_active_credential", () => {
  it.each(MATRIX)("флаг %s, ожидание %s, %s → %s %s; после: ожидание %s, действующий ключ «%s»", (enabled, pending, op, status, code, pendingAfter, activeAfter) => {
    const env = createEnv();
    const k = ownerKey(env);
    setupOwner({ uow: env.uow, crypto: env.crypto, originNodeId: "n", newId: env.newId }, { public_key: k.public_key, kdf_params: KDF, via: "ui", actor_id: "owner", actor_kind: "user", recovery_hash: RECOVERY_HASH, correlation_id: "c0", now: T0 });
    env.st.port.run("UPDATE owner_credential SET revoked_at = ?", [T0 - 1]);
    expect(ownerState(env.st.port)).toBe("no_active_credential");
    const newKey = ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 });
    if (pending !== "none") {
      const effective = pending.startsWith("matured") ? T0 - 1 : T0 + 3_600_000;
      const value = pending === "malformed" ? "{не json" : JSON.stringify({
        public_key: newKey.public_key, kdf_params: { ...KDF, salt: SALT2 }, base_credential_id: pending === "matured_old_base" ? "owner-1" : "",
        new_recovery_hash: RECOVERY_HASH_2, requested_at: T0 - 1000, effective_at: effective,
      });
      env.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('owner_recovery_pending', ?, ?, ?, 't')", [value, T0, T0]);
    }
    const isOn = enabled === "on";
    const c = composeApplication({
      uow: env.uow, originNodeId: "n", now: () => T0, newId: env.newId, reportPersistFailure: () => undefined, loadSnapshot: () => SNAP,
      ownerConfigured: () => ownerState(env.st.port) !== "unconfigured", ownerProofEnabled: isOn, ownerProofVerified: () => false, ownerEnvMode: () => "P",
    });
    registerOwnerOperations(c, createOwnerOperations({ crypto: env.crypto, originNodeId: "n", delegations: env.store, envMode: () => "P", fileCeremonyConfirmed: () => false, ownerProofEnabledSince: () => (isOn ? (pending === "matured_late_flag" ? T0 - 500 : T0 - 10_000) : undefined) }));
    // Владелец заявляет A2, но проверенного доказательства нет и быть не может (ключа нет): ядро понижает до A0 (T257, N-01).
    const recovery = op === "owner.recover.request" || op === "owner.recover.apply";
    const actor: ResolvedActor = recovery ? { kind: "user", id: "owner", via: "ui", assurance: "A0" } : { kind: "user", id: "owner", via: "ui", assurance: "A2" };
    const keyPayload = { public_key: newKey.public_key, kdf_params: { ...KDF, salt: SALT2 } };
    const payload: Record<string, unknown> = {
      "owner.rotate": { ...keyPayload, new_recovery_hash: RECOVERY_HASH_2 }, "owner.recovery_code.reissue": { new_recovery_hash: RECOVERY_HASH_2 }, "owner.recover.cancel": {},
      "owner.recover.request": { recovery_code: RECOVERY_CODE, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload }, "owner.recover.apply": {},
    };
    const r = c.application.execute({ command_id: "01930000-0000-7000-8000-000000000001", name: op, scope: {}, payload: payload[op], issued_at: T0, correlation_id: "c" }, actor);
    expect(r.status).toBe(status);
    if (status === "rejected") expect(code === "approval_required" ? r.error?.params.reason : r.error?.code).toBe(code);
    expect(count(env, "meta", "key='owner_recovery_pending'") === 1 ? "pending" : "none").toBe(pendingAfter);
    expect(env.st.port.get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL")?.id ?? "").toBe(activeAfter);
  });
  it("размер: 22 прежние ячейки + 8 «созревшее × rotate/reissue/cancel/request» + X1 + X3 + 5 ячеек X2 = 37", () => {
    expect(MATRIX.length).toBe(37);
  });
});
