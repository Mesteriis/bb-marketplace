// P4-01b, проверка (5): подписывается ровно то, что уходит в вызов. Подписанная строка переписана литералом.
import { afterEach, describe, expect, it, vi } from "vitest";
import { sign } from "./crypto.ts";
import { signApproval } from "./sign-approval.ts";

afterEach(() => vi.restoreAllMocks());

const SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const CONTEXT = { credentialId: "owner-1", clusterId: "cluster-1", nodeId: "node-1", now: 1_800_000_000_000 };
const ENVELOPE = { command_id: "01930000-0000-7000-8000-000000000001", name: "grant.go", scope: { project: "p1" }, payload: { what: "x" } };
/** sha256 строки `{"what":"x"}`, посчитан вне кода. */
const PAYLOAD_HASH = "03b4c041b4de0cd2e15097bc0a29ab937d1c008dd4fb29b8b6d7b4f2a8cc5108";

const nonce = () => vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
  (array as unknown as Uint8Array).forEach((_byte, i, bytes) => { bytes[i] = i; });
  return array;
});

const message = (rev: string) => `{"cluster_id":"cluster-1","command_id":"01930000-0000-7000-8000-000000000001","expected_rev":${rev},` +
  `"name":"grant.go","node_id":"node-1","nonce":"000102030405060708090a0b0c0d0e0f","not_after":1800000600000,` +
  `"payload_hash":"${PAYLOAD_HASH}","scope":{"project":"p1"}}`;

describe("подпись подтверждения владельца", () => {
  it("доказательство основного ключа: поля и подписанная строка", () => {
    nonce();
    expect(signApproval({ ...ENVELOPE, expected_rev: 3 }, SEED, CONTEXT)).toEqual({
      kind: "primary", credential_id: "owner-1", nonce: "000102030405060708090a0b0c0d0e0f", not_after: 1_800_000_600_000,
      payload_hash: PAYLOAD_HASH, expected_rev: 3, cluster_id: "cluster-1", node_id: "node-1", signature: sign(SEED, message("3")),
    });
  });

  it("ревизии 3 и 4 — разные подписи; без ревизии подписывается null, а не 0", () => {
    nonce();
    const signed = (rev: number | undefined) => signApproval(rev === undefined ? ENVELOPE : { ...ENVELOPE, expected_rev: rev }, SEED, CONTEXT);
    expect(signed(3).signature).not.toBe(signed(4).signature);
    expect(signed(undefined)).toMatchObject({ expected_rev: null, signature: sign(SEED, message("null")) });
    expect(signed(0)).toMatchObject({ expected_rev: 0, signature: sign(SEED, message("0")) });
  });
});
