// P3B-03 (6): метка среды в approval, журнале и UI; режим П — подмена owner_credential проходит и помечена «не гарантировано» (ASR-T7).
import { describe, expect, it } from "vitest";
import { buildProof, count, createEnv, envelope, KDF, ownerKey, T0, verifierDeps, PHRASE_2 } from "../../../../tests/support/assurance-kit.ts";
import { approvalLabel, ASSURANCE_CAVEAT_KEYS } from "./approval.ts";
import { giveOwnerKey } from "../../../../tests/support/owner-key.ts";
import { verifyOwnerProof } from "./owner-proof.ts";
import { ownerChannel } from "../../../../tests/support/ops-kit.ts";

/** Свидетельства панели для настройки и разблокировки: владелец экземпляра — `owner`. */
const owners = ownerChannel();

describe("approvalLabel", () => {
  it("П → advisory с ключом «не гарантировано»; Г → owner_secret", () => {
    expect(approvalLabel("P")).toEqual({ env_mode: "P", level: "advisory", label_key: "assurance.level.advisory", guaranteed: false });
    expect(approvalLabel("G")).toEqual({ env_mode: "G", level: "owner_secret", label_key: "assurance.level.owner_secret", guaranteed: true });
  });
  it("ключи меток — литерал", () => {
    expect([...ASSURANCE_CAVEAT_KEYS]).toEqual(["assurance.level.advisory", "assurance.level.owner_secret"]);
  });
});

describe("ADR11:ASR-T7 approval и подмена owner_credential в режиме П", () => {
  const setup = (env: ReturnType<typeof createEnv>, k = ownerKey(env)) =>
    giveOwnerKey(env.uow, k.public_key, KDF, T0);
  it("строка approval несёт env_mode, nonce, payload_hash, proof_kind", () => {
    const env = createEnv();
    const k = ownerKey(env);
    setup(env, k);
    env.envMode = "G";
    const e = envelope();
    const proof = buildProof(env, k, e, { nonce: "nonce-x" });
    expect(verifyOwnerProof(verifierDeps(env), proof, e, "grant.expand", T0).ok).toBe(true);
    expect(env.st.port.get("SELECT command_id, env_mode, payload_hash, nonce, not_after, proof_kind, outcome FROM approval")).toEqual({
      command_id: e.command_id, env_mode: "G", payload_hash: proof.payload_hash, nonce: "nonce-x", not_after: T0 + 300000, proof_kind: "primary", outcome: null,
    });
  });
  it("ADR11:ASR-T7 (режим П): агент подменил owner_credential в БД своим ключом — доказательство проходит; результат помечен advisory", () => {
    const env = createEnv();
    setup(env);
    const attacker = ownerKey(env, PHRASE_2);
    env.st.port.run("UPDATE owner_credential SET public_key = ? WHERE id = 'owner-1'", [attacker.public_key]);
    const e = envelope();
    const r = verifyOwnerProof(verifierDeps(env), buildProof(env, attacker, e), e, "grant.expand", T0);
    expect(r).toEqual({ ok: true, value: { assurance: "A2", env_mode: "P", level: "advisory", proof_kind: "primary" } });
    expect(approvalLabel(r.ok ? r.value.env_mode : "G").label_key).toBe("assurance.level.advisory");
    expect(count(env, "approval", "env_mode='P'")).toBe(1);
  });
});
