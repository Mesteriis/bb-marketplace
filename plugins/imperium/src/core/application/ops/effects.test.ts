// P3D-01d: операция `effects.release`. Ожидания — литералы таблицы исходов карточки и D910; база, миграции, проверка права и
// `execute` настоящие, состояние запуска (идентификатор, журнал, сверка, удержание, удержанный список) — значения теста.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agent, createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";
import type { HeldEffects } from "../../ports/effects.ts";
import type { NodeIdentityState } from "../../ports/node-identity.ts";
import type { CommandActor, CommandScope } from "../envelope.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createOperationRegistry } from "../registry.ts";
import { createEffectsOperations, registerCatalogOperations } from "./register.ts";

const PUB = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const F = "21fe31dfa154a261626bf854046fd2271b7bed4b6abe45aa58877ef47f9721b9";
const HASH = "915ca4cf87b8e7a7cfaf2295a7015100ec1677560b4b535bbc208a4e668a2832";
const OTHER = "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
const READY: NodeIdentityState = { status: "ready", nodeId: "n1", instanceUuid: "u1", fingerprint: F };

interface State {
  identity: NodeIdentityState;
  journal: "ok" | "down" | null;
  reconciled: boolean;
  held: boolean;
  queue: HeldEffects;
}

let k: Kit;
let state: State;
let ids: number;
let command: number;

const meta = (key: string, value: string) =>
  k.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);

beforeEach(() => {
  k = createOpsKit();
  state = { identity: READY, journal: "ok", reconciled: true, held: true, queue: { ids: ["o1"], hash: HASH, unknown: 3 } };
  ids = 0;
  command = 0;
  for (const [key, value] of [["instance_uuid", "u1"], ["node_id", "n1"], ["role", "standalone"], ["persist_gen", "0"], ["key_state", "ok"]] as const) meta(key, value);
  k.st.port.run("INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, created_by) VALUES (?, 'n1', ?, 'active', 1, 'seed')", [F, PUB]);
  k.st.port.run(
    "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, identity_pubkey, instance_uuid, admission, link_state, created_at, updated_at, created_by) VALUES ('n1', 'u1', 'controller', ?, ?, 'u1', 'admitted', 'up', 1, 1, 'seed')",
    [F, PUB],
  );
});
afterEach(() => k.close());

function application() {
  const guard = createPermissionGuard({
    loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }), ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createEffectsOperations({
    bootId: "b1",
    identity: () => state.identity,
    fingerprintOf: (publicKey) => (publicKey === PUB ? F : null),
    journal: () => state.journal,
    reconciled: () => state.reconciled,
    held: () => state.held,
    queue: () => state.queue,
  }));
  return k.application({ uow: k.uow, registry, guard, originNodeId: "n1", now: () => 10_000, newId: () => `01930000-0000-7000-800e-${String(++ids).padStart(12, "0")}`, reportPersistFailure: () => undefined });
}

interface Over {
  payload?: unknown;
  scope?: CommandScope;
  expected_rev?: number;
  command_id?: string;
}
const release = (over: Over = {}, actor: CommandActor = OWNER) => application().execute({
  command_id: over.command_id ?? `01930000-0000-7000-800f-${String(++command).padStart(12, "0")}`, name: "effects.release",
  scope: over.scope ?? { node: "n1" }, payload: "payload" in over ? over.payload : { boot_id: "b1", pending_hash: HASH }, issued_at: 1, correlation_id: "corr",
  ...(over.expected_rev === undefined ? {} : { expected_rev: over.expected_rev }),
}, actor);
const events = () => k.rows<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'effects.release'");
const recorded = () => k.row<{ n: number }>("SELECT count(*) n FROM command_log")!.n;
const refused = (code: string, retryable = false) => ({ status: "rejected", error: { code, retryable } });

describe("успех", () => {
  it("строка 6: ok, одно событие с идентификатором запуска, отпечатком и числами; сама операция удержания не меняет", () => {
    expect(release()).toMatchObject({ status: "ok" });
    expect(events().map((row) => JSON.parse(row.payload_json))).toEqual([{ boot_id: "b1", pending_hash: HASH, pending: 1, unknown: 3 }]);
    expect(state.held).toBe(true);
  });
});

