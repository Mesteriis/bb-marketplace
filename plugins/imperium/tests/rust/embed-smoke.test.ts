// Связка TypeScript ↔ Rust на СОБРАННОМ wasm (PR-01, карточка pr-rust.md, проверки 3, 5, 8). Артефакт — во временном каталоге.
import { writeFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRustCore, type RustCoreExports } from "../../src/adapters/bb/rust-core.ts";
import { buildCoreWasm, loadRawHost, type BuiltCore } from "../support/rust-artifact.ts";

// ADR-0013 §5.1: тест, создавший экземпляр ядра, освобождает его.
const owned: { dispose(): void }[] = [];
const own = <Core extends { dispose(): void }>(core: Core): Core => (owned.push(core), core);
afterEach(() => {
  for (const core of owned.splice(0)) core.dispose();
});

let release: BuiltCore;
let testOps: BuiltCore;
beforeAll(() => {
  release = buildCoreWasm();
  testOps = buildCoreWasm({ testOps: true });
}, 120_000);

const enc = new TextEncoder();
const dec = new TextDecoder();
const envelope = (op: string, payload: string, abi = 1, schema = 1): Uint8Array => enc.encode(`{"abi":${abi},"schema":${schema},"op":"${op}","payload":${payload}}`);

describe("артефакт: форма модуля (проверка 3)", () => {
  it("без импортов, ровно пять экспортов ABI v1", () => {
    const m = new WebAssembly.Module(release.bytes as Uint8Array<ArrayBuffer>);
    expect(WebAssembly.Module.imports(m)).toEqual([]);
    expect(WebAssembly.Module.exports(m).map((x) => x.name).sort()).toEqual(["imperium_abi_version", "imperium_alloc", "imperium_call", "imperium_free", "memory"]);
  });

  it("поставляемая сборка не содержит тестовых операций; сборка test-ops отличается", () => {
    expect(release.sha256).not.toBe(testOps.sha256);
  });

  it("сырой вход: статусы и ответы по ABI", async () => {
    const host = await loadRawHost(release.bytes);
    expect((host.exports as unknown as RustCoreExports).imperium_abi_version()).toBe(1);
    const ok = host.call(envelope("core_info", "{}"));
    expect(ok.status).toBe(0);
    expect(dec.decode(ok.output)).toBe(`{"abi":1,"ok":true,"result":{"core_version":"${release.coreVersion}","schema_version":1},"schema":1}`);
    expect(dec.decode(host.call(envelope("echo", "{}", 2)).output)).toContain('"code":"unsupported_abi"');
    expect(dec.decode(host.call(envelope("echo", "{}", 1, 2)).output)).toContain('"code":"unsupported_schema"');
    expect(dec.decode(host.call(envelope("zzz", "{}")).output)).toContain('"code":"unsupported_op"');
    expect(dec.decode(host.call(envelope("echo", '{"Token":"x"}')).output)).toContain('"code":"forbidden_key"'); // запрещённый ключ — и на стороне модуля
  });
});

describe("лимиты 16 МиБ (проверка 5)", () => {
  it("вход ровно 16 МиБ принят, на байт больше — статус 1 без выполнения", async () => {
    const host = await loadRawHost(release.bytes);
    const head = '{"abi":1,"schema":1,"op":"echo","payload":"';
    const tail = '"}';
    const exact = enc.encode(head + "a".repeat(16 * 1024 * 1024 - head.length - tail.length) + tail);
    expect(exact.length).toBe(16 * 1024 * 1024);
    const r = host.call(exact);
    expect(r.status).toBe(0);
    expect(dec.decode(r.output.subarray(0, 40)).startsWith('{"abi":1,"ok":true,"result":"aaaaaaaaaa')).toBe(true);
    const over = new Uint8Array(16 * 1024 * 1024 + 1).fill(0x20);
    const e = host.exports as unknown as RustCoreExports;
    // Прямой вызов с длиной выше лимита: модуль отказывает до чтения памяти.
    const slots = e.imperium_alloc(16);
    expect(e.imperium_call(slots, over.length, slots, slots + 8)).toBe(1);
    e.imperium_free(slots, 16);
  }, 60_000);

  it("выход выше лимита модуль заменяет коротким limit_exceeded (операция test_big)", async () => {
    const host = await loadRawHost(testOps.bytes);
    const r = host.call(envelope("test_big", '{"bytes":16777216}'));
    expect(r.status).toBe(0);
    expect(dec.decode(r.output)).toContain('"code":"limit_exceeded"');
    expect(r.output.length).toBeLessThan(300);
  }, 60_000);

  it("чужие адреса модуль не разыменовывает: статус 4, без trap", async () => {
    const host = await loadRawHost(release.bytes);
    const e = host.exports as unknown as RustCoreExports;
    const slots = e.imperium_alloc(16);
    expect(e.imperium_call(8, 16, slots, slots + 8)).toBe(4); // вход вне выделенных блоков
    expect(e.imperium_call(slots, 16, 0, slots + 8)).toBe(4); // слот вне блоков
    expect(e.imperium_call(slots, 17, slots, slots + 8)).toBe(4); // за границей блока
    e.imperium_free(slots, 16);
    e.imperium_free(slots, 16); // двойное освобождение — без эффекта
    e.imperium_free(123456, 8);
    expect(host.call(envelope("core_info", "{}")).status).toBe(0); // модуль жив
  });
});

