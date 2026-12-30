// P31-05b (8), (10): чтение состояния собственного узла для диагностики — только чтение, без ключей, путей и текстов ошибок.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import type { NodeIdentityState } from "../../ports/node-identity.ts";
import { readLocalNode } from "./node-read.ts";

const PUB = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const F = "21fe31dfa154a261626bf854046fd2271b7bed4b6abe45aa58877ef47f9721b9";
const fingerprintOf = (publicKey: string): string | null => (publicKey === PUB ? F : null);
const READY: NodeIdentityState = { status: "ready", nodeId: "n1", instanceUuid: "u1", fingerprint: F };

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  for (const [key, value] of [["instance_uuid", "u1"], ["node_id", "n1"], ["role", "standalone"], ["persist_gen", "0"], ["key_state", "ok"]]) {
    k.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key!, value!]);
  }
  k.st.port.run("INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, created_by) VALUES (?, 'n1', ?, 'active', 1, 'seed')", [F, PUB]);
});
afterEach(() => k.close());

const admittedRow = () => k.st.port.run(
  "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, identity_pubkey, instance_uuid, admission, link_state, created_at, updated_at, created_by) VALUES ('n1', 'u1', 'controller', ?, ?, 'u1', 'admitted', 'up', 1, 1, 'seed')",
  [F, PUB],
);
const read = (state: NodeIdentityState) => k.uow.read((reader) => readLocalNode(reader, state, fingerprintOf));
const snapshot = () => [k.rows("SELECT * FROM event"), k.rows("SELECT * FROM cluster_node"), k.rows("SELECT * FROM meta ORDER BY key")];

describe("диагностика собственного узла", () => {
  it("до допуска: состояние идентичности и отпечаток, строки нет", () => {
    expect(read(READY)).toStrictEqual({ nodeId: "n1", instanceUuid: "u1", identity: "ready", fingerprint: F, admission: null, admitted: false });
  });

  it("после допуска: admitted — значение общего предиката", () => {
    admittedRow();
    expect(read(READY)).toMatchObject({ admission: "admitted", admitted: true });
  });

  it("ключ сменился: строка admitted, но допуска нет", () => {
    admittedRow();
    expect(read({ ...READY, fingerprint: "a".repeat(64) } as NodeIdentityState)).toMatchObject({ admission: "admitted", admitted: false });
  });

  it.each<[NodeIdentityState]>([[{ status: "pending" }], [{ status: "key_missing" }], [{ status: "failed", code: "key_store_unavailable" }]])(
    "%o: отпечатка нет, кода отказа и путей в ответе нет", (state) => {
      admittedRow();
      expect(read(state)).toStrictEqual({ nodeId: "n1", instanceUuid: "u1", identity: state.status, fingerprint: null, admission: "admitted", admitted: false });
    });

  it("чтение ничего не пишет", () => {
    admittedRow();
    const before = snapshot();
    read(READY);
    expect(snapshot()).toEqual(before);
  });
});
