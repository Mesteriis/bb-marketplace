// P3B-03 (1), (2), (3), (5), (9): проверка OwnerProof. Значения — из ADR-0011 §2.3.
import { beforeEach, describe, expect, it } from "vitest";
import { buildProof, count, createEnv, envelope, KDF, MIN, ownerKey, PHRASE_2, T0, verifierDeps, type Env } from "../../../../tests/support/assurance-kit.ts";
import { giveOwnerKey } from "../../../../tests/support/owner-key.ts";
import { verifyOwnerProof, type OwnerKey } from "./owner-proof.ts";
import { activeLockout } from "./lockout.ts";
import { ownerChannel } from "../../../../tests/support/ops-kit.ts";

/** Свидетельства панели для настройки и разблокировки: владелец экземпляра — `owner`. */
const owners = ownerChannel();

let env: Env;
let key: OwnerKey;
const verify = (proof: Parameters<typeof verifyOwnerProof>[1], e = envelope(), action = "grant.expand") =>
  verifyOwnerProof(verifierDeps(env), proof, e, action as never, env.clock.now);

beforeEach(() => {
  env = createEnv();
  key = ownerKey(env);
  giveOwnerKey(env.uow, key.public_key, KDF, T0);
});

describe("(1) привязка подписи", () => {
  it("корректная подпись → A2 с env_mode П и уровнем advisory", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e), e)).toEqual({ ok: true, value: { assurance: "A2", env_mode: "P", level: "advisory", proof_kind: "primary" } });
  });
  it("в режиме Г → owner_secret", () => {
    env.envMode = "G";
    const e = envelope();
    expect(verify(buildProof(env, key, e), e)).toMatchObject({ ok: true, value: { env_mode: "G", level: "owner_secret" } });
  });
  it("подмена cluster_id или node_id → payload_mismatch", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e, { cluster: "cluster-2" }), e)).toMatchObject({ ok: false, code: "payload_mismatch" });
    expect(verify(buildProof(env, key, e, { node: "node-2" }), e)).toMatchObject({ ok: false, code: "payload_mismatch" });
  });
  it("подмена payload_hash → payload_mismatch; подпись под другим payload → payload_mismatch", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e, { payloadHash: "0".repeat(64) }), e)).toMatchObject({ ok: false, code: "payload_mismatch" });
    const signedFor = buildProof(env, key, e);
    expect(verify(signedFor, envelope({ payload: { what: "другое" } }))).toMatchObject({ ok: false, code: "payload_mismatch" });
  });
  it("M21: подпись покрывает command_id — доказательство нельзя перенести на другую команду", () => {
    const e1 = envelope({ command_id: "01930000-0000-7000-8000-0000000000a1" });
    const e2 = envelope({ command_id: "01930000-0000-7000-8000-0000000000a2" });
    expect(verify(buildProof(env, key, e1), e2)).toMatchObject({ ok: false, code: "bad_signature" });
    expect(count(env, "approval")).toBe(0);
  });
  it("подпись под другим именем команды или областью → bad_signature", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e), envelope({ name: "grant.other" }))).toMatchObject({ ok: false, code: "bad_signature" });
    expect(verify(buildProof(env, key, e), envelope({ scope: { project: "p2" } }))).toMatchObject({ ok: false, code: "bad_signature" });
  });
  it("подпись чужим ключом → bad_signature", () => {
    const e = envelope();
    expect(verify(buildProof(env, ownerKey(env, PHRASE_2), e), e)).toMatchObject({ ok: false, code: "bad_signature" });
  });
});

describe("M-01: срок доказательства основным ключом для govern — не более 30 минут (R8: год проходил)", () => {
  it("30 минут допустимо; 30 минут + 1 мс и год → proof_ttl_too_long", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e, { ttl: 1_800_000 }), e, "change.decide").ok).toBe(true);
    const e2 = envelope({ command_id: "01930000-0000-7000-8000-0000000000b2" });
    expect(verify(buildProof(env, key, e2, { ttl: 1_800_001 }), e2, "change.decide")).toMatchObject({ ok: false, code: "proof_ttl_too_long" });
    const e3 = envelope({ command_id: "01930000-0000-7000-8000-0000000000b3" });
    expect(verify(buildProof(env, key, e3, { ttl: 365 * 24 * 60 * MIN }), e3, "change.decide")).toMatchObject({ ok: false, code: "proof_ttl_too_long" });
  });
});

