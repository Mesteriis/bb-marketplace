import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterAll, beforeAll, expect, it } from "vitest";
import entry from "../../host.ts";
import { createQualityMeasure, type QualityMeasureBb } from "../../src/adapters/bb/quality-measure.ts";
import { createRustCore, type RustCore } from "../../src/adapters/bb/rust-core.ts";
import { buildCoreWasm, loadRawHost, type BuiltCore } from "../support/rust-artifact.ts";
import { createSandbox } from "../support/p3c-repo-facts.ts";
import { qualityRepository } from "../support/quality-measure-fixture.ts";

let wasm: BuiltCore;
let core: RustCore;

beforeAll(async () => {
  wasm = buildCoreWasm();
  core = createRustCore({ artifactPath: wasm.path });
  await core.start();
}, 120_000);
afterAll(() => core?.dispose());

const payload = (text: string) => ({ path: "a.js", text, rules_version: "complexity-1" });

it("wasm укладывается в 3 МиБ и разбирает 256 вложенных пар скобок", () => {
  expect(wasm.bytes.byteLength).toBeLessThanOrEqual(3_145_728);
  const text = `function f(){ return ${"(".repeat(256)}0${")".repeat(256)}; }`;
  expect(core.call("quality_measure_file", payload(text))).toEqual({
    status: "measured", gaps: [], symbols: [{ id: "a.js#f#1", name: "f", line: 1, end_line: 1, complexity: 1 }],
  });
});

it.each([
  "(".repeat(100_000),
  `${"(".repeat(10_000)}0${")".repeat(10_000)}`,
])("изолирует трап парсера и продолжает работу на новом экземпляре", (text) => {
  const before = core.diagnostics().instances;
  expect(() => core.call("quality_measure_file", payload(text))).toThrow(expect.objectContaining({ code: "core_source_trap" }));
  expect(core.state()).toBe("ready");
  expect(core.diagnostics().instances - before).toBe(1);
  expect(core.call("quality_measure_file", payload("function f() {}"))).toEqual({
    status: "measured", gaps: [], symbols: [{ id: "a.js#f#1", name: "f", line: 1, end_line: 1, complexity: 1 }],
  });
});

it("входной предел анализатора проверяется адаптером и мостом", async () => {
  const local = createRustCore({ artifactPath: wasm.path, wrapExports(exports) {
    return { ...exports, imperium_call: (...args) => {
      entered += 1;
      return exports.imperium_call(...args);
    } };
  } });
  let entered = 0;
  try {
    await local.start();
    expect(entered).toBe(1);
    const input = payload("\0".repeat(700_000));
    expect(() => local.call("quality_measure_file", input)).toThrow(expect.objectContaining({ code: "limit_exceeded" }));
    expect(entered).toBe(1);
    const raw = await loadRawHost(wasm.bytes);
    const request = new TextEncoder().encode(JSON.stringify({ abi: 1, schema: 1, op: "quality_measure_file", payload: input }));
    const answer = raw.call(request);
    expect(answer.status).toBe(0);
    expect(new TextDecoder().decode(answer.output)).toBe(
      '{"abi":1,"error":{"code":"limit_exceeded","message_key":"core.error.limit_exceeded","params":{"direction":"input"}},"ok":false,"schema":1}',
    );
  } finally {
    local.dispose();
  }
});

it("порт измеряет коммиты временного Git через настоящий wasm", async () => {
  const sandbox = createSandbox();
  const host = experimental_createHostEntryHarness(entry);
  try {
    const { repository, base, head, branch, defaultBranch } = await qualityRepository(sandbox);
    const call = (name: string, input: unknown): Promise<unknown> =>
      (host.experimental_call as unknown as (name: string, body: unknown) => Promise<unknown>)(name, input);
    const bb = { hosts: { experimental_client: () => ({ call }) } } as unknown as QualityMeasureBb;
    const result = await createQualityMeasure(bb, core).measure({
      hostId: "test", repository, branch, defaultBranch, head, copy: null, today: "2026-12-27",
    });
    expect(result).toMatchObject({ ok: true, value: {
      base, head, files: expect.arrayContaining([
        expect.objectContaining({ path: "added.test.ts", head: { lines: 3, symbols: [{ name: "added", line: 1, endLine: 3, complexity: 2 }] } }),
        expect.objectContaining({ path: "invalid.ts", head: { lines: 1, symbols: null } }),
      ]),
    } });
  } finally {
    await host.experimental_dispose();
    sandbox.close();
  }
});
