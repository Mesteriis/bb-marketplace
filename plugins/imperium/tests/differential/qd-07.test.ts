import { readFileSync } from "node:fs";
// QD-07, 2cfe20443. Контрольные трассы T647, матрица ключей T567.
// C3 переведён к reissued в P31-01b (ADR-0002 §5 S-1); записи C3 обновлены по таблице замен T1132.
import { compileFunction } from "node:vm";
import ts from "typescript";
import { adapterError } from "../../src/core/ports/index.ts";
import { it, expect } from "vitest";
import { createTestStorage } from "../support/sqlite-port.ts";
import { createFakeNodeCrypto } from "../support/fake-node-crypto.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createSafeModeState } from "../../src/core/storage/safe-mode.ts";
import { createUnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { initIdentity } from "../../src/core/storage/instance-identity.ts";
import { setRole } from "../../src/core/storage/meta.ts";
import { ensureNodeIdentity } from "../../src/core/federation/identity.ts";
import { canonicalize, utf8Encode, utf8Decode, exceedsJsonDepth } from "../../src/core/federation/protocol/canonical-json.ts";
import { parseEnvelope } from "../../src/core/federation/protocol/envelope.ts";
import { verifyEnvelope, type VerifyContext } from "../../src/core/federation/protocol/verify.ts";

function recorder() {
  const journal: unknown[] = [];
  let reads = 0, values = 0, limit = 0;
  function hit(field: string) {
    journal.push(field);
    reads++;
    if (field === "keys.readNodeKey().value" && ++values === limit) throw Error("fault " + field + " " + reads);
  }
  function watch<T>(target: T, path: string): T {
    if (target === null || typeof target !== "object") return target;
    return new Proxy(target, {
      get(obj, key) {
        const field = path + "." + String(key);
        hit(field);
        const value = Reflect.get(obj, key);
        if (typeof value !== "function") return watch(value, field);
        return (...args: unknown[]) => {
          journal.push([field, JSON.stringify(args)]);
          const [callback] = args;
          if (path === "db" && typeof callback === "function") args = [(tx: unknown) => callback(watch(tx, "tx"))];
          const result = value.apply(obj, args);
          if (result instanceof Promise) return result.then(x => watch(x, field + "()"));
          return ["input", "tx", "db", "crypto"].includes(path) ? watch(result, field + "()") : result;
        };
      },
    });
  }
  return { journal, watch, start(n: number) { reads = values = 0; limit = n; journal.push("start"); } };
}

function fixture(storage: ReturnType<typeof createTestStorage>, ctx: string) {
  const { port, host } = storage;
  runMigrations({ holdBreaking: false, port, host, defs: MIGRATION_DEFS, now: () => 0 });
  const state = createSafeModeState();
  const uow = createUnitOfWork(port, state.current);
  let seq = 0, event = 0;
  if (ctx !== "none") initIdentity(uow, { newId: () => "id-" + ++seq, now: () => 1000, createdBy: "system" });
  const crypto = createFakeNodeCrypto();
  const keys = {
    file: null as string | null,
    failure: "",
    async readNodeKey() {
      if (keys.failure === "key_missing" || keys.failure === "key_file_mode") return {
        ok: false as const, error: adapterError("AdapterRejected", "Отказ чтения", { reason: keys.failure }),
      };
      return { ok: true as const, value: keys.file };
    },
    async writeNodeKey(material: string) {
      if (keys.failure === "write_error") return { ok: false as const, error: adapterError("AdapterUnavailable", "Отказ записи") };
      keys.file = material;
      return { ok: true as const, value: undefined };
    },
  };
  const { journal, watch, start } = recorder();
  const deps = {
    keys: watch(keys, "keys"), uow: watch(uow, "db"), state: watch(state, "state"), crypto: watch(crypto, "crypto"),
    newId() {
      const id = "ev-" + ++event;
      journal.push(["newId", [], id]);
      return id;
    },
    now() { journal.push(["now", [], 2000]); return 2000; },
    createdBy: "system",
  };
  const ensure = () => ensureNodeIdentity(deps);
  const post = () => [keys.file, state.current(), crypto.generated(), uow.read(rd => rd.all("SELECT * FROM node_key"))];
  return { journal, start, ensure, post, keys, deps };
}

// prepare не экспортируется. Берём объявления из тестового модуля без
// регистрации его набора Vitest. На основании prepareKeyState ещё нет.
function preparationSource() {
  const source = readFileSync(new URL("../../src/core/federation/identity.test.ts", import.meta.url), "utf8");
  const file = ts.createSourceFile("identity.test.ts", source, ts.ScriptTarget.Latest);
  const declarations = file.statements.filter(node => {
    if (ts.isFunctionDeclaration(node)) return ["prepare", "prepareKeyState"].includes(node.name?.text ?? "");
    return ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(file) === "addNode");
  });
  const selected = declarations.map(node => node.getText(file)).join("\n");
  return ts.transpileModule(selected, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

const prepare = compileFunction(
  '"use strict";\n' + preparationSource() + "\nreturn prepare(context);",
  ["context", "uow", "keys", "ensure", "setRole"],
  { filename: "identity.test.ts" },
);

function setKeyInput(keys: ReturnType<typeof fixture>["keys"], mode: string, initial: string | null) {
  if (["key_missing", "key_file_mode", "write_error"].includes(mode)) {
    keys.failure = mode;
    keys.file = null;
  } else {
    keys.file = mode === "match" ? initial : mode === "null" || mode === "repeat" ? null : mode;
  }
}

function thrown(e: unknown) {
  if (!(e instanceof Error)) throw e;
  return { threw: e.name, type: e.constructor.name, message: e.message };
}

async function identity(ctx: string, mode: string, limit: number) {
  const storage = createTestStorage();
  try {
    const f = fixture(storage, ctx);
    const initial: string | null = await prepare(ctx, f.deps.uow, f.deps.keys, f.ensure, setRole);
    let out: unknown = null;
    if (mode !== "prepare") {
      f.start(limit);
      setKeyInput(f.keys, mode, initial);
      try {
        out = mode === "repeat" ? [...await Promise.all([f.ensure(), f.ensure()]), await f.ensure()] : await f.ensure();
      } catch (e) { out = thrown(e); }
    }
    return { initial, out, journal: f.journal, post: f.post() };
  } finally { storage.close(); }
}

const id = "00000000-0000-7000-8000-000000000000";
const envelope = {
  proto: "imperium-fed/1", cluster_id: "c", from_node: id, to_node: id, to_key_fp: "0".repeat(64),
  epoch: 0, chan_seq: 1, msg_id: id, kind: "assignment.offer", correlation_id: "c", payload: {}, sent_source_ts: 0, required: true,
};

function parse(fields: string[]) {
  const { watch, journal } = recorder();
  const input = watch({ ...envelope, ...Object.fromEntries(fields.map(k => [k, null])) }, "input");
  const parsed = parseEnvelope(input);
  return { journal, out: parsed && [parsed.raw === input, parsed.envelope === input] };
}

function verificationBody(bad: (key: string) => boolean) {
  const message = { ...envelope };
  if (bad("proto")) message.proto = "other";
  if (bad("shape")) message.chan_seq = 0;
  if (bad("kind")) message.kind = "future.thing";
  if (bad("optional")) message.required = false;
  const text = JSON.stringify(message, Object.keys(message).sort());
  return new TextEncoder().encode(bad("noncanonical") ? " " + text : text);
}

function verify(faults: string[]) {
  const bad = (key: string) => faults.includes(key);
  const body = verificationBody(bad);
  const { watch, journal } = recorder();
  const scopes = watch(new Set(bad("scope") ? [] : ["assignment"]), "scopes");
  const context: VerifyContext = {
    maxBytes: bad("size") ? 1 : 1024, selfClusterId: bad("cluster") ? "x" : "c", selfNodeId: id,
    selfKeyFingerprint: envelope.to_key_fp, knownEpoch: () => Number(bad("epoch")),
    peer: nodeId => bad("absent") ? null : {
      nodeId, status: bad("peer") ? "revoked" : "admitted", publicKeyHex: "ab", scopes,
    },
    verifier: { verify: () => !bad("signature") },
    inbox: { seen: () => bad("seen") ? { result: 17 } : undefined, lastChanSeq: () => Number(bad("seq")) },
  };
  const out = verifyEnvelope(body, "a".repeat(128), watch(context, "context"));
  return { journal, out };
}

const special: Record<string, unknown> = {
  nan: NaN, infinity: Infinity, symbol: Symbol(), missing: undefined, bigint: 1n, fn: () => 0,
  date: new Date(0), plain: Object.create(null),
};
type Sample = { op: string; value: unknown; safe?: boolean; max?: number };
function protocol({ op, value, safe, max }: Sample) {
  const { watch, journal } = recorder();
  function run() {
    if (op === "encode") return [...utf8Encode(watch(Object(value), "input"))];
    if (op === "decode") return utf8Decode(watch(Uint8Array.from(value as number[]), "input"));
    if (op === "depth") return exceedsJsonDepth(watch(Object(value), "input"), max);
    if (op === "nest") return canonicalize(JSON.parse("[".repeat(Number(value)) + "0" + "]".repeat(Number(value))));
    const data = op === "special" ? special[String(value)] : watch(value, "input");
    return canonicalize(data, watch({ safeIntegers: safe }, "options"));
  }
  try { return { journal, out: run() }; } catch (e) { return { journal, out: thrown(e) }; }
}

type Matrix = { fields: string[]; indices: number[]; traces: unknown[] };
const golden: {
  identity: { ctx: string; mode: string; limit: number; expected: unknown }[];
  protocol: { input: Sample; expected: unknown }[];
  parse: Matrix;
  verify: Matrix;
} = JSON.parse(readFileSync(new URL("./qd-07.golden.json", import.meta.url), "utf8"));

function compareTrace(actual: unknown, expected: unknown, label: string) {
  expect(actual, label).toStrictEqual(expected);
  expect(Buffer.from(JSON.stringify(actual)).equals(Buffer.from(JSON.stringify(expected))), label).toBe(true);
}

it("QD-07: подготовка C1–C8, обращения к портам, повторные чтения и состояние после отказа", async () => {
  expect(golden.identity).toHaveLength(195);
  for (const { ctx, mode, limit, expected } of golden.identity) {
    compareTrace(await identity(ctx, mode, limit), expected, JSON.stringify([ctx, mode, limit]));
  }
}, 60000);

it("QD-07: UTF-8, глубина и канонизация", () => {
  for (const op of ["encode", "decode", "depth", "write"]) {
    const inputs = golden.protocol.filter(x => x.input.op === op).map(x => JSON.stringify(x.input));
    expect(new Set(inputs).size, op).toBeGreaterThanOrEqual(20);
  }
  for (const { input, expected } of golden.protocol) compareTrace(protocol(input), expected, JSON.stringify(input));
});

function compareMasks(data: Matrix, run: (fields: string[]) => unknown) {
  expect(data.indices).toHaveLength(2 ** data.fields.length);
  const traces = data.traces.map(trace => Buffer.from(JSON.stringify(trace)));
  data.indices.forEach((index, mask) => {
    const fields = data.fields.filter((_, i) => mask & (1 << i));
    const actual = Buffer.from(JSON.stringify(run(fields)));
    if (!actual.equals(traces[index])) expect(actual.toString(), fields.join(",")).toBe(traces[index].toString());
  });
}

it("QD-07: все подмножества нарушений формы конверта", () => compareMasks(golden.parse, parse));
it("QD-07: приоритет отказов ADR-0008 §3 и аргументы портов", () => {
  expect(golden.verify.fields).toStrictEqual([
    "size", "proto", "shape", "cluster", "peer", "signature", "kind", "epoch", "seen", "seq", "scope",
    "absent", "optional", "noncanonical",
  ]);
  compareMasks(golden.verify, verify);
});
