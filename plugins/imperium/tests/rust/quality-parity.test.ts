import { generateKeyPairSync, sign, verify } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createRustCore, gateVerdictSchema, type GateFacts, type GateVerdict, type RustJson } from "../../src/adapters/bb/rust-core.ts";
import { buildCoreWasm, loadRawHost } from "../support/rust-artifact.ts";
import { canonicalBytes } from "../../src/core/federation/protocol/canonical-json.ts";

// ADR-0013 §5.1: тест, создавший экземпляр ядра, освобождает его.
const owned: { dispose(): void }[] = [];
const own = <Core extends { dispose(): void }>(core: Core): Core => (owned.push(core), core);
afterEach(() => {
  for (const core of owned.splice(0)) core.dispose();
});

let core: ReturnType<typeof createRustCore>;
afterAll(() => core.dispose());
let raw: Awaited<ReturnType<typeof loadRawHost>>;
beforeAll(async () => {
  const wasm = buildCoreWasm();
  raw = await loadRawHost(wasm.bytes);
  core = createRustCore({ artifactPath: wasm.path });
  await core.start();
}, 120_000);

const X = "6a7e2114b2cdbc9006c668ca288e8e97";
const F = "b8ef7771ffd96becb9754fab7b0c89cf1c27d11e902fffca85c4126d086cf798";
const base_commit = "b".repeat(40),
  snapshot_sha256 = "5".repeat(64),
  policy_sha256 = "a".repeat(64);
const metric = { path: "src/a.ts", symbol: "f", rule: "max-complexity" };
const finding = { ...metric, id: X, kind: "debt" as const, observed: 13, threshold: 10, in_base: true };
const key = { profile: "static" as const, id: null };
const ran = { ...key, state: "ran" as const, cause: null, findings: [finding] };
function facts(mode: GateFacts["policy"]["mode"] = "strict"): GateFacts {
  return {
    snapshot: { base_commit, candidate_commit: "c".repeat(40), snapshot_sha256, changed_paths: ["src/a.ts"] },
    policy: {
      revision: "1/0",
      sha256: policy_sha256,
      mode,
      profiles: [{ ...key, required: true }],
      exclusions: [],
      exceptions_now: "0",
    },
    env_fingerprint: "env1",
    budget_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    core_version: "1.0.0",
    rules_version: "1",
    expected: { base_commit, policy_sha256, snapshot_sha256 },
    profiles: [ran],
    base_measure: null,
  };
}
const decide = (f: RustJson) => core.call("quality_decide", f) as GateVerdict;

it("ADR14: строгий вердикт байт в байт", () => {
  const payload = facts();
  const result = {
    status: "red",
    blocking: true,
    deferred: false,
    charge: 0,
    finding_ids: [X],
    error_fingerprint: F,
    observed_violations: 1,
    reasons: ["violation_required"],
    gaps: [],
    decision_id: "3d97c16e1fdb485939562106e42ab53ca483e8dd3c94a97e43a3d743b6eeba21",
  };
  expect(decide(payload)).toEqual(result);
  expect(raw.call(canonicalBytes({ abi: 1, schema: 1, op: "quality_decide", payload })).output).toEqual(
    canonicalBytes({ abi: 1, schema: 1, ok: true, result }),
  );
});

