// P3B-03d (возврат T559, T539-01, D80): порядок шагов verifyOwnerProof закреплён «двойными» входами — каждый вход нарушает ДВА соседних шага,
// ожидается отказ более раннего (литералы — порядок базы 4d0872fdf). Побочные эффекты отказа: база неизменна (нет approval, счётчиков, событий).
import { beforeEach, describe, expect, it } from "vitest";
import { buildProof, count, createEnv, dump, envelope, KDF, MIN, ownerKey, PHRASE_2, T0, verifierDeps, type Env } from "../../../../tests/support/assurance-kit.ts";
import type { CommandEnvelope } from "../envelope.ts";
import { giveOwnerKey } from "../../../../tests/support/owner-key.ts";
import { recordFailure } from "./lockout.ts";
import { verifyOwnerProof, type OwnerKey, type OwnerProof } from "./owner-proof.ts";
import { ownerChannel } from "../../../../tests/support/ops-kit.ts";

/** Свидетельства панели для настройки и разблокировки: владелец экземпляра — `owner`. */
const owners = ownerChannel();

let env: Env;
let key: OwnerKey;
const NAN_SCOPE = { project: Number.NaN } as unknown as CommandEnvelope["scope"];

const setup = (e: Env, k: OwnerKey): void => {
  giveOwnerKey(e.uow, k.public_key, KDF, T0);
};
const verify = (proof: OwnerProof, e: CommandEnvelope, action: string, notified: unknown[] = []) =>
  verifyOwnerProof({ ...verifierDeps(env), notifyProofFailureUnrecorded: (i: unknown) => { notified.push(i); } }, proof, e, action as never, env.clock.now);
const lockFor = (channel: string) => (): void => {
  for (let i = 0; i < 5; i += 1) env.uow.run((tx) => { recordFailure(tx, `owner-1|${channel}`, env.clock.now, "t"); });
  // Предусловие: блокировка действительно действует для ключа этого канала.
  expect(env.st.port.get<{ until: number }>("SELECT until FROM approval_lockout WHERE id = ?", [`owner-1|${channel}`])?.until).toBe(T0 + 30_000);
};
const lock = lockFor("ui");

beforeEach(() => {
  env = createEnv();
  key = ownerKey(env);
  setup(env, key);
});

interface Case { readonly name: string; readonly expected: Record<string, unknown>; readonly run: () => Record<string, unknown>; readonly prep?: () => void }
const cases: readonly Case[] = [
  { name: "нет действующего ключа × не-ui канал → no_active_credential (ключ раньше канала)", expected: { ok: false, code: "no_active_credential" },
    prep: () => env.st.port.run("UPDATE owner_credential SET revoked_at = ?", [T0 - 1]),
    run: () => { const e = envelope({ actor: { kind: "user", id: "owner", via: "cli", assurance: "A0" } }); return verify(buildProof(env, key, e), e, "grant.expand"); } },
  { name: "не-ui канал × активная блокировка ЭТОГО канала (owner-1|cli) → transport_not_allowed (канал раньше блокировки)", expected: { ok: false, code: "transport_not_allowed" }, prep: lockFor("cli"),
    run: () => { const e = envelope({ actor: { kind: "user", id: "owner", via: "cli", assurance: "A0" } }); return verify(buildProof(env, key, e), e, "grant.expand"); } },
  { name: "блокировка × испорченная форма → owner_locked", expected: { ok: false, code: "owner_locked", locked_until: T0 + 30_000 }, prep: lock,
    run: () => { const e = envelope(); return verify({ ...buildProof(env, key, e), signature: 5 } as never, e, "grant.expand"); } },
  { name: "испорченная форма × чужой credential_id → proof_malformed", expected: { ok: false, code: "proof_malformed" },
    run: () => { const e = envelope(); return verify({ ...buildProof(env, key, e, { credentialId: "other" }), signature: 5 } as never, e, "grant.expand"); } },
  { name: "чужой credential_id × истёкший срок → credential_revoked", expected: { ok: false, code: "credential_revoked" },
    run: () => { const e = envelope(); return verify(buildProof(env, key, e, { credentialId: "other", ttl: -MIN }), e, "grant.expand"); } },
  { name: "срок больше предела × чужой кластер → proof_ttl_too_long", expected: { ok: false, code: "proof_ttl_too_long" },
    run: () => { const e = envelope(); return verify(buildProof(env, key, e, { ttl: 11 * MIN, cluster: "other" }), e, "owner.rotate"); } },
  { name: "чужой кластер × занятый nonce → payload_mismatch", expected: { ok: false, code: "payload_mismatch" },
    prep: () => { const e = envelope(); expect(verify(buildProof(env, key, e, { nonce: "n-1" }), e, "grant.expand").ok).toBe(true); },
    run: () => { const e = envelope({ command_id: "01930000-0000-7000-8000-000000000002" }); return verify(buildProof(env, key, e, { nonce: "n-1", cluster: "other" }), e, "grant.expand"); } },
  { name: "чужой хэш нагрузки × занятый nonce → payload_mismatch", expected: { ok: false, code: "payload_mismatch" },
    prep: () => { const e = envelope(); expect(verify(buildProof(env, key, e, { nonce: "n-1" }), e, "grant.expand").ok).toBe(true); },
    run: () => { const e = envelope({ command_id: "01930000-0000-7000-8000-000000000002" }); return verify(buildProof(env, key, e, { nonce: "n-1", payloadHash: "0".repeat(64) }), e, "grant.expand"); } },
  { name: "занятый nonce × сообщение не строится → proof_replayed", expected: { ok: false, code: "proof_replayed" },
    prep: () => { const e = envelope(); expect(verify(buildProof(env, key, e, { nonce: "n-1" }), e, "grant.expand").ok).toBe(true); },
    run: () => { const e = envelope({ command_id: "01930000-0000-7000-8000-000000000002" }); return verify(buildProof(env, key, e, { nonce: "n-1" }), { ...e, scope: NAN_SCOPE }, "grant.expand"); } },
];

describe("порядок шагов verifyOwnerProof: двойные входы (литералы порядка базы)", () => {
  it.each(cases)("$name", (c) => {
    c.prep?.();
    const before = dump(env);
    expect(c.run()).toEqual(c.expected);
    expect(dump(env)).toBe(before);
  });
  it("не настроенный владелец × не-ui канал → unconfigured (ключа нет раньше канала)", () => {
    env = createEnv();
    const e = envelope({ actor: { kind: "user", id: "owner", via: "cli", assurance: "A0" } });
    const before = dump(env);
    expect(verify(buildProof(env, key, e), e, "grant.expand")).toEqual({ ok: false, code: "unconfigured" });
    expect(dump(env)).toBe(before);
  });
});
