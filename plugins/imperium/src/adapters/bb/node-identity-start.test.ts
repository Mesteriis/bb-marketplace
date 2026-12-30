// P31-05b (1): получение идентичности узла при старте и срок жизни фоновой работы. База и миграции настоящие; хранилище
// ключа — настоящий файл в своём временном каталоге либо двойник, чей ответ задерживает тест.
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import type { NodeKeyStorePort } from "../../core/federation/key-store-port.ts";
import type { AdapterResult } from "../../core/ports/index.ts";
import { createSafeModeState, type SafeModeState } from "../../core/storage/safe-mode.ts";
import { createArtifactDir } from "./artifact-dir.ts";
import { createNodeKeyStore } from "./credential-store.ts";
import { StorageBusyError } from "../../core/storage/sql-port.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createNodeIdentityStart, type NodeIdentityContext } from "./node-identity-start.ts";

let k: Kit;
let dir: string;
let safeMode: SafeModeState;
let disposers: (() => void | Promise<void>)[];
let warnings: string[];

beforeEach(() => {
  k = createOpsKit();
  dir = mkdtempSync(join(tmpdir(), "imperium-nodekey-"));
  safeMode = createSafeModeState();
  disposers = [];
  warnings = [];
  for (const [key, value] of [["instance_uuid", "u1"], ["node_id", "n1"], ["role", "standalone"], ["persist_gen", "0"], ["key_state", "ok"]]) {
    k.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key!, value!]);
  }
});
afterEach(() => {
  k.close();
  rmSync(dir, { recursive: true, force: true });
});

function context(storage: NodeIdentityContext["bb"]["storage"] = { experimental_directory: () => dir }): NodeIdentityContext {
  return {
    bb: { storage, onDispose: (hook) => void disposers.push(hook), log: { warn: (message: string) => void warnings.push(message) } },
    storage: { uow: k.uow, safeMode },
    clock: { now: () => 10_000 },
  };
}
const unload = async () => {
  for (const hook of disposers.splice(0)) await hook();
};
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
const keyRows = () => k.rows<{ fingerprint: string; state: string }>("SELECT fingerprint, state FROM node_key");

/** Запуск до окончания фоновой работы. */
async function started(identity = createNodeIdentityStart(), ctx = context()) {
  const state = identity.begin();
  identity.transports(ctx);
  await vi.waitFor(() => expect(state().status).not.toBe("pending"));
  return { identity, state };
}

/** Двойник хранилища: чтение и запись отвечают, когда тест разрешит. */
function heldKeys() {
  const calls = { reads: 0, writes: 0 };
  let answerRead!: (result: AdapterResult<string | null>) => void;
  let answerWrite!: () => void;
  const read = new Promise<AdapterResult<string | null>>((resolve) => (answerRead = resolve));
  const write = new Promise<AdapterResult<void>>((resolve) => (answerWrite = () => resolve({ ok: true, value: undefined })));
  const port: NodeKeyStorePort = {
    readNodeKey: () => ((calls.reads += 1), read),
    writeNodeKey: () => ((calls.writes += 1), write),
  };
  return { port, calls, noKey: () => answerRead({ ok: true, value: null }), written: () => answerWrite() };
}

describe("самодопуск при занятой базе (ревью T1547)", () => {
  /** Узел уже с ключом и без строки реестра: следующий запуск только допускает его. */
  const unadmitted = async () => {
    await started();
    await vi.waitFor(() => expect(k.rows("SELECT node_id FROM cluster_node")).toHaveLength(1));
    k.st.port.run("DELETE FROM cluster_node");
    await unload();
  };
  const busy = (run: UnitOfWork["run"]): NodeIdentityContext => ({ ...context(), storage: { uow: { read: k.uow.read, run }, safeMode } });

  it.each<[string, () => unknown]>([
    ["запись бросает отказ занятости", () => { throw new StorageBusyError(); }],
    ["запись возвращает отказ", () => ({ ok: false, error: { code: "transaction_aborted", message: "занято" } })],
  ])("%s: допуск повторяется до успеха, в журнале одна строка", async (_name, refuse) => {
    await unadmitted();
    let left = 2;
    await started(createNodeIdentityStart(), busy(((fn, options) => (left-- > 0 ? refuse() : k.uow.run(fn, options))) as UnitOfWork["run"]));
    await vi.waitFor(() => expect(k.rows("SELECT admission FROM cluster_node")).toEqual([{ admission: "admitted" }]), { timeout: 5_000 });
    expect(warnings.filter((line) => line.startsWith("Свой узел не допущен"))).toHaveLength(1);
  });

  it("выгрузка прекращает повторы", async () => {
    await unadmitted();
    let writes = 0;
    await started(createNodeIdentityStart(), busy((() => { writes += 1; throw new StorageBusyError(); }) as UnitOfWork["run"]));
    await unload();
    const after = writes;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect([writes, k.rows("SELECT node_id FROM cluster_node")]).toEqual([after, []]);
  });
});