async function memoryAfterManyEchoes(built: BuiltCore): Promise<{ before: number; after: number }> {
  let memory!: WebAssembly.Memory;
  const core = own(createRustCore({ artifactPath: built.path, wrapExports: (e) => ((memory = e.memory), e) }));
  await core.start();
  const payload = { s: "я".repeat(512) }; // 1 КиБ в UTF-8
  for (let i = 0; i < 50; i += 1) core.call("echo", payload); // прогрев аллокатора
  const before = memory.buffer.byteLength;
  for (let i = 0; i < 10_000; i += 1) core.call("echo", payload);
  return { before, after: memory.buffer.byteLength };
}

describe("память не растёт (проверка 3)", () => {
  it("сборка по умолчанию, 10 000 × echo 1 КиБ: рост линейной памяти — ноль", async () => {
    const { before, after } = await memoryAfterManyEchoes(release);
    console.log(`MEMORY default build: ${before} → ${after} байт (${after / 65536} стр.)`);
    expect(after).toBe(before);
    // Стек по умолчанию — 1 МиБ, поэтому абсолютный размер больше 1 МиБ уже после старта (см. вариант ниже).
    expect(after).toBeLessThanOrEqual(20 * 65536);
  }, 60_000);

  it("сборка со стеком 256 КиБ (-zstack-size=262144): память ≤ 1 МиБ и не растёт; глубокие входы работают", async () => {
    const small = buildCoreWasm({ stackSize: 262_144 });
    const { before, after } = await memoryAfterManyEchoes(small);
    console.log(`MEMORY stack-256K build: ${before} → ${after} байт (${after / 65536} стр.)`);
    expect(after).toBe(before);
    expect(after).toBeLessThanOrEqual(1024 * 1024);
    const core = own(createRustCore({ artifactPath: small.path }));
    await core.start();
    let deep: unknown = 1;
    for (let i = 0; i < 62; i += 1) deep = [deep];
    expect(core.call("echo", deep as never)).toEqual(deep);
    expect(core.call("echo", Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i])))).toHaveProperty("k4999", 4999);
  }, 120_000);
});

describe("фаз через настоящий wasm: ни одного trap (проверка 9б, часть)", () => {
  it("5 000 мутированных конвертов → всегда статус 0 и канонический ответ", async () => {
    const host = await loadRawHost(release.bytes);
    let seed = 1;
    const next = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed >>> 0;
    };
    const base = enc.encode('{"abi":1,"schema":1,"op":"echo","payload":{"id":"9007199254740993","a":[1,"\\u00e9",{"b":null}],"t":true}}');
    for (let i = 0; i < 5000; i += 1) {
      const v = Array.from(base);
      for (let k = 0, n = 1 + (next() % 4); k < n; k += 1) {
        const at = next() % v.length;
        const kind = next() % 4;
        if (kind === 0) v.length = at;
        else if (kind === 1) v.splice(at, 0, next() & 0xff);
        else if (kind === 2) v.splice(at, 1);
        else v[at] = (v[at] ?? 0) ^ (1 << (next() % 8));
        if (v.length === 0) v.push(0x7b);
      }
      const r = host.call(Uint8Array.from(v));
      expect(r.status, `вход ${i}`).toBe(0);
      expect(() => JSON.parse(dec.decode(r.output)), `ответ ${i}`).not.toThrow();
    }
  }, 60_000);
});