const keys = generateKeyPairSync("ed25519");
function identity(f: GateFacts) {
  return {
    snapshot: f.snapshot,
    env_fingerprint: f.env_fingerprint,
    policy_revision: f.policy.revision,
    policy_sha256: f.policy.sha256,
    rules_version: f.rules_version,
    core_version: f.core_version,
    budget_sha256: f.budget_sha256,
  };
}
function packet(f: GateFacts) {
  const bytes = canonicalBytes({
    input: identity(f),
    profiles: f.profiles,
    base_measure: f.base_measure,
  });
  return { bytes, signature: sign(null, bytes, keys.privateKey) };
}
function assemble(f: GateFacts, { bytes, signature }: ReturnType<typeof packet>): GateFacts {
  if (!verify(null, bytes, keys.publicKey, signature)) throw Error("signature");
  const p = JSON.parse(Buffer.from(bytes).toString());
  if (!Buffer.from(canonicalBytes(p.input)).equals(canonicalBytes(identity(f)))) throw Error("input");
  return { ...f, profiles: p.profiles, base_measure: p.base_measure };
}
function permutations(f: GateFacts, expected: Partial<GateVerdict>) {
  const reverse = structuredClone(f);
  reverse.profiles.reverse();
  reverse.policy.profiles.reverse();
  reverse.base_measure?.symbols.reverse();
  for (const p of reverse.profiles) p.findings.reverse();
  const first = decide(f);
  expect(first).toMatchObject(expected);
  for (const input of [f, reverse]) {
    expect(decide(input)).toEqual(first);
    expect(decide(assemble(input, packet(input)))).toEqual(first);
  }
}
const red = {
  status: "red",
  blocking: true,
  deferred: false,
  charge: 0,
  finding_ids: [X] as string[],
  error_fingerprint: F,
} as const;
const insufficient = {
  status: "insufficient",
  blocking: true,
  deferred: false,
  charge: 1,
  finding_ids: [] as string[],
  error_fingerprint: null,
} as const;
const tool = { ...insufficient, status: "tool_error" as const };
const wait = { ...insufficient, deferred: true, charge: 0 as const };
const passed = { ...insufficient, status: "passed" as const, blocking: false, charge: 0 as const };
const stale = { ...insufficient, status: "stale" as const, charge: 0 as const, reasons: ["stale_base" as const] };
const capacity = { state: "not_run", cause: "no_capacity_before_claim" } as const;
const after = { state: "not_run", cause: "permission_after_claim" } as const;
const error = { state: "error", cause: "process_error" } as const;
const firstId = "3d97c16e1fdb485939562106e42ab53ca483e8dd3c94a97e43a3d743b6eeba21";
const secondId = "4e68557211f47b6e0c1b41b1583f93fd3ab03c4cfbfe95b3059e5301be32b784";

it.each([
  [capacity, true, { ...red, decision_id: firstId }, "no_capacity_before_claim"],
  [after, true, { ...insufficient, decision_id: secondId }, null],
  [{ state: "not_run", cause: "permission_before_claim" }, true, insufficient, null],
  [{ state: "error", cause: "lost_after_claim" }, true, tool, null],
  [null, true, insufficient, null],
  [after, false, red, "permission_after_claim"],
  [{ state: "error", cause: "probe_error" }, false, red, "probe_error"],
] as const)("ADR14: пара %j, обязательность %s", (state, required, result, gap) => {
  for (const profile of ["performance", "project-checks"] as const) {
    const f = facts();
    const second = { profile, id: "s" };
    f.policy.profiles.push({ ...second, required });
    if (state) f.profiles.push({ ...second, ...state, findings: [] });
    permutations(f, { ...result, finding_ids: [...result.finding_ids], gaps: gap ? [profile + ":s:" + gap] : [] });
  }
});

it("ADR14b: ожидания и ошибки", () => {
  const f = facts();
  const second = { profile: "performance" as const, id: "s" };
  f.policy.profiles.push({ ...second, required: true });
  f.profiles = [
    { ...ran, findings: [] },
    { ...second, ...capacity, findings: [] },
  ];
  permutations(f, wait);
  f.profiles[0] = { ...key, ...capacity, findings: [] };
  permutations(f, wait);
  f.profiles[0] = { ...key, ...error, findings: [] };
  permutations(f, { ...tool, gaps: ["performance:s:no_capacity_before_claim"] });
  f.profiles = [
    { ...ran, findings: [] },
    { ...second, ...error, findings: [] },
  ];
  f.policy.profiles[1].required = false;
  permutations(f, { ...passed, gaps: ["performance:s:process_error"] });
});