describe("получение идентичности", () => {
  it("первый запуск создаёт файл 0600 и активную строку ключа; следующий отдаёт тот же отпечаток", async () => {
    const first = await started();
    const [row, extra] = keyRows();
    expect(extra).toBeUndefined();
    expect(row!.state).toBe("active");
    expect(row!.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(first.state()).toEqual({ status: "ready", nodeId: "n1", instanceUuid: "u1", fingerprint: row!.fingerprint });
    expect(readdirSync(dir)).toEqual(["node.key"]);
    expect(statSync(join(dir, "node.key")).mode & 0o777).toBe(0o600);
    await unload();
    const next = await started();
    expect(next.state()).toEqual(first.state());
    expect(keyRows()).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it("функция участка возвращается сразу: пока хранилище не ответило — pending", async () => {
    const held = heldKeys();
    const identity = createNodeIdentityStart({ createKeys: () => held.port });
    const state = identity.begin();
    expect(identity.transports(context())).toBeUndefined();
    await settle();
    expect(state()).toEqual({ status: "pending" });
    expect(identity.diagnostics()).toEqual({ nodeId: "n1", instanceUuid: "u1", identity: "pending", fingerprint: null, admission: null, admitted: false });
    expect(held.calls).toEqual({ reads: 1, writes: 0 });
  });

  it("до запуска диагностика отвечает pending без чтения базы", () => {
    const identity = createNodeIdentityStart();
    const empty = { nodeId: null, instanceUuid: null, identity: "pending", fingerprint: null, admission: null, admitted: false };
    expect(identity.diagnostics()).toEqual(empty);
    identity.begin();
    expect(identity.diagnostics()).toEqual(empty);
  });

  it("у члена пропал файл ключа → key_missing и безопасный режим", async () => {
    await started();
    const [row] = keyRows();
    k.st.port.run(
      "INSERT OR REPLACE INTO cluster_node (node_id, cluster_id, role, key_fingerprint, admission, link_state, created_at, updated_at, created_by) VALUES ('n1', 'c1', 'controller', ?, 'admitted', 'up', 1, 1, 'seed')",
      [row!.fingerprint],
    );
    await unload();
    rmSync(join(dir, "node.key"));
    const next = await started();
    expect(next.state()).toEqual({ status: "key_missing" });
    expect(safeMode.current()).toBe("key_missing");
    expect(warnings).toEqual(["Идентичность узла не получена (key_missing)"]);
  });

  it("каталог плагина недоступен → failed с кодом, без путей и текстов", async () => {
    const { identity, state } = await started(createNodeIdentityStart(), context({}));
    expect(state()).toEqual({ status: "failed", code: "key_store_unavailable" });
    expect(identity.diagnostics()).toEqual({ nodeId: "n1", instanceUuid: "u1", identity: "failed", fingerprint: null, admission: null, admitted: false });
    expect(warnings).toEqual(["Идентичность узла не получена (key_store_unavailable)"]);
  });

  it("исключение хранилища → failed identity_failed, текст исключения никуда не идёт", async () => {
    const port: NodeKeyStorePort = {
      readNodeKey: () => Promise.reject(new Error("секрет /Users/x/node.key")),
      writeNodeKey: () => Promise.reject(new Error("секрет")),
    };
    const { state } = await started(createNodeIdentityStart({ createKeys: () => port }));
    expect(state()).toEqual({ status: "failed", code: "identity_failed" });
    expect(warnings).toEqual(["Идентичность узла не получена (identity_failed)"]);
  });
});

describe("(9) срок жизни", () => {
  it("остановка до ответа чтения не ждёт его; поздний ответ не пишет и не публикуется", async () => {
    const held = heldKeys();
    const identity = createNodeIdentityStart({ createKeys: () => held.port });
    const state = identity.begin();
    identity.transports(context());
    await settle();
    await unload();
    held.noKey();
    await settle();
    expect(state()).toEqual({ status: "pending" });
    expect(held.calls).toEqual({ reads: 1, writes: 0 });
    expect(keyRows()).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("остановка дожидается начатой записи файла и после неё строку ключа не пишет", async () => {
    const held = heldKeys();
    const identity = createNodeIdentityStart({ createKeys: () => held.port });
    const state = identity.begin();
    identity.transports(context());
    held.noKey();
    await vi.waitFor(() => expect(held.calls.writes).toBe(1));
    let stopped = false;
    const stopping = unload().then(() => (stopped = true));
    await settle();
    expect(stopped).toBe(false);
    held.written();
    await stopping;
    await settle();
    expect(state()).toEqual({ status: "pending" });
    expect(keyRows()).toEqual([]);
  });

  it("новый запуск без остановки прежнего: ответ прежнего отброшен и ничего не пишет", async () => {
    const held = heldKeys();
    const file = createNodeKeyStore({ dir: createArtifactDir({ experimental_directory: () => dir }), keyState: () => "ok" });
    const ports = [held.port];
    const identity = createNodeIdentityStart({ createKeys: () => ports.shift() ?? file });
    const old = identity.begin();
    identity.transports(context());
    await settle();
    const { state } = await started(identity);
    const current = state();
    expect(current.status).toBe("ready");
    held.noKey();
    await settle();
    expect(old()).toEqual({ status: "pending" });
    expect(state()).toEqual(current);
    expect(held.calls).toEqual({ reads: 1, writes: 0 });
    expect(keyRows()).toHaveLength(1);
  });
});

// T1467-r1: потеря ключа у члена включает безопасный режим, и старт обязан знать это до разбора остановок.
describe("старт члена кластера", () => {
  const member = () => k.st.port.run(
    "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, admission, link_state, created_at, updated_at, created_by) VALUES ('n1', 'c1', 'controller', ?, 'admitted', 'up', 1, 1, 'seed')",
    ["f".repeat(64)],
  );

  it.each<[string, () => void]>([
    ["своя строка реестра", member],
    ["роль participant", () => k.st.port.run("UPDATE meta SET value = 'participant' WHERE key = 'role'")],
  ])("%s: участок дожидается идентичности", async (_name, spoil) => {
    spoil();
    const held = heldKeys();
    const identity = createNodeIdentityStart({ createKeys: () => held.port });
    const state = identity.begin();
    let returned = false;
    const waiting = Promise.resolve(identity.transports(context())).then(() => (returned = true));
    await settle();
    expect(returned).toBe(false);
    held.noKey();
    await waiting;
    expect(state()).toEqual({ status: "key_missing" });
    expect(safeMode.current()).toBe("key_missing");
  });

  it("выгрузка освобождает ожидание, даже если хранилище не ответило", async () => {
    member();
    const held = heldKeys();
    const identity = createNodeIdentityStart({ createKeys: () => held.port });
    identity.begin();
    let returned = false;
    const waiting = Promise.resolve(identity.transports(context())).then(() => (returned = true));
    await settle();
    await unload();
    await waiting;
    expect(returned).toBe(true);
  });

  it("читатель состояния: новый старт забывает прежний запуск и называет key_missing по причине старта", async () => {
    const { identity } = await started();
    let reason: string | null = null;
    identity.observe({ status: () => ({ reason }) });
    const empty = { nodeId: null, instanceUuid: null, fingerprint: null, admission: null, admitted: false };
    expect(identity.diagnostics()).toEqual({ ...empty, identity: "pending" });
    reason = "key_missing";
    expect(identity.diagnostics()).toEqual({ ...empty, identity: "key_missing" });
  });
});