describe("ADR11:ASR-T4 (2) повтор, срок, TTL", () => {
  it("повтор nonce → proof_replayed", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e, { nonce: "n1" }), e).ok).toBe(true);
    const e2 = envelope({ command_id: "01930000-0000-7000-8000-000000000002" });
    expect(verify(buildProof(env, key, e2, { nonce: "n1" }), e2)).toMatchObject({ ok: false, code: "proof_replayed" });
  });
  it("повтор command_id с новым nonce → proof_replayed; число approval не растёт", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e), e).ok).toBe(true);
    expect(verify(buildProof(env, key, e), e)).toMatchObject({ ok: false, code: "proof_replayed" });
    expect(count(env, "approval")).toBe(1);
  });
  it("not_after в прошлом → proof_expired; граница now == not_after допустима", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e, { ttl: -1 }), e)).toMatchObject({ ok: false, code: "proof_expired" });
    expect(verify(buildProof(env, key, e, { ttl: 0 }), e).ok).toBe(true);
  });
  it("admin: срок 10 минут допустим, 11 минут → proof_ttl_too_long", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e, { ttl: 11 * MIN }), e, "release.publish")).toMatchObject({ ok: false, code: "proof_ttl_too_long" });
    expect(verify(buildProof(env, key, e, { ttl: 10 * MIN }), e, "release.publish").ok).toBe(true);
  });
  it("govern: срок 30 минут допустим, 31 минута → proof_ttl_too_long", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e, { ttl: 31 * MIN }), e, "change.decide")).toMatchObject({ ok: false, code: "proof_ttl_too_long" });
    expect(verify(buildProof(env, key, e, { ttl: 30 * MIN }), e, "change.decide")).toMatchObject({ ok: true, value: { proof_kind: "primary" } });
  });
  it("доказательство вида «сессия» не принимается: proof_malformed", () => {
    const e = envelope();
    expect(verify({ ...buildProof(env, key, e), kind: "session" } as never, e)).toMatchObject({ ok: false, code: "proof_malformed" });
  });
  it("доказательство ключа, который отозван (credential_id устарел) → credential_revoked", () => {
    const e = envelope();
    expect(verify(buildProof(env, key, e, { credentialId: "owner-0" }), e)).toMatchObject({ ok: false, code: "credential_revoked" });
  });
});

describe("ADR11:ASR-T4 (3) блокировка после неверных подписей", () => {
  const bad = (n: number) => {
    const wrong = ownerKey(env, PHRASE_2);
    for (let i = 0; i < n; i++) {
      const e = envelope({ command_id: `01930000-0000-7000-8000-0000000001${String(i).padStart(2, "0")}` });
      expect(verify(buildProof(env, wrong, e), e)).toMatchObject({ ok: false, code: "bad_signature" });
    }
  };
  it("5 неверных подряд → шестая попытка (даже верная) → owner_locked на 30 секунд; событие approval.failed на каждую", () => {
    bad(5);
    const e = envelope({ command_id: "01930000-0000-7000-8000-000000000999" });
    expect(verify(buildProof(env, key, e), e)).toEqual({ ok: false, code: "owner_locked", locked_until: T0 + 30_000 });
    expect(count(env, "event", "action='approval.failed'")).toBe(5);
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0))).toBe(T0 + 30_000);
  });
  it("по истечении 30 секунд верная подпись проходит и сбрасывает счётчик", () => {
    bad(5);
    env.clock.now = T0 + 30_001;
    const e = envelope({ command_id: "01930000-0000-7000-8000-000000000998" });
    expect(verify(buildProof(env, key, e), e).ok).toBe(true);
    expect(env.st.port.get<{ failures: number }>("SELECT failures FROM approval_lockout")?.failures).toBe(0);
  });
  it("следующая серия — снова 30 секунд", () => {
    bad(5);
    env.clock.now = T0 + 16 * MIN;
    bad(5);
    const e = envelope({ command_id: "01930000-0000-7000-8000-000000000997" });
    expect(verify(buildProof(env, key, e), e)).toEqual({ ok: false, code: "owner_locked", locked_until: T0 + 16 * MIN + 30_000 });
  });
  it("событие approval.failed не содержит подписи и значений доказательства", () => {
    bad(1);
    const ev = env.st.port.get<{ payload_json: string; actor_json: string }>("SELECT payload_json, actor_json FROM event WHERE action='approval.failed'")!;
    expect(JSON.parse(ev.payload_json)).toEqual({ reason: "bad_signature", failures: 1 });
  });
  it("payload_mismatch и истёкший срок в счётчик неверных не входят", () => {
    const e = envelope();
    for (let i = 0; i < 6; i++) verify(buildProof(env, key, e, { cluster: "x", nonce: `m${i}` }), e);
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0))).toBeUndefined();
  });
});