it.each([
  ["observe", false, 0, ["gate_passed_observe", "violation_required"]],
  ["strict", true, 1, ["violation_required"]],
  ["no-regression", true, 1, ["regression_new_symbol"]],
] as const)("ADR14: таблица %s", (mode, blocking, charge, reasons) => {
  const f = facts(mode);
  if (mode === "no-regression") f.base_measure = { base_commit, rules_version: "1", profile: "static", symbols: [] };
  permutations(f, { ...red, finding_ids: [X], blocking, reasons: [...reasons], observed_violations: 1 });
  if (!blocking) expect(decide(f).reasons).toContain("gate_passed_observe");
  f.policy.profiles[0].required = false;
  permutations(f, { ...passed, gaps: ["static::violation"] });
  f.policy.profiles[0].required = true;
  f.profiles = [{ ...ran, findings: [] }];
  permutations(f, passed);
  f.base_measure = null;
  f.profiles = [{ ...key, state: "not_applicable", cause: null, findings: [] }];
  permutations(f, { ...passed, gaps: ["profile_not_applicable:ts/js"] });
  f.profiles = [{ ...key, state: "not_run", cause: "missing_data", findings: [] }];
  permutations(f, { ...insufficient, blocking, charge, reasons: ["profile_insufficient"] });
  f.profiles = [{ ...key, ...error, findings: [] }];
  permutations(f, { ...tool, blocking, charge, reasons: ["profile_tool_error"] });
  f.expected.snapshot_sha256 = "a".repeat(64);
  permutations(f, { ...tool, blocking, charge: 0 });
  f.profiles = [];
  permutations(f, { ...stale, reasons: ["stale_snapshot"] });
  f.expected = { base_commit, policy_sha256: "b".repeat(64), snapshot_sha256 };
  permutations(f, { ...stale, reasons: ["stale_policy"] });
  f.expected = { base_commit: "d".repeat(40), policy_sha256, snapshot_sha256 };
  permutations(f, stale);
  f.expected = { base_commit, policy_sha256, snapshot_sha256 };
  permutations(f, { ...insufficient, blocking, charge, reasons: ["profile_insufficient"] });
});

it.each([
  [12, 12, passed, ["debt_carried", "gate_passed"], red],
  [13, 13, passed, ["debt_carried", "gate_passed"], red],
  [13, 12, passed, ["debt_carried", "gate_passed"], red],
  [12, 13, red, ["regression_known_symbol"], red],
  [null, 13, red, ["regression_new_symbol"], red],
  [null, 11, red, ["regression_new_symbol"], red],
  [null, 10, passed, ["gate_passed"], passed],
] as const)("ADR14: база %s, кандидат %i", (value, observed, result, reasons, strict) => {
  const f = facts("no-regression");
  f.rules_version = "2";
  f.base_measure = {
    profile: "static",
    base_commit,
    rules_version: "2",
    symbols: value === null ? [] : [{ ...metric, value }],
  };
  f.profiles = [{ ...ran, findings: [{ ...finding, observed }] }];
  independent(f);
  permutations(f, { ...result, reasons: [...reasons] });
  f.profiles[0].findings.push({ ...finding, symbol: "other", id: "4".repeat(32), observed: 9 });
  f.base_measure.symbols.push({ ...metric, symbol: "other", value: 5 });
  permutations(f, { ...result, reasons: [...reasons] });
  f.base_measure = null;
  permutations(f, { ...insufficient, reasons: ["profile_insufficient"] });
  f.policy.mode = "strict";
  permutations(f, strict);
});

it("ADR14: пустой замер, смена версии и отсутствие политики", () => {
  const f = facts("no-regression");
  f.rules_version = "2";
  f.profiles = [{ ...ran, findings: [] }];
  f.base_measure = { profile: "static", base_commit, rules_version: "2", symbols: [] };
  independent(f);
  permutations(f, { ...passed, reasons: ["gate_passed"] });
  f.base_measure.rules_version = "1";
  permutations(f, stale);
  f.base_measure.rules_version = "2";
  f.base_measure.base_commit = "d".repeat(40);
  permutations(f, stale);
  f.base_measure = null;
  permutations(f, { ...insufficient, reasons: ["profile_insufficient"] });
  f.policy.mode = "observe";
  f.policy.revision = "0/0";
  f.policy.sha256 = f.expected.policy_sha256 = "c4d5fd5ee73328707cdf6adafa0c27b1bc1022fadb5a2ffd5bf1bccc0227154f";
  permutations(f, passed);
  expect(decide(f).reasons).toContain("policy_missing_default_observe");
});