describe("замеры (проверка 8; в отчёт, не пороги)", () => {
  it("холодный старт, p50/p95 вызова echo 1 КиБ и 1 МиБ с преобразованием в обе стороны, размер .wasm", async () => {
    const pct = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] as number;
    const t0 = performance.now();
    const first = own(createRustCore({ artifactPath: release.path }));
    await first.start();
    const coldFirst = performance.now() - t0;
    const colds: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const c = own(createRustCore({ artifactPath: release.path }));
      const a = performance.now();
      await c.start();
      colds.push(performance.now() - a);
    }
    const core = first;
    const out: Record<string, unknown> = { node: process.versions.node, v8: process.versions.v8, wasmBytes: release.bytes.length, sha256: release.sha256, coldStartFirstMs: +coldFirst.toFixed(2), coldStartMedianMs: +pct(colds, 0.5).toFixed(2), coldStartRuns: colds.length + 1 };
    for (const [name, size, reps] of [["echo_1KiB", 1024, 3000], ["echo_1MiB", 1024 * 1024, 1000]] as const) {
      const payload = { s: "a".repeat(size - 40) }; // конверт вместе с обёрткой — около size байт
      for (let i = 0; i < 100; i += 1) core.call("echo", payload);
      const times: number[] = [];
      for (let i = 0; i < reps; i += 1) {
        const a = performance.now();
        core.call("echo", payload);
        times.push(performance.now() - a);
      }
      out[name] = { reps, p50Ms: +pct(times, 0.5).toFixed(4), p95Ms: +pct(times, 0.95).toFixed(4) };
    }
    console.log("MEASURE", JSON.stringify(out));
    const file = process.env.IMPERIUM_RUST_MEASURE_OUT;
    if (file !== undefined && file !== "") writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
    expect(core.state()).toBe("ready");
  }, 120_000);
});

describe("S-01: воспроизводимость между машинами", () => {
  it("в собранном модуле нет путей машины сборки (/Users/, /home/, C:\\)", () => {
    const text = Buffer.from(release.bytes).toString("latin1");
    for (const needle of ["/Users/", "/home/", "C:\\", ".rustup", ".cargo"]) expect(text.includes(needle), needle).toBe(false);
  });
});

describe("D114: вход по всему конверту", () => {
  it("core_info принимает 1 МиБ, следующий байт даёт штатный отказ", async () => {
    const host = await loadRawHost(release.bytes);
    const echo = envelope("echo", '"' + "x".repeat(1_048_532) + '"');
    expect(echo.length).toBe(1_048_577);
    expect(JSON.parse(dec.decode(host.call(echo).output)).ok).toBe(true);
    const exact = envelope("core_info", "{}".padEnd(1_048_528));
    expect(exact.length).toBe(1_048_576);
    expect(dec.decode(host.call(exact).output)).toContain('"ok":true');
    const over = host.call(envelope("core_info", "{}".padEnd(1_048_529)));
    expect(over.status).toBe(0);
    expect(JSON.parse(dec.decode(over.output))).toMatchObject({
      ok: false, error: { code: "limit_exceeded", params: { direction: "input", what: "service_input" } },
    });
  });
});

it("D114: короткий отказ выхода без роста памяти не заменяет экземпляр", async () => {
  const host = await loadRawHost(testOps.bytes);
  const refusal = host.call(envelope("test_big", '{"bytes":16777216}'));
  expect(refusal.status).toBe(0);
  expect(refusal.output.length).toBe(139);
  let replay = false;
  const core = own(createRustCore({ artifactPath: release.path, wrapExports: (e) => ({
    ...e, imperium_call(...args) {
      const status = e.imperium_call(...args);
      if (replay) {
        const view = new DataView(e.memory.buffer);
        const length = view.getUint32(args[3], true);
        if (length !== 139) throw new Error("неожиданная длина ответа echo");
        new Uint8Array(e.memory.buffer, view.getUint32(args[2], true), length).set(refusal.output);
      }
      return status;
    },
  }) }));
  await core.start();
  replay = true;
  expect(() => core.call("echo", "x".repeat(97))).toThrowError(expect.objectContaining({
    code: "limit_exceeded", params: { direction: "output" },
  }));
  replay = false;
  expect(core.diagnostics()).toMatchObject({ state: "ready", instances: 1, instanceRecycles: 0 });
  expect(core.call("echo", 42)).toBe(42);
}, 60_000);