/** Всё, что отказывает ниже строки 2: каждая строка таблицы должна победить следующие за ней. */
const worst = (): void => {
  state.reconciled = false;
  state.identity = { status: "pending" };
  state.journal = "down";
  state.held = false;
  state.queue = { ids: [], hash: OTHER, unknown: 0 };
};

describe("таблица исходов: побеждает первая подходящая строка", () => {
  const nothing = () => expect(events()).toEqual([]);

  it.each([
    ["тело без boot_id", { payload: { pending_hash: HASH } }],
    ["тело без отпечатка", { payload: { boot_id: "b1" } }],
    ["лишнее поле", { payload: { boot_id: "b1", pending_hash: HASH, force: true } }],
    ["отпечаток не из 64 шестнадцатеричных знаков", { payload: { boot_id: "b1", pending_hash: "1" } }],
    ["пустое тело", { payload: {} }],
  ])("1: %s → invalid_payload", (_label, over) => {
    worst();
    expect(release(over)).toMatchObject(refused("invalid_payload"));
    nothing();
  });

  it("1: expected_rev операции не нужен → invalid_payload", () => {
    expect(release({ expected_rev: 1 })).toMatchObject(refused("invalid_payload"));
    nothing();
  });

  it.each([[{}], [{ node: "n2" }], [{ node: "n1", task: "t1" }]] as CommandScope[][])("область не собственный узел (%j) → scope_mismatch", (scope) => {
    expect(release({ scope })).toMatchObject(refused("scope_mismatch"));
    nothing();
  });

  it("2: чужой идентификатор запуска → boot_changed раньше всего остального", () => {
    worst();
    expect(release({ payload: { boot_id: "b2", pending_hash: HASH } })).toMatchObject(refused("boot_changed"));
    nothing();
  });

  it("3: сверка не пройдена → not_ready, временный: за command_id не сохраняется", () => {
    worst();
    expect(release({ command_id: "01930000-0000-7000-800f-0000000000f1" })).toMatchObject(refused("not_ready", true));
    expect(recorded()).toBe(0);
    state = { identity: READY, journal: "ok", reconciled: true, held: true, queue: { ids: ["o1"], hash: HASH, unknown: 0 } };
    expect(release({ command_id: "01930000-0000-7000-800f-0000000000f1" })).toMatchObject({ status: "ok" });
  });

  it("3: сверка пройдена, узел не допущен → node_not_admitted раньше журнала", () => {
    worst();
    state.reconciled = true;
    expect(release()).toMatchObject(refused("node_not_admitted"));
    nothing();
  });

  it("3: строки допуска нет → node_not_admitted", () => {
    k.st.port.run("DELETE FROM cluster_node");
    expect(release()).toMatchObject(refused("node_not_admitted"));
    nothing();
  });

  it("3а: журнал не прошёл проверку → journal_down раньше already_released; временный (D910)", () => {
    worst();
    state.reconciled = true;
    state.identity = READY;
    expect(release({ command_id: "01930000-0000-7000-800f-0000000000f2" })).toMatchObject(refused("journal_down", true));
    expect(recorded()).toBe(0);
    nothing();
  });

  it("4: удержание уже снято → already_released раньше сверки отпечатка, событий не прибавляется", () => {
    state.held = false;
    state.queue = { ids: [], hash: OTHER, unknown: 0 };
    expect(release()).toMatchObject(refused("already_released"));
    nothing();
  });

  it("5: отпечаток иной → pending_changed с действительными отпечатком и числом", () => {
    state.queue = { ids: ["o2"], hash: OTHER, unknown: 0 };
    expect(release()).toMatchObject({ status: "rejected", error: { code: "pending_changed", retryable: false, params: { pending_hash: OTHER, pending: 1 } } });
    nothing();
  });
});

describe("право", () => {
  it("агент и владелец без доказательства — отказ, событий нет", () => {
    expect(release({}, agent("a1"))).toMatchObject(refused("permission_denied"));
    expect(release({}, { ...OWNER, assurance: "A0" })).toMatchObject(refused("permission_denied"));
    expect(events()).toEqual([]);
  });
});