it("ADR14: чужой вход, подпись, поля и ключи", () => {
  const f = facts();
  const p = packet(f);
  expect(() => assemble({ ...f, env_fingerprint: "env2" }, p)).toThrow("input");
  p.signature[0] ^= 1;
  expect(() => assemble(f, p)).toThrow("signature");
  const invalid = (input: RustJson) =>
    expect(() => decide(input)).toThrow(expect.objectContaining({ code: "invalid_request" }));
  const { profiles, base_measure, ...rest } = f;
  invalid({ ...rest, profiles });
  invalid({ ...rest, base_measure });
  const extras: Record<string, RustJson>[] = [
    { required: false },
    { mode: "observe" },
    { charge: 0 },
    { status: "passed" },
    { deferred: true },
    { decision_id: X },
    { cause: "missing_data" },
    { profile: "architecture" },
    { state: "not_applicable" },
  ];
  for (const extra of extras) {
    invalid({ ...f, profiles: [{ ...ran, ...extra }] });
  }
  invalid({ ...f, profiles: [ran, ran] });
  invalid({ ...f, policy: { ...f.policy, profiles: [...f.policy.profiles, ...f.policy.profiles] } });
  const row = { ...metric, value: 12 };
  for (const symbols of [[row, row], [metric], [{ ...row, value: -1 }], [{ ...row, value: "12" }]]) {
    invalid({
      ...facts("no-regression"),
      base_measure: { base_commit, profile: "static", rules_version: "1", symbols },
    });
  }
  for (const name of ["path", "symbol", "observed", "threshold", "rule"]) {
    const item: Record<string, RustJson> = { ...finding };
    delete item[name];
    invalid({ ...f, profiles: [{ ...ran, findings: [item] }] });
  }
  const bad = { ...f, profiles: [{ ...ran, required: false }] };
  invalid(assemble(f, packet(bad)));
});

it.each([
  [
    null,
    "3b3f3268caf0079f4313ca96ae0d542eac8f4d5a29666a3dbcd6367bcb94f370",
    "b1509c64e3e652d6931583c49d8dd3ad087ff816b7df694a8ab29a2cc9a50518",
    "88969550fbd7c15d821f45c29737b102b95ef5ae548bfd5b2054950a466a907e",
  ],
  [
    "2",
    "c85dc43a197e7e3875a3460e4621ed4172d07a7203763e242d52a2655ea5ea98",
    "319edf4242e751d9ae7fefbbc131c110d6fc0cec7cf14a0bfbecf78517350b12",
    "0511509dcfa033134e14b67ec60dbd4284eda866bc102dec521755c9b7391a8b",
  ],
])("ADR14b: план %s", (wrapper_revision, env, input_id, decision_id) => {
  const plan = { environment_revision: null, os: "linux", target: "n", toolchain_revision: null, wrapper_revision };
  expect(core.call("sha256", { bytes_base64: Buffer.from(canonicalBytes(plan)).toString("base64") })).toBe(env);
  const f = facts();
  f.env_fingerprint = env!;
  f.profiles = [{ ...ran, findings: [] }];
  permutations(f, { ...passed, decision_id: decision_id! });
  expect(
    core.call("quality_decision_id", { input_id, status: "passed", mode: "strict", blocking: false, finding_ids: [] }),
  ).toBe(decision_id);
});