describe("S-01: доказательство только через ui; счётчик по (credential_id, via)", () => {
  const viaActor = (via: "cli" | "tool" | "federation" | "ui") => ({ ...envelope().actor, via });
  it.each(["cli", "tool", "federation", "scheduler"] as const)("%s → transport_not_allowed, счётчик не растёт, approval нет", (via) => {
    const e = envelope({ actor: { ...envelope().actor, via } });
    expect(verify(buildProof(env, key, e), e)).toMatchObject({ ok: false, code: "transport_not_allowed" });
    expect(count(env, "approval")).toBe(0);
    expect(count(env, "approval_lockout")).toBe(0);
    expect(count(env, "event", "action='approval.failed'")).toBe(0);
  });
  it("после 6 неверных подписей через cli владелец через ui проходит", () => {
    const wrong = ownerKey(env, PHRASE_2);
    for (let i = 0; i < 6; i++) {
      const e = envelope({ command_id: `01930000-0000-7000-8000-0000000002${String(i).padStart(2, "0")}`, actor: viaActor("cli") });
      expect(verify(buildProof(env, wrong, e), e)).toMatchObject({ ok: false, code: "transport_not_allowed" });
    }
    const e = envelope({ command_id: "01930000-0000-7000-8000-000000000299", actor: viaActor("ui") });
    expect(verify(buildProof(env, key, e), e).ok).toBe(true);
  });
  it("строка счётчика — по паре «ключ|канал»: id = owner-1|ui", () => {
    const e = envelope();
    verify(buildProof(env, ownerKey(env, PHRASE_2), e), e);
    expect(env.st.port.all("SELECT id, failures FROM approval_lockout")).toEqual([{ id: "owner-1|ui", failures: 1 }]);
  });
  it("блокировка прежнего ключа не распространяется на новый (другая пара)", () => {
    const wrong = ownerKey(env, PHRASE_2);
    for (let i = 0; i < 5; i++) { const e = envelope({ command_id: `01930000-0000-7000-8000-0000000003${String(i).padStart(2, "0")}` }); verify(buildProof(env, wrong, e), e); }
    env.st.port.run("UPDATE owner_credential SET revoked_at = ? WHERE id = 'owner-1'", [T0]);
    env.st.port.run("INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-2','passphrase_scrypt',?,'{}',NULL,?,?,'t')", [wrong.public_key, T0 + 1, T0 + 1]);
    const e = envelope({ command_id: "01930000-0000-7000-8000-000000000399" });
    expect(verify(buildProof(env, wrong, e, { credentialId: "owner-2" }), e).ok).toBe(true);
  });
  it("пауза не растёт: и после 20 неверных подряд — 30 секунд", () => {
    const wrong = ownerKey(env, PHRASE_2);
    let last: unknown;
    for (let round = 0; round < 4; round++) {
      env.clock.now = T0 + round * 2 * 60 * MIN;
      for (let i = 0; i < 5; i++) { const e = envelope({ command_id: `01930000-0000-7000-8000-00000000${round}${String(i).padStart(3, "0")}`.slice(0, 36) }); last = verify(buildProof(env, wrong, e), e); }
    }
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", env.clock.now))).toBe(env.clock.now + 30_000);
    expect(last).toMatchObject({ ok: false, code: "bad_signature" });
  });
});

describe("ADR11:ASR-T5 unconfigured", () => {
  it("нет owner_credential → unconfigured для любого доказательства", () => {
    const fresh = createEnv();
    const k = ownerKey(fresh);
    const e = envelope();
    expect(verifyOwnerProof(verifierDeps(fresh), buildProof(fresh, k, e), e, "grant.expand", fresh.clock.now)).toMatchObject({ ok: false, code: "unconfigured" });
  });
  it("после ротации действует только новый ключ", () => {
    // Прежний ключ отзывает смена фразы (`confirm-settings.ts`); здесь — отзыв записью revoked_at.
    env.st.port.run("UPDATE owner_credential SET revoked_at = ?", [T0]);
    const e = envelope();
    // P3B-03b (M-11): записи есть, действующего ключа нет — состояние `no_active_credential`, а не `unconfigured`.
    expect(verify(buildProof(env, key, e), e)).toMatchObject({ ok: false, code: "no_active_credential" });
  });
});
