// QD-02. Эталон снят на 32b0eb9e4 (до разбора encode, utf8, recordCommand, quarantine).
// Сравниваются результаты, отказы, порядок обращений и порядок эффектов; байты хэшей — на фиксированных входах.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import golden from "./qd-02.golden.json";
import { createTestStorage } from "../support/sqlite-port.ts";
import { recordCommand, type CommandEnvelope } from "../../src/core/storage/command-log.ts";
import { canonicalJson, computeEventHash, GENESIS_HASH, sha256Hex, type EventHashInput } from "../../src/core/storage/hash-chain.ts";
import { runStartupIdentityCheck, type StartupCheckDeps } from "../../src/core/storage/instance-identity.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type Tx } from "../../src/core/storage/unit-of-work.ts";

const SLOW = 120_000;

/** Независимый эталон байтов: Node кодирует одиночный суррогат как U+FFFD. */
const nodeSha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

type Log = (line: string) => void;

function show(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "function" || typeof value === "symbol") return typeof value;
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value);
  return JSON.stringify(value) ?? "?";
}

function failure(error: unknown): unknown {
  if (!(error instanceof Error)) return { thrown: show(error) };
  const fields = Object.entries(error).map(([key, value]) => [key, value instanceof Error ? failure(value) : show(value)]);
  return {
    type: error.constructor.name,
    name: error.name,
    message: error.message,
    own: Object.getOwnPropertyNames(error).filter((key) => key !== "stack"),
    ...("cause" in error ? { cause: failure(error.cause) } : {}),
    fields: Object.fromEntries(fields),
  };
}

function outcome(fn: () => unknown): unknown {
  try {
    return { value: show(fn()) };
  } catch (error) {
    return { error: failure(error) };
  }
}