it("ADR14b: бинарные 8 МиБ и отказы кодировки", () => {
  const data = Buffer.alloc(8388609);
  for (let i = 0; i < data.length; i++) data[i] = i & 255;
  const hash = (bytes_base64: string) => core.call("sha256", { bytes_base64 });
  expect(hash(data.subarray(0, -1).toString("base64"))).toBe(
    "7d212b9c884f5c77896de960ae17cc341cda43b14d6a971f34ca29ebd4badf7f",
  );
  expect(() => hash(data.toString("base64"))).toThrow(expect.objectContaining({ code: "limit_exceeded" }));
  for (const bad of ["AB==", "A===", "A=AA", "A A=", "YWJj\n", "ZA", "__==", "AAB="]) {
    expect(() => hash(bad)).toThrow(expect.objectContaining({ code: "invalid_argument" }));
  }
}, 60000);

it("ADR13: без артефакта нет допуска", async () => {
  const failed = own(createRustCore({ exists: () => false }));
  await expect(failed.start()).rejects.toMatchObject({ code: "core_artifact_missing" });
  expect(() => failed.call("quality_decide", facts())).toThrow(expect.objectContaining({ code: "core_unavailable" }));
});

it("ADR14: имя правила не подменяет вердикт", () => {
  const f = facts();
  const arch = { profile: "architecture" as const, id: null };
  f.policy.profiles = [{ ...arch, required: true }];
  f.profiles = [
    {
      ...arch,
      state: "ran",
      cause: null,
      findings: [{ id: X, rule: "debt_carried", kind: "violation", in_base: false }],
    },
  ];
  permutations(f, { ...red, reasons: ["violation_required"] });
});

it("ADR14: две находки и повторы", () => {
  const f = facts();
  const g = { ...finding, symbol: "g", id: "b865dc441ee2d80f2a3c71ec6257c7a3" };
  f.profiles = [{ ...ran, findings: [g, { ...finding, line: 42 }, { ...finding, line: 7 }] }];
  permutations(f, {
    ...red,
    observed_violations: 2,
    finding_ids: [X, "b865dc441ee2d80f2a3c71ec6257c7a3"],
    error_fingerprint: "2deed20f058cf0a49119ce7eeb3c9220c10448223dff6ddde2592c6fa3cc4c1b",
    decision_id: "b5436858de76e96357ab84f768b09a5821b19caf0f7114475a92bed790d60f3f",
  });
});