/** Прокси всех объектов значения: в журнал попадает каждое отражающее обращение в порядке выполнения. */
function tracer(log: Log, failAt = 0, fail: () => Error = () => new Error("trap")) {
  const proxies = new WeakMap<object, object>();
  let calls = 0;
  const note = (line: string) => {
    log(line);
    if (++calls === failAt) throw fail();
  };
  function trace(value: unknown, label: string): unknown {
    if (typeof value !== "object" || value === null) return value;
    const known = proxies.get(value);
    if (known !== undefined) return known;
    const proxy = new Proxy(value, {
      ownKeys(target) {
        note(`${label} ownKeys`);
        return Reflect.ownKeys(target);
      },
      getOwnPropertyDescriptor(target, key) {
        note(`${label} descriptor ${String(key)}`);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      getPrototypeOf(target) {
        note(`${label} prototype`);
        return Reflect.getPrototypeOf(target);
      },
      get(target, key, receiver) {
        note(`${label} get ${String(key)}`);
        return trace(Reflect.get(target, key, receiver), `${label}.${String(key)}`);
      },
    });
    proxies.set(value, proxy);
    return proxy;
  }
  return { trace, note };
}

// ── sha256Hex и utf8 ──────────────────────────────────────────────────────────────────────────────

const TEXTS: readonly string[] = [
  "", "a", "abc", "message digest",
  "a".repeat(55), "a".repeat(56), "a".repeat(57), "a".repeat(63), "a".repeat(64), "a".repeat(65), "a".repeat(119), "a".repeat(120), "a".repeat(128),
  "x".repeat(100_000), "я".repeat(1000), "\u{1f600}".repeat(500),
  "\u0000", "\u007f", "\u0080", "\u07ff", "\u0800", "\uffff", "\ud7ff", "\ue000", "\ufffd", "\u{10000}", "\u{10ffff}",
  "привет, мир", "中文テキスト", "🧑‍💻 é é",
  "\ud800", "\udbff", "\udc00", "\udfff", "\ud800a", "a\ud800", "\udc00\ud800", "\ud800\ud800\udc00", "\ud800\udc00\udc00",
  "\ud800\ue000", "\ud800\udbff", "a\udbff\udfffb",
];

const UNITS = [0x00, 0x61, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xe000, 0xfffd, 0xffff];

/** Свёртка по многим входам: сами хэши и число расхождений с Node. */
function sweep(texts: Iterable<string>) {
  const all = createHash("sha256");
  let count = 0;
  let differsFromNode = 0;
  for (const text of texts) {
    const hex = sha256Hex(text);
    if (hex !== nodeSha(text)) differsFromNode++;
    all.update(hex);
    count++;
  }
  return { count, differsFromNode, digest: all.digest("hex") };
}

function* singles() {
  for (let unit = 0; unit <= 0xffff; unit++) yield String.fromCharCode(unit);
}
function* combinations() {
  for (const a of UNITS) {
    for (const b of UNITS) {
      yield String.fromCharCode(a, b);
      for (const c of UNITS) yield String.fromCharCode(a, b, c);
    }
  }
}
function* lengths() {
  for (const unit of ["a", "é", "€", "\u{1f600}", "\ud800"]) for (let n = 0; n <= 200; n++) yield unit.repeat(n);
}

const shaJournal = () => ({
  texts: TEXTS.map((text) => sha256Hex(text)),
  singles: sweep(singles()),
  combinations: sweep(combinations()),
  lengths: sweep(lengths()),
});

// ── canonicalJson и encode ────────────────────────────────────────────────────────────────────────

class Custom {
  a = 1;
}
class Sub extends Array {}

const nested = (depth: number, wrap: (inner: unknown) => unknown) => {
  let value: unknown = 1;
  for (let i = 0; i < depth; i++) value = wrap(value);
  return value;
};
const self = <T extends object>(value: T, key: string | number): T => {
  (value as Record<string | number, unknown>)[key] = value;
  return value;
};
const hidden = <T extends object>(value: T, key: string): T => Object.defineProperty(value, key, { value: 1, enumerable: false, configurable: true });

const VALUES: Record<string, () => unknown> = {
  null: () => null, true: () => true, false: () => false, zero: () => 0, minusZero: () => -0, one: () => 1, negative: () => -1.5,
  big: () => 1e21, small: () => 1e-7, maxSafe: () => Number.MAX_SAFE_INTEGER, minValue: () => Number.MIN_VALUE,
  nan: () => Number.NaN, inf: () => Number.POSITIVE_INFINITY, negInf: () => Number.NEGATIVE_INFINITY,
  empty: () => "", cyrillic: () => "строка", lone: () => "\ud800x\udc00", control: () => "\"\\\n\t\u0001\u2028",
  undefined: () => undefined, fn: () => () => 1, symbol: () => Symbol("s"), bigint: () => 10n,
  emptyArray: () => [], mixedArray: () => [1, "a", null, true, [{}], -0], sparse: () => [, 1], holes: () => new Array(3),
  extraProp: () => Object.assign([1], { x: 2 }), undefinedElement: () => [undefined], functionElement: () => [() => 1],
  arrayGetter: () => Object.defineProperty([0], 0, { get: () => 1, enumerable: true }),
  arrayHidden: () => Object.defineProperty([0], 0, { value: 1, enumerable: false }),
  arraySymbol: () => Object.assign([1], { [Symbol("s")]: 1 }), arraySubclass: () => Sub.from([1, 2]),
  emptyObject: () => ({}), skipUndefined: () => ({ b: 2, a: 1, c: undefined }), onlyUndefined: () => ({ a: undefined }),
  keyOrder: () => ({ b: 1, "10": 1, "9": 2, a: 3, A: 4, "я": 5, _: 6, "\u{1f600}": 7, "\ue000": 8 }),
  nullProto: () => Object.assign(Object.create(null) as object, { b: 1, a: [2] }),
  instance: () => new Custom(), emptyInstance: () => new (class Nothing {})(), date: () => new Date(0),
  map: () => new Map([[1, 2]]), set: () => new Set([1]), customProto: () => Object.create({}) as object,
  getter: () => ({ get a() { return 1; } }),
  setter: () => Object.defineProperty({}, "a", { set: () => undefined, enumerable: true }),
  hidden: () => hidden({}, "a"), symbolKey: () => ({ [Symbol("s")]: 1 }),
  getterThenHidden: () => hidden({ get b() { return 1; } }, "a"),
  hiddenThenGetter: () => Object.defineProperty(hidden({}, "b"), "a", { get: () => 1, enumerable: true }),
  nestedFunction: () => ({ a: () => 1 }), nestedSymbol: () => ({ a: Symbol("s") }), nestedBigint: () => ({ a: [1n] }),
  nestedNaN: () => ({ a: { b: Number.NaN } }), selfCycle: () => self({}, "me"), arrayCycle: () => self([] as unknown[], 0),
  deepCycle: () => { const root: Record<string, unknown> = {}; root.a = [{ b: root }]; return root; },
  shared: () => { const leaf = { x: 1 }; return { a: leaf, b: [leaf, leaf] }; },
  errorObject: () => new Error("e"), boxed: () => new String("ab"), regexp: () => /a/,
  argumentsObject: () => (function () { return arguments; })(),
  deepArrays: () => nested(500, (v) => [v]), deepObjects: () => nested(500, (v) => ({ k: v })),
  tooDeepArrays: () => nested(1_000_000, (v) => [v]), tooDeepObjects: () => nested(1_000_000, (v) => ({ k: v })),
};

/** Значение с одновременными нарушениями по битам: цикл, ключ-символ, геттер, скрытое поле, форма. */
function violated(kind: "object" | "array", mask: number, getterFirst: boolean): object {
  const value: object = kind === "array" ? [0] : mask & 16 ? new Custom() : {};
  if (kind === "array" && mask & 16) (value as unknown[]).length = 3;
  if (mask & 1) self(value, kind === "array" ? "0" : "me");
  if (mask & 2) Object.assign(value, { [Symbol("s")]: 1 });
  const getter = () => mask & 4 && Object.defineProperty(value, "g", { get: () => { throw new Error("геттер вызван"); }, enumerable: true });
  const secret = () => mask & 8 && hidden(value, "h");
  for (const add of getterFirst ? [getter, secret] : [secret, getter]) add();
  return value;
}

/** Все подмножества нарушений в двух порядках добавления имён, для объекта и массива. */
function violationCases() {
  const cases: Record<string, () => unknown> = {};
  for (const kind of ["object", "array"] as const) {
    for (let mask = 0; mask < 32; mask++) {
      for (const getterFirst of [true, false]) cases[`${kind}:${mask}:${getterFirst ? "getter" : "hidden"}First`] = () => violated(kind, mask, getterFirst);
    }
  }
  return cases;
}

const clip = (result: unknown): unknown => {
  const text = JSON.stringify(result);
  return text.length > 400 ? { length: text.length, digest: nodeSha(text) } : result;
};

const SAMPLE = () => ({ e: "s", b: [1, { d: undefined, c: "x" }], a: {}, f: Object.create(null) as object });

function traced(value: unknown, failAt = 0, fail?: () => Error) {
  const calls: string[] = [];
  const result = outcome(() => canonicalJson(tracer((line) => calls.push(line), failAt, fail).trace(value, "v")));
  return { calls, result };
}

/** Значение меняется между первым (отбор) и вторым (кодирование) чтением ключа. */
function rereads(values: readonly unknown[]) {
  const calls: string[] = [];
  let reads = 0;
  const value = new Proxy({ k: 0 }, { get: (_, key) => (calls.push(`get ${String(key)}`), values[reads++]) });
  return { calls, result: outcome(() => canonicalJson(value)) };
}

function canonicalJournal() {
  const rows: Record<string, unknown> = {};
  for (const [name, make] of Object.entries({ ...VALUES, ...violationCases() })) rows[name] = clip(outcome(() => canonicalJson(make())));
  rows["trace:sample"] = traced(SAMPLE());
  const total = traced(SAMPLE()).calls.length;
  for (let i = 1; i <= total; i++) {
    rows[`trace:error:${i}`] = traced(SAMPLE(), i);
    rows[`trace:range:${i}`] = traced(SAMPLE(), i, () => new RangeError("range")).result;
  }
  for (const name of ["getter", "symbolKey", "getterThenHidden", "hiddenThenGetter", "sparse", "extraProp", "instance", "date", "selfCycle", "arrayCycle", "shared", "mixedArray", "arraySymbol", "arrayGetter"]) {
    rows[`trace:${name}`] = traced(VALUES[name]!());
  }
  rows["reread:number"] = rereads([1, 2]);
  rows["reread:vanishes"] = rereads([1, undefined]);
  rows["reread:appears"] = rereads([undefined, 2]);
  return rows;
}

// ── computeEventHash ──────────────────────────────────────────────────────────────────────────────

const event = (over: Partial<EventHashInput> = {}): EventHashInput => ({
  prevHash: GENESIS_HASH, id: "e1", originNodeId: "node-1", originSeq: 1, action: "task.accepted",
  entityRefs: [{ type: "task", id: "t1", rev: 0 }], payload: { b: [1, -0, 1.5, null, true, false, "x"], a: { "я": "\u{1f600}" } }, ...over,
});

const EVENTS: Record<string, () => EventHashInput> = {
  typical: () => event(), noPayload: () => event({ payload: undefined }), nullPayload: () => event({ payload: null }),
  emptyStrings: () => event({ prevHash: "", id: "", originNodeId: "", action: "", entityRefs: [], payload: "" }),
  cyrillic: () => event({ id: "событие-1", action: "задача.принята", payload: "привет" }),
  surrogates: () => event({ id: "\ud800", action: "\udc00\ud800", payload: ["\udbff", "\udfff\udfff"] }),
  longValues: () => event({ payload: { long: "ю".repeat(100_000), list: Array.from({ length: 1000 }, (_, i) => i) } }),
  numbers: () => event({ originSeq: Number.MAX_SAFE_INTEGER, payload: [1e21, 1e-7, Number.MIN_VALUE, -1] }),
  manyRefs: () => event({ entityRefs: Array.from({ length: 50 }, (_, i) => ({ type: "t", id: `i${i}`, rev: i })) }),
  falsePayload: () => event({ payload: false }), zeroPayload: () => event({ payload: 0 }), emptyPayload: () => event({ payload: {} }),
  badDate: () => event({ payload: new Date(0) }), badNaN: () => event({ originSeq: Number.NaN }), badRef: () => event({ entityRefs: [{ type: "t", id: "i", rev: Number.NaN }] }),
};

const eventJournal = () => Object.fromEntries(Object.entries(EVENTS).map(([name, make]) => [name, outcome(() => computeEventHash(make()))]));

// ── recordCommand ─────────────────────────────────────────────────────────────────────────────────

interface Command {
  envelope?: Record<string, unknown>;
  outcome?: () => unknown;
  changes?: number;
  row?: Record<string, unknown> | undefined;
  failRun?: boolean;
  failGet?: boolean;
  failTrap?: number;
  trap?: () => Error;
  /** Без прокси: у очень глубоких значений число обращений до переполнения зависит от размера стека. */
  opaque?: boolean;
}

const ENVELOPE = { commandId: "c1", name: "accept_task", actor: { kind: "user", id: "owner" }, expectedRev: 3, issuedAt: 2000 };
const STORED = { command_id: "c1", name: "старое", actor_json: "{\"id\":\"a\",\"kind\":\"user\"}", expected_rev: 1, outcome_json: "{\"a\":1}" };

function record(input: Command) {
  const calls: string[] = [];
  const { trace } = tracer((line) => calls.push(line), input.failTrap, input.trap);
  const tx = {
    run(sql: string, params: readonly unknown[]) {
      calls.push(`run ${sql} ${params.map(show).join(" ")}`);
      if (input.failRun) throw new Error("run");
      return { changes: input.changes ?? 1, lastInsertRowid: 1 };
    },
    get(sql: string, params: readonly unknown[]) {
      calls.push(`get ${sql} ${params.map(show).join(" ")}`);
      if (input.failGet) throw new Error("get");
      return input.row;
    },
    all: () => { throw new Error("all"); },
    updateByRev: () => { throw new Error("updateByRev"); },
  } as unknown as Tx;
  const envelope = trace({ ...ENVELOPE, ...input.envelope }, "envelope") as CommandEnvelope;
  const made = input.outcome === undefined ? { status: "ok" } : input.outcome();
  const value = input.opaque ? made : trace(made, "outcome");
  const result = outcome(() => recordCommand(tx, envelope, value));
  return { calls, result };
}

function commands() {
  const cases: Record<string, Command> = {};
  const blanks = { commandId: "", name: "  ", actor: { kind: "user", id: "" } };
  for (let mask = 0; mask < 16; mask++) {
    const envelope = Object.fromEntries(Object.entries(blanks).filter((_, bit) => mask & (1 << bit)));
    cases[`preconditions:${mask}`] = { envelope, ...(mask & 8 ? { outcome: () => new Date(0) } : {}) };
  }
  for (const [index, value] of ["", "\t\n", undefined, null, 5, {}, "x"].entries()) {
    cases[`commandId:${index}`] = { envelope: { commandId: value } };
    cases[`name:${index}`] = { envelope: { name: value } };
    cases[`actorId:${index}`] = { envelope: { actor: { kind: "user", id: value } } };
  }
  cases.actorMissing = { envelope: { actor: undefined } };
  cases.actorNull = { envelope: { actor: null } };
  cases.actorBad = { envelope: { actor: { kind: "user", id: "owner", at: new Date(0) } } };
  cases.actorAndOutcomeBad = { envelope: { actor: { kind: "user", id: "owner", extra: () => 1 } }, outcome: () => new Map() };
  const outcomes = [undefined, null, false, 0, "", { z: 1, a: [2] }, Number.NaN, () => 1, new Set(), self({}, "me"), nested(1_000_000, (v) => [v])];
  for (const [index, value] of outcomes.entries()) {
    const make = () => value;
    cases[`outcome:${index}:new`] = { outcome: make, opaque: index === 10 };
    if (index < 9) cases[`outcome:${index}:duplicate`] = { outcome: make, changes: 0, row: STORED };
  }
  cases.noExpectedRev = { envelope: { expectedRev: undefined } };
  cases.zeroExpectedRev = { envelope: { expectedRev: 0 } };
  cases.twoChanges = { changes: 2 };
  cases.duplicate = { changes: 0, row: STORED };
  cases.duplicateNullOutcome = { changes: 0, row: { ...STORED, outcome_json: null, actor_json: null, expected_rev: null } };
  cases.duplicateNoRow = { changes: 0, row: undefined };
  cases.duplicateBadJson = { changes: 0, row: { ...STORED, outcome_json: "{" } };
  cases.failRun = { failRun: true };
  cases.failGet = { changes: 0, failGet: true };
  return cases;
}

function commandJournal() {
  const rows: Record<string, unknown> = {};
  for (const [name, input] of Object.entries(commands())) rows[name] = record(input);
  const total = record({}).calls.filter((line) => !line.startsWith("run ")).length;
  for (let i = 1; i <= total; i++) {
    rows[`trap:error:${i}`] = record({ failTrap: i });
    rows[`trap:range:${i}`] = record({ failTrap: i, trap: () => new RangeError("range") }).result;
  }
  rows.poisoned = poisonedUnit();
  return rows;
}

/** Отказ команды отравляет открытую единицу работы, даже если обработчик его перехватил. */
function poisonedUnit() {
  const calls: string[] = [];
  const port = {
    transaction<T>(fn: () => T): T {
      calls.push("begin");
      try {
        const value = fn();
        calls.push("commit");
        return value;
      } catch (error) {
        calls.push("rollback");
        throw error;
      }
    },
    run: () => (calls.push("run"), { changes: 1, lastInsertRowid: 1 }),
    get: () => undefined,
    all: () => [],
  };
  const unit = createUnitOfWork(port, () => null);
  const result = outcome(() => unit.run((tx) => {
    const inner = outcome(() => recordCommand(tx, { ...ENVELOPE, name: "" }, 1));
    calls.push(`caught ${JSON.stringify(inner)}`);
    return 1;
  }));
  return { calls, result };
}

// ── runStartupIdentityCheck и quarantine ──────────────────────────────────────────────────────────

const RUN_STEPS = ["ok", "errorBefore", "errorAfter", "throwBefore", "throwAfter"] as const;
type RunStep = (typeof RUN_STEPS)[number];
const HOOKS = ["none", "ok", "error", "string", "object", "storage", "resolved", "rejected", "thenable"] as const;
type Hook = (typeof HOOKS)[number];
type Found = "unreadable" | "missing" | "kvBad" | "kvThrows" | "mismatch" | "rollback" | "rollbackKnown" | "rollbackOtherRecord" | "rollbackBadRecord" | "keyMissing" | "equal" | "emptyKv";

interface Startup {
  found: Found;
  safe?: boolean;
  hook?: Hook;
  runs?: readonly RunStep[];
  failWrite?: "restored_from" | "hook";
  failDep?: "now" | "current" | "enter";
}

function metaRows(found: Found) {
  if (found === "missing") return [];
  if (found === "unreadable") return [{ key: "instance_uuid", value: "u" }];
  const rows = [
    ["instance_uuid", "u"], ["node_id", "n"], ["role", "standalone"], ["persist_gen", "5"],
    ["key_state", found === "keyMissing" ? "key_missing" : "ok"],
  ];
  const known = { reason: "db_rollback_detected", kv_gen: 9, meta_gen: 5, detected_at: 1 };
  if (found === "rollbackKnown") rows.push(["restored_from", JSON.stringify(known)]);
  if (found === "rollbackOtherRecord") rows.push(["restored_from", JSON.stringify({ ...known, kv_gen: 8 })]);
  if (found === "rollbackBadRecord") rows.push(["restored_from", "{"]);
  return rows.map(([key, value]) => ({ key, value }));
}

function kvValue(found: Found): unknown {
  if (found === "kvBad") return "x";
  if (found === "mismatch") return { instance_uuid: "other", gen: 1 };
  if (found === "emptyKv") return undefined;
  return { instance_uuid: "u", gen: found.startsWith("rollback") ? 9 : 5 };
}

function hookFor(kind: Hook, log: Log, failWrite: boolean) {
  if (kind === "none") return undefined;
  return function (this: unknown, reason: string, tx: Tx): unknown {
    log(`hook ${reason} this=${show(this)}`);
    tx.run(failWrite ? "HOOK FAIL" : "HOOK", [reason]);
    if (kind === "error") throw new Error("хук");
    if (kind === "string") throw "строка";
    if (kind === "object") throw { message: 7 };
    if (kind === "storage") throw { code: "busy" };
    if (kind === "resolved") return Promise.resolve(1);
    if (kind === "rejected") return Promise.reject(new Error("позже"));
    if (kind === "thenable") return { then: (ok: unknown, bad: unknown) => log(`then ${typeof ok} ${typeof bad}`) };
    return 1;
  };
}

/** Единица работы с заданным исходом каждого вызова `run`. */
function fakeUnit(input: Startup, log: Log) {
  let unit = 0;
  const tx = {
    run(sql: string, params: readonly unknown[] = []) {
      log(`tx.run ${sql} ${params.map(show).join(" ")}`);
      if ((input.failWrite === "restored_from" && params.includes("restored_from")) || sql === "HOOK FAIL") throw new Error(`диск ${sql.slice(0, 6)}`);
      return { changes: 1, lastInsertRowid: 1 };
    },
    get: (sql: string) => void log(`tx.get ${sql}`),
  } as unknown as Tx;
  const body = (fn: (t: Tx) => unknown, at: number) => {
    try {
      return fn(tx);
    } catch (error) {
      log(`rollback#${at}`);
      throw error;
    }
  };
  return {
    run(fn: (t: Tx) => unknown) {
      const step = input.runs?.[unit] ?? "ok";
      const at = unit++;
      log(`run#${at} ${step}`);
      const busy = { ok: false as const, error: { code: "busy", message: `занято ${at}`, reason: "r" } };
      if (step === "errorBefore") return busy;
      if (step === "throwBefore") throw new Error(`begin ${at}`);
      const value = body(fn, at);
      if (step === "errorAfter") return busy;
      if (step === "throwAfter") throw new Error(`commit ${at}`);
      log(`commit#${at}`);
      return { ok: true as const, value };
    },
    read(fn: (reader: unknown) => unknown) {
      log("read");
      return fn({ all: () => metaRows(input.found), get: () => undefined });
    },
  };
}

/** Зависимости старта; каждое обращение к ним и их вызов попадают в журнал. */
function fakeDeps(input: Startup, log: Log): StartupCheckDeps {
  let clock = 1000;
  const dep = (name: "now" | "current" | "enter", line: string) => {
    log(line);
    if (input.failDep === name) throw new Error(name);
  };
  const raw = {
    uow: fakeUnit(input, log),
    kv: {
      get: async () => {
        log("kv.get");
        if (input.found === "kvThrows") throw new Error("kv");
        return kvValue(input.found);
      },
      set: async () => void log("kv.set"),
    },
    state: {
      current: () => (dep("current", "state.current"), input.safe ? "schema_too_new" : null),
      enter: (reason: string) => (dep("enter", `state.enter ${reason}`), true),
    },
    now: () => (dep("now", "now"), ++clock),
    createdBy: "test",
    onQuarantine: hookFor(input.hook ?? "ok", log, input.failWrite === "hook"),
  };
  return new Proxy(raw, { get: (target, key, receiver) => (log(`deps.${String(key)}`), Reflect.get(target, key, receiver)) }) as unknown as StartupCheckDeps;
}

async function startup(input: Startup) {
  const calls: string[] = [];
  const deps = fakeDeps(input, (line) => calls.push(line));
  let result: unknown;
  try {
    result = { value: show(await runStartupIdentityCheck(deps)) };
  } catch (error) {
    result = { error: failure(error) };
  }
  return { calls, result };
}

const FOUND: readonly Found[] = ["unreadable", "missing", "kvBad", "kvThrows", "mismatch", "rollback", "rollbackKnown", "rollbackOtherRecord", "rollbackBadRecord", "keyMissing", "equal", "emptyKv"];

const product = <A, B>(left: readonly A[], right: readonly B[]): [A, B][] => left.flatMap((a) => right.map((b): [A, B] => [a, b]));

const foundCases = () => Object.fromEntries(product(FOUND, [false, true]).map(([found, safe]) => [`found:${found}:${safe}`, { found, safe }]));

/** Отказы обеих единиц работы: сведения о восстановлении есть (rollback) и нет (keyMissing). */
function runCases() {
  const cases: Record<string, Startup> = {};
  const steps = product(RUN_STEPS, RUN_STEPS);
  for (const [found, safe] of product(["rollback", "keyMissing"] as const, [false, true])) {
    for (const [hook, runs] of product(["none", "ok", "error", "resolved"] as const, steps)) {
      cases[`runs:${found}:${safe}:${hook}:${runs[0]}:${runs[1]}`] = { found, safe, hook, runs };
    }
  }
  return cases;
}

function hookCases() {
  const cases: Record<string, Startup> = {};
  for (const [hook, safe] of product(HOOKS, [false, true])) {
    for (const failWrite of ["restored_from", "hook"] as const) cases[`write:${hook}:${safe}:${failWrite}`] = { found: "rollback", safe, hook, failWrite };
    cases[`hook:${hook}:${safe}`] = { found: "rollback", safe, hook };
  }
  return cases;
}

function dependencyCases() {
  const cases: Record<string, Startup> = {};
  for (const [failDep, found] of product(["now", "current", "enter"] as const, ["rollback", "keyMissing", "missing"] as const)) {
    for (const hook of ["ok", "error"] as const) cases[`dep:${failDep}:${found}:${hook}`] = { found, hook, failDep };
  }
  return cases;
}

const startupCases = (): Record<string, Startup> => ({ ...foundCases(), ...runCases(), ...hookCases(), ...dependencyCases() });

async function startupJournal() {
  const rows: Record<string, unknown> = {};
  const lines: string[] = [];
  const index = new Map<string, number>();
  // Строки журнала повторяются сотни раз: в эталоне они лежат таблицей, случай хранит номера.
  const intern = (line: string) => {
    if (!index.has(line)) index.set(line, lines.push(line) - 1);
    return index.get(line)!;
  };
  for (const [name, input] of Object.entries(startupCases())) {
    const run = await startup(input);
    rows[name] = `${run.calls.map(intern).join(" ")} | ${intern(JSON.stringify(run.result))}`;
  }
  return { lines, rows };
}

const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

describe("QD-02: совпадение с базой", () => {
  it("sha256Hex: байты на фиксированных входах, всех кодовых единицах и границах", () => {
    const now = shaJournal();
    expect([now.singles.differsFromNode, now.combinations.differsFromNode, now.lengths.differsFromNode]).toEqual([0, 0, 0]);
    expect(now.texts).toEqual(TEXTS.map(nodeSha));
    expect(plain(now)).toStrictEqual(golden.sha);
  }, SLOW);

  it("canonicalJson: результаты, отказы и порядок обращений", () => {
    expect(plain(canonicalJournal())).toStrictEqual(golden.canonical);
  }, SLOW);

  it("computeEventHash: хэши событий побайтно", () => {
    expect(plain(eventJournal())).toStrictEqual(golden.events);
  });

  it("recordCommand: отказы, обращения и записи", () => {
    expect(plain(commandJournal())).toStrictEqual(golden.commands);
  }, SLOW);

  it("quarantine: порядок «событие — состояние», отказы записи и хука", async () => {
    expect(plain(await startupJournal())).toStrictEqual(golden.startup);
  }, SLOW);
});

// Литералы на каждую вынесенную часть; закрытые части проверяются через публичные функции.
describe("QD-02: вынесенные части", () => {
  it("проверка объекта: ключ-символ раньше геттера, геттер не вызван", () => {
    let called = 0;
    const value = { get a() { return ++called; }, [Symbol("s")]: 1 };
    expect(() => canonicalJson(value)).toThrow("ключ-символ");
    expect(called).toBe(0);
  });

  it("проверка формы: дыра в массиве и чужой прототип отвергаются, undefined у ключа пропускается", () => {
    expect(() => canonicalJson([, 1])).toThrow("разреженный массив или лишние свойства массива");
    expect(() => canonicalJson(new Date(0))).toThrow("не простой объект (Date, Map, Set или класс)");
    expect(canonicalJson({ b: 2, a: 1, c: undefined })).toBe("{\"a\":1,\"b\":2}");
  });

  it("скаляры: не конечное число и недопустимый тип", () => {
    expect(() => canonicalJson(Number.NaN)).toThrow("число не конечно");
    expect(() => canonicalJson(1n)).toThrow("недопустимый тип bigint");
    expect([canonicalJson(null), canonicalJson("a"), canonicalJson(false), canonicalJson(-0)]).toEqual(["null", "\"a\"", "false", "0"]);
  });

  it("кодовая точка в UTF-8: границы 1, 2, 3 и 4 байт", () => {
    for (const text of ["\u007f", "\u0080", "\u07ff", "\u0800", "\uffff", "\u{10000}", "\u{10ffff}"]) expect(sha256Hex(text)).toBe(nodeSha(text));
    expect(sha256Hex("\ud800")).toBe(nodeSha("\ufffd"));
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("проверка конверта и сериализация: порядок отказов и два сохранения одной команды", () => {
    const storage = createTestStorage();
    try {
      expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
      const unit = createUnitOfWork(storage.port, () => null);
      const save = (over: Partial<CommandEnvelope>, value: unknown) => unit.run((tx) => recordCommand(tx, { ...ENVELOPE, ...over }, value));
      expect(save({ commandId: "", name: "", actor: { kind: "", id: "" } }, 1)).toMatchObject({ ok: false, error: { reason: "command_id_required" } });
      expect(save({ name: "", actor: { kind: "", id: "" } }, 1)).toMatchObject({ ok: false, error: { reason: "name_required" } });
      expect(save({ actor: { kind: "user", id: " " } }, new Date(0))).toMatchObject({ ok: false, error: { reason: "actor_required" } });
      expect(save({}, new Date(0))).toMatchObject({ ok: false, error: { reason: "payload_not_canonical" } });
      expect(save({}, 1)).toEqual({ ok: true, value: { recorded: true, outcome: 1 } });
      expect(save({}, 2)).toEqual({ ok: true, value: { recorded: false, outcome: 1 } });
    } finally {
      storage.close();
    }
  });

  it("запись карантина и его итог: причины, безопасный режим, асинхронный хук", async () => {
    expect((await startup({ found: "missing" })).result).toEqual({ value: "{\"status\":\"quarantined\",\"reason\":\"identity_missing\"}" });
    expect((await startup({ found: "unreadable" })).result).toEqual({ value: "{\"status\":\"quarantined\",\"reason\":\"meta_unreadable\"}" });
    expect((await startup({ found: "rollback", safe: true })).calls.filter((line) => line.startsWith("hook"))).toEqual([]);
    const late = await startup({ found: "rollback", hook: "resolved" });
    expect(late.result).toMatchObject({ error: { message: expect.stringContaining("Хук карантина должен быть синхронным") } });
    expect(late.calls.at(-1)).toBe("state.enter db_rollback_detected");
  });
});