it.each([
  [0, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  [55, "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318"],
  [56, "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"],
  [63, "7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34"],
  [64, "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"],
  [65, "635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0"],
  [1000000, "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"],
] as const)("ADR14: SHA-256, %i байт", (size, want) => {
  expect(core.call("sha256", { bytes_base64: Buffer.alloc(size, "a").toString("base64") })).toBe(want);
});

it("ADR14: abc и отказ конверта над 16 МиБ", () => {
  expect(core.call("sha256", { bytes_base64: "YWJj" })).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  expect(() => core.call("sha256", { bytes_base64: "A".repeat(16777216) })).toThrow(
    expect.objectContaining({ code: "limit_exceeded" }),
  );
});

const policyChange = "policy_changed_in_candidate";
const controlChange = "policy_changed_in_candidate_control";
const missing = { state: "not_run", cause: "missing_data", findings: [] } as const;

it.each(["observe", "strict", "no-regression"] as const)("D104: политика и controls в %s", (mode) => {
  for (const reasons of [[policyChange], [controlChange], [policyChange, controlChange]] as const) {
    const f = facts(mode);
    if (mode === "no-regression") f.base_measure = { profile: "static", base_commit, rules_version: "1", symbols: [] };
    f.profiles = [{ ...ran, findings: reasons.map((rule) => ({ rule, kind: "violation", in_base: false, id: X })) }];
    permutations(f, { ...red, reasons: [...reasons] });
    const command = { profile: "project-checks" as const, id: "s" };
    f.policy.profiles.push({ ...command, required: true });
    f.profiles.push({ ...command, ...missing, findings: [] });
    permutations(f, { ...insufficient, charge: 0, reasons: [...reasons, "profile_insufficient"] });
  }
});

it("ADR14: пустой план performance требует missing_data", () => {
  const f = facts();
  const perf = { profile: "performance" as const, id: null };
  f.policy.profiles = [{ ...perf, required: true }];
  f.profiles = [{ ...perf, ...missing, findings: [] }];
  permutations(f, { ...insufficient, reasons: ["profile_insufficient"] });
  for (const obs of [
    { state: "not_applicable", cause: null },
    { state: "ran", cause: null },
    capacity,
    error,
  ] as const) {
    f.profiles = [{ ...perf, ...obs, findings: [] }];
    for (const input of [f, assemble(f, packet(f))]) {
      expect(() => decide(input)).toThrow(expect.objectContaining({ code: "invalid_request" }));
    }
  }
});

it.each([
  ["gate_passed", "fake_passed"],
  ['"status":"passed"', '"status":"future"'],
  ['"status":"passed"', '"status":"broken"'],
  ['"charge":0', '"charge":2'],
  ['"blocking":false', '"blocking":"bad"'],
  ['"deferred":false', '"deferreX":false'],
  ['"observed_violations":0', '"observed_violations":-1'],
  ['"decision_id":"6', '"decision_id":"z'],
  ['"gaps":[]', '"gaps":{}'],
  ['"finding_ids":[]', '"finding_ids":{}'],
  ['"error_fingerprint":null', '"error_fingerprint":true'],
])("ADR14: повреждение ответа wasm %s → %s", async (from, to) => {
  let changed = false;
  const damaged = own(createRustCore({
    artifactPath: core.diagnostics().artifactPath!,
    wrapExports: (e) => ({
      ...e,
      imperium_call(ptr, len, out, size) {
        const status = e.imperium_call(ptr, len, out, size);
        const view = new DataView(e.memory.buffer);
        const bytes = Buffer.from(e.memory.buffer, view.getUint32(out, true), view.getUint32(size, true));
        const offset = bytes.indexOf(from);
        if (offset !== -1) {
          const replacement = Buffer.from(bytes.toString().replace(from, to));
          const previous = view.getUint32(out, true);
          const length = bytes.length;
          const address = e.imperium_alloc(replacement.length);
          new Uint8Array(e.memory.buffer, address, replacement.length).set(replacement);
          e.imperium_free(previous, length);
          const slots = new DataView(e.memory.buffer);
          slots.setUint32(out, address, true);
          slots.setUint32(size, replacement.length, true);
          changed = true;
        }
        return status;
      },
    }),
  }));
  await damaged.start();
  const f = facts();
  f.profiles = [{ ...ran, findings: [] }];
  expect(() => damaged.call("quality_decide", f)).toThrow(expect.objectContaining({ code: "core_response_invalid" }));
  expect(changed).toBe(true);
  expect(damaged.state()).toBe("failed");
});

const original = facts();
const identityRequest = {
  input_id: "1".repeat(64),
  mode: "strict",
  status: "passed",
  blocking: false,
  finding_ids: [],
};
it.each([
  ["policy.mode", { ...original, policy: { ...original.policy, mode: "future" } }],
  [
    "policy.profile",
    { ...original, policy: { ...original.policy, profiles: [{ ...key, profile: "future", required: true }] } },
  ],
  ["base.profile", { ...original, base_measure: { profile: "future", rules_version: "1", base_commit, symbols: [] } }],
  ["profile", { ...original, profiles: [{ ...ran, profile: "future" }] }],
  ["state", { ...original, profiles: [{ ...ran, state: "future" }] }],
  ["cause", { ...original, profiles: [{ ...ran, cause: "future" }] }],
  ["kind", { ...original, profiles: [{ ...ran, findings: [{ ...finding, kind: "future" }] }] }],
] as const)("ADR13: неизвестное перечисление %s", (_, input) => {
  expect(() => decide(input)).toThrow(expect.objectContaining({ code: "unsupported_value" }));
});
it.each(["mode", "status"])("ADR13: quality_decision_id %s", (field) => {
  expect(() => core.call("quality_decision_id", { ...identityRequest, [field]: "future" })).toThrow(
    expect.objectContaining({ code: "unsupported_value" }),
  );
});
const modes = ["observe", "strict", "no-regression"] as const;
it.each(modes)("ADR14: язык анализатора в %s", (mode) => {
  const f = facts(mode);
  f.snapshot.changed_paths = ["src/a.rs"];
  const all = ["static", "architecture", "i18n"] as const;
  for (const [profiles, gaps] of [
    [["static"], ["profile_not_applicable:ts/js"]],
    [["architecture"], ["profile_not_applicable:ts/js"]],
    [["i18n"], ["profile_not_applicable:json"]],
    [all, ["profile_not_applicable:json", "profile_not_applicable:ts/js"]],
  ] as const) {
    f.policy.profiles = profiles.map((profile) => ({ profile, id: null, required: true }));
    f.profiles = profiles.map((profile) => ({ profile, id: null, state: "not_applicable", cause: null, findings: [] }));
    permutations(f, { ...passed, gaps: [...gaps] });
  }
});
it("ADR14: лишний язык отвергается", () => {
  const f = facts();
  const bad = { ...key, state: "not_applicable" as const, cause: null, language: "rust", findings: [] };
  f.profiles = [bad];
  for (const input of [f, assemble(f, packet(f))])
    expect(() => decide(input)).toThrow(expect.objectContaining({ code: "invalid_request" }));
});

function independent(f: GateFacts) {
  const arch = { profile: "architecture" as const, id: null };
  f.policy.profiles.push({ ...arch, required: true });
  f.profiles.push({ ...arch, state: "ran", cause: null, findings: [] });
}
it("ADR14: замена реквизита меняет решение через ABI", () => {
  const f = facts();
  for (const other of [
    { ...f, policy: { ...f.policy, revision: "2/0" } },
    { ...f, snapshot: { ...f.snapshot, candidate_commit: "d".repeat(40) } },
    { ...f, env_fingerprint: "env2" },
    { ...f, profiles: [{ ...ran, findings: [{ ...finding, id: "4".repeat(32) }] }] },
  ])
    expect(decide(other).decision_id).not.toBe(firstId);
});

it("D104: изменение controls не является метрикой символа", () => {
  const f = facts("observe");
  f.profiles = [{ ...ran, findings: [{ ...finding, kind: "violation", rule: controlChange, observed: 1 }] }];
  permutations(f, {
    ...red,
    reasons: ["policy_changed_in_candidate_control"],
    decision_id: "0ff1678149a51dd415ee0c893eb437d1cea37c2ebd52cf35b0f1a9853df76e6f",
  });
});

const siblings = [
  { state: "ran", cause: null },
  { state: "not_applicable", cause: null },
  { state: "not_run", cause: "missing_data" },
  error,
] as const;
for (const mode of modes) {
  for (const required of [true, false]) {
    for (const rule of [policyChange, controlChange] as const) {
      it.each(siblings)("D104 " + mode + " required=" + required + " " + rule + " сосед $state", (sibling) => {
        const f = facts(mode);
        if (mode === "no-regression")
          f.base_measure = { profile: "static", base_commit, rules_version: "1", symbols: [] };
        const arch = { profile: "architecture" as const, id: null };
        f.policy.profiles = [
          { ...key, required },
          { ...arch, required: false },
        ];
        const change = { id: X, rule, kind: "violation" as const, in_base: false };
        f.profiles = [
          { ...ran, findings: [change] },
          { ...arch, ...sibling, findings: [] },
        ];
        permutations(f, { ...red, reasons: [rule] });
        if (mode === "no-regression" && !required) {
          f.base_measure = null;
          permutations(f, { ...red, reasons: [rule] });
        }
        if (sibling.state !== "ran") {
          const invalid = { ...key, ...sibling, findings: [change] };
          expect(() => decide({ ...f, profiles: [invalid] })).toThrow(
            expect.objectContaining({ code: "invalid_request" }),
          );
        }
      });
      it("D104 " + mode + " required=" + required + " " + rule + " обязательная команда", () => {
        const f = facts(mode);
        if (mode === "no-regression")
          f.base_measure = { profile: "static", base_commit, rules_version: "1", symbols: [] };
        f.policy.profiles[0].required = required;
        const cmd = { profile: "project-checks" as const, id: "s" };
        f.profiles = [{ ...ran, findings: [{ id: X, rule, kind: "violation", in_base: false }] }];
        permutations(f, { ...red, reasons: [rule], gaps: [] });
        f.policy.profiles.push({ ...cmd, required: true });
        permutations(f, { ...insufficient, charge: 0, reasons: [rule, "profile_insufficient"] });
        f.profiles.push({ ...cmd, ...missing, findings: [] });
        permutations(f, { ...insufficient, charge: 0, reasons: [rule, "profile_insufficient"] });
        f.profiles[1] = { ...cmd, ...error, findings: [] };
        permutations(f, { ...tool, charge: 0, reasons: [rule, "profile_tool_error"] });
      });
    }
  }
}

async function expectInvalidResult<T>(op: string, payload: RustJson, corrupt: (result: T) => unknown) {
  let armed = false;
  let changed = false;
  const damaged = own(createRustCore({
    artifactPath: core.diagnostics().artifactPath!,
    wrapExports: (e) => ({
      ...e,
      imperium_call(ptr, len, out, size) {
        const status = e.imperium_call(ptr, len, out, size);
        if (!armed || status !== 0) return status;
        const view = new DataView(e.memory.buffer);
        const address = view.getUint32(out, true);
        const length = view.getUint32(size, true);
        const bytes = Buffer.from(e.memory.buffer, address, length);
        const reply = JSON.parse(bytes.toString());
        if (!reply.ok) return status;
        const replacement = Buffer.from(canonicalBytes({ ...reply, result: corrupt(reply.result) }));
        changed = !bytes.equals(replacement);
        const target = e.imperium_alloc(replacement.length);
        new Uint8Array(e.memory.buffer, target, replacement.length).set(replacement);
        e.imperium_free(address, length);
        const slots = new DataView(e.memory.buffer);
        slots.setUint32(out, target, true);
        slots.setUint32(size, replacement.length, true);
        return status;
      },
    }),
  }));
  await damaged.start();
  armed = true;
  expect(() => damaged.call(op, payload)).toThrow(expect.objectContaining({ code: "core_response_invalid" }));
  expect(changed).toBe(true);
  expect(damaged.state()).toBe("failed");
}

it("ADR14: sha256 пустого входа", () => {
  expect(core.call("sha256", { bytes_base64: "" })).toBe(
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
});

for (const [op, payload] of [["sha256", { bytes_base64: "" }], ["quality_decision_id", identityRequest]] as const) {
  it.each(["zzzz", "gggg", "ABCD"])("ADR13: " + op + " префикс %s", (prefix) =>
    expectInvalidResult(op, payload, (hash: string) => prefix + hash.slice(4)),
  );
  it.each(["0".repeat(63), "0".repeat(65), null])("ADR13: " + op + " неверный result %s", (value) =>
    expectInvalidResult(op, payload, () => value),
  );
}

it("ADR14: множество статусов вердикта", () => {
  expect(new Set(gateVerdictSchema.shape.status.options)).toEqual(
    new Set(["passed", "red", "insufficient", "stale", "tool_error"]),
  );
});

it("ADR13: подмена passed на absent в ответе quality_decide", () => {
  const f = facts();
  f.profiles = [{ ...ran, findings: [] }];
  return expectInvalidResult("quality_decide", f, (result: GateVerdict) =>
    result.status === "passed" ? { ...result, status: "absent" } : result,
  );
});

it.each([
  { profile: "architecture", id: null },
  { profile: "i18n", id: null },
  { profile: "project-checks", id: "s" },
  { profile: "performance", id: "s" },
] as const)("D104: controls в $profile блокирует observe", (carrier) => {
  const f = facts("observe");
  f.policy.profiles = [{ ...carrier, required: true }];
  f.profiles = [
    {
      ...carrier,
      state: "ran",
      cause: null,
      findings: [{ id: X, rule: controlChange, kind: "violation", in_base: false }],
    },
  ];
  expect(decide(f)).toMatchObject({
    status: "red",
    blocking: true,
    deferred: false,
    charge: 0,
    reasons: ["policy_changed_in_candidate_control"],
  });
});
