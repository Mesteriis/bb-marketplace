// Адаптер Rust-ядра (PR-01, ADR-0013 §2–§5): старт, сверка артефакта, вызов, отказы. Артефакт собирается в $TMPDIR
// (`tests/support/rust-artifact.ts`), в `native/` ничего не пишется.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildCoreWasm, type BuiltCore } from "../../../tests/support/rust-artifact.ts";
import {
  RUST_CORE_FORBIDDEN_KEYS,
  RustCoreError,
  createRustCore,
  locateRustCoreArtifact,
  type RustCore,
  type RustCoreExports,
  type RustCoreOptions,
} from "./rust-core.ts";

// ADR-0013 §5.1: тест, создавший экземпляр ядра, освобождает его.
const owned: { dispose(): void }[] = [];
const own = <Core extends { dispose(): void }>(core: Core): Core => (owned.push(core), core);
afterEach(() => {
  for (const core of owned.splice(0)) core.dispose();
});

let release: BuiltCore;
let testOps: BuiltCore;
const scratch: string[] = [];

beforeAll(() => {
  release = buildCoreWasm();
  testOps = buildCoreWasm({ testOps: true });
}, 120_000);
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** Каталог в виде `native/` с заданными файлами. */
function nativeDir(files: { wasm?: Uint8Array; sha?: string | null; info?: unknown }): string {
  const dir = mkdtempSync(join(tmpdir(), "imperium-native-"));
  scratch.push(dir);
  const wasm = files.wasm ?? release.bytes;
  writeFileSync(join(dir, "imperium-core.wasm"), wasm);
  const sha = files.sha === undefined ? createHash("sha256").update(wasm).digest("hex") : files.sha;
  if (sha !== null) writeFileSync(join(dir, "imperium-core.wasm.sha256"), `${sha}  imperium-core.wasm\n`);
  const info = files.info === undefined ? { core_version: release.coreVersion, abi: 1, schema: 1 } : files.info;
  if (info !== null) writeFileSync(join(dir, "BUILD-INFO.json"), JSON.stringify(info));
  return join(dir, "imperium-core.wasm");
}

async function started(options: RustCoreOptions = {}, built: BuiltCore = release): Promise<RustCore> {
  const core = own(createRustCore({ artifactPath: built.path, ...options }));
  await core.start();
  return core;
}

const codeOf = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof RustCoreError ? error.code : `не RustCoreError: ${String(error)}`;
  }
};
const startCode = async (core: RustCore): Promise<string | null> => {
  try {
    await core.start();
    return null;
  } catch (error) {
    return error instanceof RustCoreError ? error.code : `не RustCoreError: ${String(error)}`;
  }
};

describe("locateRustCoreArtifact: режимы dist/server.js и «из исходника»", () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p);
  it("dist/server.js → ../native", () => {
    expect(locateRustCoreArtifact("file:///p/plugin/dist/server.js", has("/p/plugin/native/imperium-core.wasm"))).toBe("/p/plugin/native/imperium-core.wasm");
  });
  it("src/adapters/bb/rust-core.ts → ../../../native", () => {
    expect(locateRustCoreArtifact("file:///p/plugin/src/adapters/bb/rust-core.ts", has("/p/plugin/native/imperium-core.wasm"))).toBe("/p/plugin/native/imperium-core.wasm");
  });
  it("берётся ближайший каталог; чужой native выше четырёх уровней не виден", () => {
    expect(locateRustCoreArtifact("file:///p/plugin/dist/server.js", has("/p/native/imperium-core.wasm", "/p/plugin/native/imperium-core.wasm"))).toBe("/p/plugin/native/imperium-core.wasm");
    expect(locateRustCoreArtifact("file:///a/b/c/d/e/f.js", has("/native/imperium-core.wasm"))).toBeNull();
  });
  it("нет артефакта → null", () => {
    expect(locateRustCoreArtifact("file:///p/plugin/dist/server.js", () => false)).toBeNull();
  });
});

describe("старт и сверка артефакта (ADR-0013 §2, §4)", () => {
  it("штатный старт: ready, sha256 и core_version из файлов рядом", async () => {
    const core = await started();
    expect(core.state()).toBe("ready");
    expect(core.diagnostics()).toMatchObject({ state: "ready", failure: null, sha256: release.sha256, coreVersion: release.coreVersion, calls: 0 });
  });

  it("артефакт не найден → core_artifact_missing, ядро failed", async () => {
    const core = own(createRustCore({ artifactPath: "/nonexistent/imperium-core.wasm" }));
    expect(await startCode(core)).toBe("core_artifact_missing");
    expect(core.state()).toBe("failed");
  });

  it("нет .sha256 или нет BUILD-INFO.json → core_artifact_mismatch", async () => {
    expect(await startCode(own(createRustCore({ artifactPath: nativeDir({ sha: null }) })))).toBe("core_artifact_mismatch");
    expect(await startCode(own(createRustCore({ artifactPath: nativeDir({ info: null }) })))).toBe("core_artifact_mismatch");
  });

  it("подмена одного байта артефакта → core_artifact_mismatch (sha256)", async () => {
    const tampered = new Uint8Array(release.bytes);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    const path = nativeDir({ wasm: tampered, sha: release.sha256 });
    const core = own(createRustCore({ artifactPath: path }));
    await expect(core.start()).rejects.toMatchObject({ code: "core_artifact_mismatch", params: { reason: "sha256" } });
    expect(codeOf(() => core.call("core_info"))).toBe("core_unavailable");
  });

  it("core_version в BUILD-INFO не совпадает с core_info → core_artifact_mismatch", async () => {
    const core = own(createRustCore({ artifactPath: nativeDir({ info: { core_version: "9.9.9", abi: 1, schema: 1 } }) }));
    await expect(core.start()).rejects.toMatchObject({ code: "core_artifact_mismatch", params: { reason: "core_version" } });
  });

  it("BUILD-INFO с другим abi/schema → core_artifact_mismatch", async () => {
    expect(await startCode(own(createRustCore({ artifactPath: nativeDir({ info: { core_version: release.coreVersion, abi: 2, schema: 1 } }) })))).toBe("core_artifact_mismatch");
  });

  it("модуль с импортом из окружения отвергается до вызова", async () => {
    const withImport = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 9, 1, 3, 101, 110, 118, 1, 102, 0, 0]);
    const core = own(createRustCore({ artifactPath: nativeDir({ wasm: withImport }) }));
    await expect(core.start()).rejects.toMatchObject({ code: "core_load_failed", params: { reason: "imports_not_allowed" } });
  });

  it("пустой модуль (нет экспортов ABI), мусор и пустой файл → core_load_failed", async () => {
    const empty = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0]);
    await expect(own(createRustCore({ artifactPath: nativeDir({ wasm: empty }) })).start()).rejects.toMatchObject({ code: "core_load_failed", params: { reason: "exports" } });
    await expect(own(createRustCore({ artifactPath: nativeDir({ wasm: Uint8Array.from([1, 2, 3, 4]) }) })).start()).rejects.toMatchObject({ code: "core_load_failed" });
    await expect(own(createRustCore({ artifactPath: nativeDir({ wasm: new Uint8Array(0), sha: "0".repeat(64) }) })).start()).rejects.toMatchObject({ code: "core_load_failed" });
  });

  it("модуль другой версии ABI → unsupported_abi", async () => {
    const core = own(createRustCore({ artifactPath: release.path, wrapExports: (e) => ({ ...e, imperium_abi_version: () => 2 }) }));
    expect(await startCode(core)).toBe("unsupported_abi");
  });

  it("вызов до старта и после отказа старта → core_unavailable", async () => {
    expect(codeOf(() => own(createRustCore({ artifactPath: release.path })).call("core_info"))).toBe("core_unavailable");
  });

  it("повторный start() — явная перезагрузка из failed", async () => {
    let healthy = false;
    const core = own(createRustCore({
      artifactPath: release.path,
      readFile: (p) => (healthy ? readFileSync(p) : new Uint8Array([1, 2, 3])),
    }));
    expect(await startCode(core)).toBe("core_load_failed");
    healthy = true;
    await core.start();
    expect(core.state()).toBe("ready");
  });
});

describe("вызов: данные без потери точности и отказ до отправки", () => {
  it("core_info и echo; ID и время — строками, целые ≤ 2^53−1 — числами", async () => {
    const core = await started();
    expect(core.call("core_info")).toEqual({ core_version: release.coreVersion, schema_version: 1 });
    const payload = { id: "9007199254740993", ts: "-5", ms: "9223372036854775807", n: 9007199254740991, m: -9007199254740991, text: "Привет 😀 \u2028", list: [null, true, 0] };
    expect(core.call("echo", payload)).toEqual(payload);
  });

  it("значения вне грамматики отклоняются хостом до вызова (invalid_request)", async () => {
    const core = await started();
    const calls = core.diagnostics().calls;
    class Foo {}
    const bad: unknown[] = [0.5, 2 ** 53, -(2 ** 53), Number.NaN, Number.POSITIVE_INFINITY, -0, 10n, undefined, () => 1, Symbol("x"), new Date(), new Foo(), new Map(), "\ud800", { k: "\udc00" }, { "\ud800": 1 }];
    for (const value of bad) expect(codeOf(() => core.call("echo", { v: value as never })), String(typeof value)).toBe("invalid_request");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(codeOf(() => core.call("echo", cyclic as never))).toBe("invalid_request");
    let deep: unknown = 1;
    for (let i = 0; i < 70; i += 1) deep = [deep];
    expect(codeOf(() => core.call("echo", deep as never))).toBe("invalid_request");
    expect(core.state()).toBe("ready");
    expect(core.diagnostics().calls).toBe(calls + bad.length + 2); // считаются как попытки, до модуля не доходят
  });

  it("запрещённые ключи — отказ хоста на любой глубине и в любом написании", async () => {
    const core = await started();
    for (const key of [...RUST_CORE_FORBIDDEN_KEYS, "Token", "API-KEY", "Api_Key"]) {
      expect(codeOf(() => core.call("echo", { a: [{ [key]: "v" }] })), key).toBe("forbidden_key");
    }
    expect(core.call("echo", { note: "token" })).toEqual({ note: "token" });
  });

  it("имя операции проверяется; неизвестное → unsupported_op от модуля", async () => {
    const core = await started();
    for (const op of ["", "Echo", "echo!", "../x", "a b"]) expect(codeOf(() => core.call(op)), op).toBe("invalid_request");
    expect(codeOf(() => core.call("no_such_op"))).toBe("unsupported_op");
    expect(core.state()).toBe("ready");
  });

  it("версии abi/schema выше поддерживаемых → unsupported_abi / unsupported_schema, без паники", async () => {
    const core = await started();
    expect(codeOf(() => core.call("echo", {}, { abi: 2, schema: 1 }))).toBe("unsupported_abi");
    expect(codeOf(() => core.call("echo", {}, { abi: 1, schema: 2 }))).toBe("unsupported_schema");
    expect(core.state()).toBe("ready");
  });

  it("ошибки операции приходят кодом и безопасными params", async () => {
    const core = await started();
    try {
      core.call("core_info", { x: 1 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(RustCoreError);
      expect((error as RustCoreError).code).toBe("invalid_payload");
    }
  });
});

describe("лимиты с обеих сторон (ADR-0013 §3)", () => {
  it("хост не вызывает модуль, если запрос выше его лимита", async () => {
    let imperiumCalls = 0;
    const core = await started({ limit: 1024, wrapExports: (e) => ({ ...e, imperium_call: (...a) => ((imperiumCalls += 1), e.imperium_call(...a)) }) });
    const before = imperiumCalls; // самотест старта
    expect(codeOf(() => core.call("echo", { s: "x".repeat(2000) }))).toBe("limit_exceeded");
    expect(imperiumCalls).toBe(before);
    expect(core.state()).toBe("ready");
  });

  it("ответ выше лимита хоста → limit_exceeded, блок ответа освобождён", async () => {
    const freed: Array<[number, number]> = [];
    const core = await started({ limit: 2048, wrapExports: (e) => ({ ...e, imperium_free: (p, n) => (freed.push([p, n]), e.imperium_free(p, n)) }) }, testOps);
    freed.length = 0;
    // Запрос крошечный, ответ модуля (4000 знаков) выше лимита хоста.
    expect(codeOf(() => core.call("test_big", { bytes: 4000 }))).toBe("limit_exceeded");
    expect(freed.length).toBe(3); // слоты, вход и блок ответа — каждый один раз
    // ADR-0013 §5: `limit_exceeded` на выводе — прежний экземпляр больше не используется.
    expect(core.state()).toBe("failed");
    expect(codeOf(() => core.call("echo", {}))).toBe("core_unavailable");
  });

  it("лимит модуля срабатывает независимо от хоста (хост с большим лимитом)", async () => {
    const core = await started({ limit: 64 * 1024 * 1024 });
    expect(codeOf(() => core.call("echo", { s: "x".repeat(16 * 1024 * 1024) }))).toBe("limit_exceeded");
    expect(core.state()).toBe("ready");
  }, 60_000);
});

describe("повреждённый ответ → core_response_invalid; решение не применяется", () => {
  const mutations: Array<[string, (t: string) => string]> = [
    ["неверное направление лимита", () => '{"abi":1,"error":{"code":"limit_exceeded","message_key":"core.error.limit_exceeded","params":{"direction":"other"}},"ok":false,"schema":1}'],
    ["усечённый", (t) => t.slice(0, t.length - 5)],
    ["не JSON", () => "<html>"],
    ["ok без result", () => '{"abi":1,"ok":true,"schema":1}'],
    ["ok:false без error", () => '{"abi":1,"ok":false,"schema":1}'],
    ["чужой abi", (t) => t.replace('"abi":1', '"abi":9')],
    ["чужая schema", (t) => t.replace('"schema":1', '"schema":3')],
    ["пробелы (не каноническая запись)", (t) => t.replace(",", ", ")],
    ["дубль ключа", () => '{"abi":1,"abi":1,"ok":true,"result":1,"schema":1}'],
    ["лишнее поле", (t) => t.replace('"ok":true', '"extra":1,"ok":true')],
    ["неканонический порядок", () => '{"ok":true,"abi":1,"result":1,"schema":1}'],
    ["дробное число", () => '{"abi":1,"ok":true,"result":1.5,"schema":1}'],
    ["запрещённый ключ в ответе", () => '{"abi":1,"ok":true,"result":{"token":"x"},"schema":1}'],
    ["error без params", () => '{"abi":1,"error":{"code":"x","message_key":"k"},"ok":false,"schema":1}'],
    ["код не в нижнем регистре", () => '{"abi":1,"error":{"code":"Bad","message_key":"k","params":{}},"ok":false,"schema":1}'],
  ];
  for (const params of ["null", "[]", "42", '"input"']) {
    mutations.push([`error.params не объект: ${params}`, () =>
      `{"abi":1,"error":{"code":"invalid_payload","message_key":"k","params":${params}},"ok":false,"schema":1}`]);
  }
  for (const [name, mutate] of mutations) {
    it(name, async () => {
      let armed = false;
      const core = await started({
        wrapExports: (e) => ({
          ...e,
          imperium_call(inPtr, inLen, slotPtr, slotLen) {
            const status = e.imperium_call(inPtr, inLen, slotPtr, slotLen);
            if (!armed) return status;
            const dv = new DataView(e.memory.buffer);
            const ptr = dv.getUint32(slotPtr, true);
            const len = dv.getUint32(slotLen, true);
            const text = new TextDecoder().decode(new Uint8Array(e.memory.buffer, ptr, len));
            const bytes = new TextEncoder().encode(mutate(text));
            e.imperium_free(ptr, len);
            const q = e.imperium_alloc(bytes.length);
            new Uint8Array(e.memory.buffer, q, bytes.length).set(bytes);
            dv.setUint32(slotPtr, q, true);
            dv.setUint32(slotLen, bytes.length, true);
            return status;
          },
        }),
      });
      armed = true;
      expect(codeOf(() => core.call("echo", { a: 1 }))).toBe("core_response_invalid");
      // ADR-0013 §5: повреждённый ответ — ядро failed, следующий вызов не доходит до модуля.
      expect(core.state()).toBe("failed");
      expect(codeOf(() => core.call("echo", {}))).toBe("core_unavailable");
    });
  }

  it("ответ не в UTF-8 → core_response_invalid", async () => {
    let armed = false;
    const core = await started({
      wrapExports: (e) => ({
        ...e,
        imperium_call(inPtr, inLen, slotPtr, slotLen) {
          const status = e.imperium_call(inPtr, inLen, slotPtr, slotLen);
          if (armed) new Uint8Array(e.memory.buffer, new DataView(e.memory.buffer).getUint32(slotPtr, true), 2).set([0xff, 0xfe]);
          return status;
        },
      }),
    });
    armed = true;
    expect(codeOf(() => core.call("echo", {}))).toBe("core_response_invalid");
    expect(core.state()).toBe("failed");
  });
});

describe("владение памятью: каждый блок освобождается ровно один раз", () => {
  it("число free = число alloc + число ответов; повторного освобождения нет", async () => {
    const freed = new Set<number>(); // освобождено и ещё не выдано заново
    let allocs = 0;
    let frees = 0;
    let answers = 0;
    const core = await started({
      wrapExports: (e) => ({
        ...e,
        imperium_alloc(len) {
          const p = e.imperium_alloc(len);
          if (p !== 0) {
            freed.delete(p);
            allocs += 1;
          }
          return p;
        },
        imperium_free(p, len) {
          expect(freed.has(p), `двойное освобождение ${p}`).toBe(false);
          freed.add(p);
          frees += 1;
          e.imperium_free(p, len);
        },
        imperium_call(inPtr, inLen, slotPtr, slotLen) {
          const status = e.imperium_call(inPtr, inLen, slotPtr, slotLen);
          const out = new DataView(e.memory.buffer).getUint32(slotPtr, true);
          if (out !== 0) {
            freed.delete(out); // модуль выдал ответ в блоке — теперь им владеет хост до free
            answers += 1;
          }
          return status;
        },
      }),
    });
    allocs = 0;
    frees = 0;
    answers = 0;
    for (let i = 0; i < 200; i += 1) core.call("echo", { i, s: "я".repeat(i) });
    expect(codeOf(() => core.call("no_such_op"))).toBe("unsupported_op");
    expect(frees).toBe(allocs + answers);
    expect(answers).toBe(201);
  });
});

describe("panic/trap → failed → core_unavailable (ADR-0013 §5)", () => {
  it("паника в операции: ядро failed, новые вызовы не доходят до модуля, TypeScript-замены нет", async () => {
    let imperiumCalls = 0;
    let fallback = 0;
    const core = await started({ wrapExports: (e) => ({ ...e, imperium_call: (...a: Parameters<RustCoreExports["imperium_call"]>) => ((imperiumCalls += 1), e.imperium_call(...a)) } as RustCoreExports) }, testOps);
    expect(core.call("echo", { ok: 1 })).toEqual({ ok: 1 });
    expect(codeOf(() => core.call("test_panic"))).toBe("core_unavailable");
    expect(core.state()).toBe("failed");
    expect(core.diagnostics().failure).toMatch(/сбой модуля: RuntimeError/);
    const afterTrap = imperiumCalls;
    for (let i = 0; i < 5; i += 1) {
      try {
        core.call("echo", {});
        fallback += 1; // запасная реализация не включается
      } catch (error) {
        expect((error as RustCoreError).code).toBe("core_unavailable");
      }
    }
    expect(fallback).toBe(0);
    expect(imperiumCalls).toBe(afterTrap); // без обращений к модулю и без повторной загрузки
    expect(core.diagnostics().artifactPath).toBe(testOps.path); // диагностика доступна
  });

  it("явный start() после сбоя поднимает чистый экземпляр", async () => {
    const core = await started({}, testOps);
    expect(codeOf(() => core.call("test_panic"))).toBe("core_unavailable");
    await core.start();
    expect(core.state()).toBe("ready");
    expect(core.call("echo", { again: true })).toEqual({ again: true });
  });

  it("в поставляемой сборке (без test-ops) операции паники нет", async () => {
    const core = await started();
    expect(codeOf(() => core.call("test_panic"))).toBe("unsupported_op");
    expect(core.state()).toBe("ready");
  });
});

describe("B-01: большие допустимые ответы не дают RangeError (ревью T462)", () => {
  it("echo массива из 200 000 элементов равен входу", async () => {
    const core = await started();
    const input = Array.from({ length: 200_000 }, (_, i) => i % 1000);
    const out = core.call("echo", { list: input }) as { list: number[] };
    expect(out.list.length).toBe(200_000);
    expect(out.list[0]).toBe(0);
    expect(out.list[199_999]).toBe(199_999 % 1000);
    expect(out.list.every((v, i) => v === i % 1000)).toBe(true);
  }, 60_000);

  it("echo объекта из 200 000 ключей равен входу", async () => {
    const core = await started();
    const input: Record<string, number> = {};
    for (let i = 0; i < 200_000; i += 1) input[`k${i}`] = i;
    const out = core.call("echo", { map: input }) as { map: Record<string, number> };
    expect(Object.keys(out.map).length).toBe(200_000);
    expect(out.map.k0).toBe(0);
    expect(out.map.k199999).toBe(199_999);
  }, 60_000);

  it("один ответ около 16 МиБ из чисел (940 000 целых) проходит без RangeError", async () => {
    const core = await started();
    const out = core.call("echo", new Array<number>(940_000).fill(9_007_199_254_740_991)) as number[];
    expect(out.length).toBe(940_000);
    expect(out[939_999]).toBe(9_007_199_254_740_991);
  }, 120_000);
});

describe("S-02: поиск native/ не выходит за корень плагина", () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p);
  it("чужой /p/native при /p/plugin/dist/server.js без /p/plugin/native → null", () => {
    expect(locateRustCoreArtifact("file:///p/plugin/dist/server.js", has("/p/native/imperium-core.wasm"))).toBeNull();
  });
  it("не заглядывает в dist/native и в каталог плагинов выше", () => {
    expect(locateRustCoreArtifact("file:///p/plugin/dist/server.js", has("/p/plugin/dist/native/imperium-core.wasm", "/native/imperium-core.wasm"))).toBeNull();
  });
  it("из исходника: чужой native рядом с src/adapters не виден, только <корень>/native", () => {
    expect(locateRustCoreArtifact("file:///p/plugin/src/adapters/bb/rust-core.ts", has("/p/plugin/src/native/imperium-core.wasm", "/p/native/imperium-core.wasm"))).toBeNull();
    expect(locateRustCoreArtifact("file:///p/plugin/src/adapters/bb/rust-core.ts", has("/p/plugin/native/imperium-core.wasm"))).toBe("/p/plugin/native/imperium-core.wasm");
  });
});

describe("M-11: нештатный путь модуля не даёт выхода за корень плагина", () => {
  it("file:///p/plugin/foo.js и прочие каталоги вне двух режимов → null, даже если /native есть", () => {
    const has = (p: string) => p === "/native/imperium-core.wasm" || p === "/p/native/imperium-core.wasm";
    expect(locateRustCoreArtifact("file:///p/plugin/foo.js", has)).toBeNull();
    expect(locateRustCoreArtifact("file:///p/plugin/src/foo.js", has)).toBeNull();
    expect(locateRustCoreArtifact("file:///p/plugin/src/adapters/bb/rust-core.ts", (x) => x === "/p/plugin/native/imperium-core.wasm")).toBe("/p/plugin/native/imperium-core.wasm");
  });
});

describe("ревью T462/T461: мелкие замечания", () => {
  it("M-01: после trap сырой экземпляр ещё отвечает, но адаптер его не использует", async () => {
    let raw!: RustCoreExports;
    let calls = 0;
    const core = await started({ wrapExports: (e) => ((raw = e), { ...e, imperium_call: (...a: Parameters<RustCoreExports["imperium_call"]>) => ((calls += 1), e.imperium_call(...a)) }) }, testOps);
    expect(codeOf(() => core.call("test_panic"))).toBe("core_unavailable");
    // Модуль на wasm не держит «failed» (panic=abort): сырой экземпляр после trap отвечает на вызов — защита целиком в адаптере.
    const slots = raw.imperium_alloc(16);
    const input = new TextEncoder().encode('{"abi":1,"schema":1,"op":"echo","payload":1}');
    const ptr = raw.imperium_alloc(input.length);
    new Uint8Array(raw.memory.buffer, ptr, input.length).set(input);
    expect(raw.imperium_call(ptr, input.length, slots, slots + 8)).toBe(0);
    const before = calls;
    expect(codeOf(() => core.call("echo", 1))).toBe("core_unavailable");
    expect(calls).toBe(before);
  });

  it("M-04: код адаптера (core_*) от модуля не сходит за состояние адаптера → core_response_invalid", async () => {
    let armed = false;
    const core = await started({
      wrapExports: (e) => ({
        ...e,
        imperium_call(inPtr, inLen, slotPtr, slotLen) {
          const status = e.imperium_call(inPtr, inLen, slotPtr, slotLen);
          if (!armed) return status;
          const dv = new DataView(e.memory.buffer);
          const ptr = dv.getUint32(slotPtr, true);
          const len = dv.getUint32(slotLen, true);
          e.imperium_free(ptr, len);
          const text = '{"abi":1,"error":{"code":"core_unavailable","message_key":"k","params":{}},"ok":false,"schema":1}';
          const bytes = new TextEncoder().encode(text);
          const q = e.imperium_alloc(bytes.length);
          new Uint8Array(e.memory.buffer, q, bytes.length).set(bytes);
          dv.setUint32(slotPtr, q, true);
          dv.setUint32(slotLen, bytes.length, true);
          return status;
        },
      }),
    });
    armed = true;
    expect(codeOf(() => core.call("echo", {}))).toBe("core_response_invalid");
    expect(core.state()).toBe("failed"); // §5: core_response_invalid → failed
    expect(codeOf(() => core.call("echo", {}))).toBe("core_unavailable");
  });

  it("M-05: диагностика после расхождения sha256 хранит фактический хэш, повторный start() её обновляет", async () => {
    const tampered = new Uint8Array(release.bytes);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    const path = nativeDir({ wasm: tampered, sha: release.sha256 });
    const core = own(createRustCore({ artifactPath: path }));
    await startCode(core);
    expect(core.diagnostics().sha256).toBe(createHash("sha256").update(tampered).digest("hex"));
    expect(core.diagnostics().artifactPath).toBe(path);
    const missing = own(createRustCore({ artifactPath: "/nonexistent/imperium-core.wasm" }));
    await startCode(missing);
    expect(missing.diagnostics()).toMatchObject({ sha256: null, coreVersion: null });
  });

  it("QA-03: геттер, Proxy и дыра в массиве — invalid_request, а не сырое исключение", async () => {
    const core = await started();
    const getter = {
      get x(): number {
        throw new Error("boom");
      },
    };
    const proxy = new Proxy({}, { ownKeys: () => { throw new Error("boom"); } });
    expect(codeOf(() => core.call("echo", getter as never))).toBe("invalid_request");
    expect(codeOf(() => core.call("echo", proxy as never))).toBe("invalid_request");
    expect(codeOf(() => core.call("echo", [, 1] as never))).toBe("invalid_request");
    expect(core.state()).toBe("ready");
  });

  it("QA-04: граница глубины payload — 63 вложенных массива проходят, 64 — invalid_request", async () => {
    const core = await started();
    const nest = (n: number): unknown => (n === 0 ? 1 : [nest(n - 1)]);
    expect(core.call("echo", nest(63) as never)).toEqual(nest(63));
    expect(codeOf(() => core.call("echo", nest(64) as never))).toBe("invalid_request");
  });

  it("encode_failed (статус 5) → core_response_invalid, затем ядро failed; дальше core_unavailable (ADR §3а Q9, §5)", async () => {
    let imperiumCalls = 0;
    const core = await started({ wrapExports: (e) => ({ ...e, imperium_call: (...a: Parameters<RustCoreExports["imperium_call"]>) => ((imperiumCalls += 1), e.imperium_call(...a)) }) }, testOps);
    expect(codeOf(() => core.call("test_bad_int"))).toBe("core_response_invalid");
    expect(core.state()).toBe("failed");
    const after = imperiumCalls;
    expect(codeOf(() => core.call("echo", {}))).toBe("core_unavailable");
    expect(imperiumCalls).toBe(after); // модуль не используется
  });

  it("§5: после start() новый экземпляр отвечает, счётчик экземпляров +1; прежний не оживает", async () => {
    const core = await started({}, testOps);
    expect(core.diagnostics().instances).toBe(1);
    expect(codeOf(() => core.call("test_panic"))).toBe("core_unavailable");
    expect(core.state()).toBe("failed");
    await core.start();
    expect(core.state()).toBe("ready");
    expect(core.diagnostics().instances).toBe(2);
    expect(core.call("echo", { again: 1 })).toEqual({ again: 1 });
  });

  it("limit_exceeded на ВХОДЕ ядро не ломает (вызов не выполнялся)", async () => {
    const core = await started({ limit: 1024 });
    expect(codeOf(() => core.call("echo", { s: "x".repeat(2000) }))).toBe("limit_exceeded");
    expect(core.state()).toBe("ready");
  });
});

function exactEchoInput(): number[] {
  // D131: 986 892 длинных целых и одно семизначное дают ровно 16 МиБ вместе с конвертом.
  const input = new Array<number>(986_892).fill(9_007_199_254_740_991);
  input.push(1_234_567);
  return input;
}

describe("S-03 (1): пересоздание экземпляра после раздувания памяти (карточка PR-01, ADR-0013 §3)", () => {
  const MIB = 1024 * 1024;

  it.each([
    [1023, 0],
    [1024, 0],
    [1025, 1],
  ] as const)("%i страниц wasm: пересозданий %i", async (pages, recycles) => {
    let memory!: RustCoreExports["memory"];
    const core = await started({ wrapExports: (e) => ((memory = e.memory), e) });
    memory.grow(pages - memory.buffer.byteLength / 65_536);
    expect(core.call("echo", 42)).toBe(42);
    expect(core.diagnostics().instanceRecycles).toBe(recycles);
  });

  it("малые вызовы: пересозданий нет, экземпляр один", async () => {
    const core = await started();
    for (let i = 0; i < 20; i += 1) core.call("echo", { i });
    expect(core.diagnostics()).toMatchObject({ instanceRecycles: 0, instances: 1 });
    expect(core.diagnostics().memoryBytes).toBeLessThanOrEqual(64 * MIB);
  });

  it("echo с 16 МиБ целых: память после вызова ≤ 64 МиБ и instance_recycles = 1; ядро ready и отвечает", async () => {
    const core = await started();
    const out = core.call("echo", exactEchoInput()) as number[];
    expect(out.length).toBe(986_893);
    expect(core.state()).toBe("ready");
    const d = core.diagnostics();
    expect(d.instanceRecycles).toBe(1);
    expect(d.instances).toBe(2);
    expect(d.memoryBytes).toBeLessThanOrEqual(64 * MIB);
    expect(core.call("echo", { after: "recycle" })).toEqual({ after: "recycle" });
    expect(core.diagnostics().instanceRecycles).toBe(1);
  }, 120_000);
});

describe("D114: отказ операции и сбой транспорта", () => {
  it("служебный лимит оставляет тот же экземпляр, echo принимает 1 048 577 байт", async () => {
    const core = await started();
    const text = "x".repeat(1_048_577);
    expect(() => core.call("core_info", text)).toThrowError(expect.objectContaining({
      code: "limit_exceeded", params: { direction: "input", what: "service_input" },
    }));
    expect(core.diagnostics()).toMatchObject({ state: "ready", instances: 1, instanceRecycles: 0 });
    expect(core.call("echo", text)).toBe(text);
  });

  it.each([
    [2, "core_call_failed"],
    [3, "core_unavailable"],
    [4, "core_call_failed"],
    [99, "core_call_failed"],
  ] as const)("нештатный статус %i исключает повторный вход", async (status, code) => {
    let calls = 0;
    const core = await started({ wrapExports: (e) => ({
      ...e, imperium_call: (...args) => ++calls === 1 ? e.imperium_call(...args) : status,
    }) });
    expect(codeOf(() => core.call("echo", 42))).toBe(code);
    expect(core.diagnostics()).toMatchObject({ state: "failed", memoryBytes: 0 });
    expect(codeOf(() => core.call("core_info", {}))).toBe("core_unavailable");
    expect(calls).toBe(2);
  });
});

describe("D114: литералы QA T610", () => {
  it("139 байт отказа при ABI 0, после замены echo входит в новый экземпляр", async () => {
    const memories: RustCoreExports["memory"][] = [];
    const calls: number[][] = [];
    const core = await started({ wrapExports(e) {
      const instance = memories.push(e.memory);
      return { ...e, imperium_call(...args) {
        const status = e.imperium_call(...args);
        calls.push([instance, status, new DataView(e.memory.buffer).getUint32(args[3], true)]);
        return status;
      } };
    } }, testOps);
    expect(() => core.call("test_big", { bytes: 16_777_216 })).toThrowError(expect.objectContaining({
      name: "RustCoreError", code: "limit_exceeded", params: { direction: "output" },
    }));
    expect(calls[1]).toEqual([1, 0, 139]);
    expect(memories[0]!.buffer.byteLength).toBe(85_655_552);
    expect(core.diagnostics()).toMatchObject({ state: "ready", instances: 2, instanceRecycles: 1, memoryBytes: 1_179_648 });
    expect(core.call("echo", 42)).toBe(42);
    expect(calls.map(([instance]) => instance)).toEqual([1, 1, 2]);
  }, 60_000);

  it("ровно 16 МиБ целых проходят, лишний байт отвергается до wasm", async () => {
    const lengths: number[] = [];
    const core = await started({ wrapExports: (e) => ({
      ...e, imperium_call: (...args) => (lengths.push(args[1]), e.imperium_call(...args)),
    }) });
    lengths.length = 0;
    const out = core.call("echo", exactEchoInput()) as number[];
    expect(lengths).toEqual([16_777_216]);
    expect(out.length).toBe(986_893);
    expect(out.every((value, i) => value === (i === 986_892 ? 1_234_567 : 9_007_199_254_740_991))).toBe(true);
    expect(core.diagnostics()).toMatchObject({ state: "ready", instanceRecycles: 1, memoryBytes: 1_179_648 });
    expect(() => core.call("echo", "x".repeat(16_777_172))).toThrowError(expect.objectContaining({
      code: "limit_exceeded", params: { direction: "input" },
    }));
    expect(lengths).toEqual([16_777_216]);
    expect(core.call("echo", 42)).toBe(42);
  }, 240_000);

  it.each([
    ["test_bad_int", "core_response_invalid"],
    ["test_panic", "core_unavailable"],
    ["test_big", "limit_exceeded"],
    ["echo", "core_response_invalid"],
  ] as const)("%s: сбой исключает повторный вход в wasm", async (op, code) => {
    let calls = 0;
    let reply: number[] = [];
    const core = await started({ limit: 2048, wrapExports: (e) => ({
      ...e, imperium_call(...args) {
        calls++;
        const status = e.imperium_call(...args);
        const view = new DataView(e.memory.buffer);
        reply = [status, view.getUint32(args[3], true)];
        if (calls === 2 && op === "echo") view.setUint8(view.getUint32(args[2], true), 0xff);
        return status;
      },
    }) }, testOps);
    expect(codeOf(() => core.call(op, { bytes: 4000 }))).toBe(code);
    if (op === "test_big") expect(reply).toEqual([0, 4042]);
    if (op === "test_bad_int") expect(reply[0]).toBe(5);
    expect(core.diagnostics()).toMatchObject({ state: "failed", memoryBytes: 0 });
    expect(codeOf(() => core.call("core_info", {}))).toBe("core_unavailable");
    expect(calls).toBe(2);
  });
});

// PR-01e: изоляция сбоя на операциях разбора исходников (ADR-0013 §5, D314; контракт измерения §6.1).
// Трап подставляет обёртка экспортов до входа в модуль; настоящий артефакт работает без подмены.
describe("PR-01e: изоляция сбоя на операциях разбора исходников (ADR-0013 §5, D314)", () => {
  /** Счётчики обращений по экземплярам; на вызов операции из `ops` бросает `error()` до входа в модуль, `times` раз. */
  function harness(plan: { ops: readonly string[]; times?: number; error?: () => Error; refuseNew?: boolean }) {
    const instances: { calls: number; trappedAt: number }[] = [];
    let injected = 0;
    // Запрос канонический: значение поля op — строка без пробелов. Тесты не разбирают JSON (граница загрузчика, architecture.test.ts).
    const carries = (raw: RustCoreExports, ptr: number, len: number, op: string): boolean =>
      new TextDecoder().decode(new Uint8Array(raw.memory.buffer, ptr, len)).includes(`:"${op}"`);
    const wrapExports = (raw: RustCoreExports): RustCoreExports => {
      if (plan.refuseNew && instances.length >= 1) throw new Error("создание экземпляра отказало");
      const record = { calls: 0, trappedAt: -1 };
      instances.push(record);
      const counted = <F extends (...args: never[]) => unknown>(fn: F): F =>
        ((...args: never[]) => {
          record.calls += 1;
          return fn(...args);
        }) as F;
      return {
        memory: raw.memory,
        imperium_abi_version: counted(raw.imperium_abi_version),
        imperium_alloc: counted(raw.imperium_alloc),
        imperium_free: counted(raw.imperium_free),
        imperium_call(inPtr, inLen, outPtrPtr, outLenPtr) {
          record.calls += 1;
          if (injected < (plan.times ?? Infinity) && plan.ops.some(op => carries(raw, inPtr, inLen, op))) {
            injected += 1;
            record.trappedAt = record.calls; // число обращений к этому экземпляру в момент трапа
            throw (plan.error ?? runtimeTrap)();
          }
          return raw.imperium_call(inPtr, inLen, outPtrPtr, outLenPtr);
        },
      };
    };
    return { wrapExports, instances };
  }

  // Трап модуля: адаптер различает его по имени (`error.name`), а не по классу; класс WebAssembly здесь не назван,
  // потому что обращение к WebAssembly вне загрузчика запрещает tests/architecture.test.ts.
  const runtimeTrap = (): Error => Object.assign(new Error("memory access out of bounds"), { name: "RuntimeError" });
  const traps: { kind: string; error: () => Error }[] = [
    { kind: "RuntimeError", error: runtimeTrap },
    { kind: "RangeError", error: () => new RangeError("Maximum call stack size exceeded") },
  ];
  const sourceCases = ["quality_measure_file", "quality_diff_file", "quality_imports_file"].flatMap(op =>
    traps.map(trap => ({ op, kind: trap.kind, error: trap.error })));

  // Список проверяется поведением, а не импортом константы: граница загрузчика (tests/support/arch-fixtures.ts)
  // разрешает тестам импортировать из rust-core.ts только фиксированный набор имён. Точное равенство списка
  // из трёх имён — открытый вопрос (см. отчёт): нужен доступ к тому файлу. Здесь: операции вне списка — failed.
  it("литерал: вычисления, включая замер производительности, при трапе дают failed", async () => {
    for (const op of ["echo", "sha256", "quality_decide", "quality_performance"]) {
      const h = harness({ ops: [op] });
      const core = await started({ wrapExports: h.wrapExports });
      expect(codeOf(() => core.call(op, {}))).toBe("core_unavailable");
      expect(core.diagnostics()).toMatchObject({ state: "failed", sourceTraps: 0 });
    }
  });

  // Перечень операций берётся из исходников, а не из ручного списка: операции ядра — из match в dispatch.rs,
  // список адаптера — из массива RUST_CORE_SOURCE_OPS в rust-core.ts. Три литерала ниже — спецификация из карточки.
  const SOURCE_OPS_SPEC = ["quality_measure_file", "quality_diff_file", "quality_imports_file"];
  /** Проба с суффиксом _file вне списка: правило «по суффиксу _file» изолировало бы её, список — нет. */
  const SUFFIX_PROBE = "quality_probe_file";
  const sourceText = (relative: string): string => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
  const quotedNames = (text: string): string[] => [...text.matchAll(/"([a-z][a-z0-9_]*)"/g)].map(m => m[1]!);
  /** Ветвь match: одно имя или несколько через `|` (возможно с переносами строк), затем `=>`. Ищется по всему файлу. */
  const ARM = /((?:"[a-z][a-z0-9_]*"\s*\|\s*)*"[a-z][a-z0-9_]*")\s*=>/g;
  /** Имена операций, по одному на вхождение, из всего dispatch.rs. */
  function coreOps(): string[] {
    const arms = [...sourceText("../../../rust/crates/imperium-bridge/src/dispatch.rs").matchAll(ARM)].map(m => m[1]!);
    return arms.flatMap(quotedNames);
  }
  /** Имена из массива RUST_CORE_SOURCE_OPS: только форма `Object.freeze([...]);` — расширение вызовом (`.concat`) не читается. */
  function adapterSourceOps(): string[] {
    const match = /const RUST_CORE_SOURCE_OPS:[^=]*=\s*Object\.freeze\((\[[^\]]*\])\);/.exec(sourceText("./rust-core.ts"));
    return quotedNames(match?.[1] ?? "");
  }

  it("исходник: в dispatch.rs ровно 21 ветвь-имя, включая forecast_pipeline, без повторов", () => {
    const names = coreOps();
    expect(names).toHaveLength(21);
    expect(new Set(names).size).toBe(21);
    expect(names).toContain("echo");
    expect(names).toContain("core_info");
    expect(names).toContain("forecast_pipeline");
    expect(names).toContain("quality_imports_file");
    expect(names).toContain("quality_performance");
  });

  it("исходник: список адаптера — ровно три спецификационных имени в форме Object.freeze([...]); расширение иначе не читается", () => {
    expect(adapterSourceOps()).toEqual(SOURCE_OPS_SPEC);
  });

  it("поведение: по всем операциям ядра, списка адаптера и пробе с суффиксом _file изолируются ровно три; прочие дают core_unavailable", async () => {
    const universe = [...new Set([...coreOps(), ...adapterSourceOps(), ...SOURCE_OPS_SPEC, SUFFIX_PROBE])];
    const isolated: string[] = [];
    for (const op of universe) {
      const armed: string[] = [];
      const h = harness({ ops: armed });
      const core = await started({ wrapExports: h.wrapExports }, testOps);
      armed.push(op); // трап подставляется только на вызов этой операции (после старта, где идёт core_info)
      const code = codeOf(() => core.call(op, {}));
      if (code === "core_source_trap") isolated.push(op);
      else expect(code, op).toBe("core_unavailable"); // иначе трап не был подставлен
    }
    expect(isolated.sort()).toEqual([...SOURCE_OPS_SPEC].sort());
  });

  it("исходник: список не экспортируется и заморожен (Object.freeze)", () => {
    const source = sourceText("./rust-core.ts");
    expect(source).not.toMatch(/export\s+const\s+RUST_CORE_SOURCE_OPS/);
    expect(source).toMatch(/const RUST_CORE_SOURCE_OPS[^;]*?= Object\.freeze\(\[/);
  });

  it("штатный отказ операции списка (статус ABI 5) освобождает каждый блок ровно один раз, включая блок ответа", async () => {
    const allocs: number[] = [];
    const replies: number[] = [];
    const frees: number[] = [];
    let armed = false;
    const core = await started({ wrapExports: (e) => ({
      memory: e.memory,
      imperium_abi_version: e.imperium_abi_version,
      imperium_alloc: (len) => {
        const ptr = e.imperium_alloc(len);
        if (armed) allocs.push(ptr);
        return ptr;
      },
      imperium_free: (ptr, len) => {
        if (armed) frees.push(ptr);
        return e.imperium_free(ptr, len);
      },
      imperium_call: (inPtr, inLen, outPtrPtr, outLenPtr) => {
        const status = e.imperium_call(inPtr, inLen, outPtrPtr, outLenPtr);
        if (armed) {
          const ptr = new DataView(e.memory.buffer).getUint32(outPtrPtr, true);
          if (ptr !== 0) replies.push(ptr); // блок ответа модуль выделил сам, хост обязан его освободить
          return 5;
        }
        return status;
      },
    }) });
    armed = true;
    expect(codeOf(() => core.call("quality_measure_file", {}))).toBe("core_response_invalid");
    const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
    expect(allocs.length).toBeGreaterThan(0);
    expect(replies).toHaveLength(1);
    expect(sorted(frees)).toEqual(sorted([...allocs, ...replies]));
  });

  it.each(sourceCases)("$op, $kind: core_source_trap, ядро ready, новый экземпляр, прежний не используется", async ({ op, error }) => {
    const h = harness({ ops: [op], times: 1, error });
    const core = await started({ wrapExports: h.wrapExports });
    expect(core.diagnostics()).toMatchObject({ state: "ready", instances: 1, sourceTraps: 0 });
    expect(codeOf(() => core.call(op, { path: "a.js" }))).toBe("core_source_trap");
    const old = h.instances[0]!;
    expect(old.trappedAt).toBeGreaterThan(0); // трап действительно подставлен на прежнем экземпляре
    expect(core.diagnostics()).toMatchObject({ state: "ready", failure: null, instances: 2, sourceTraps: 1, instanceRecycles: 0, memoryBytes: 1_179_648 });
    expect(core.call("echo", 42)).toBe(42);
    expect(old.calls).toBe(old.trappedAt); // после исключения прежний экземпляр не получает ни одного обращения (в том числе освобождения блоков)
  });

  it("три трапа подряд на операции списка: ready, sourceTraps=3, instances=4", async () => {
    const h = harness({ ops: ["quality_measure_file"], times: 3 });
    const core = await started({ wrapExports: h.wrapExports });
    for (let i = 0; i < 3; i += 1) expect(codeOf(() => core.call("quality_measure_file", {}))).toBe("core_source_trap");
    expect(core.diagnostics()).toMatchObject({ state: "ready", sourceTraps: 3, instances: 4 });
  });

  it("трап на echo (вне списка) → failed; sourceTraps=0; следующий вызов в модуль не входит", async () => {
    const h = harness({ ops: ["echo"] });
    const core = await started({ wrapExports: h.wrapExports });
    expect(codeOf(() => core.call("echo", {}))).toBe("core_unavailable");
    expect(core.diagnostics()).toMatchObject({ state: "failed", sourceTraps: 0, instances: 1 });
    const entered = h.instances[0]!.calls;
    expect(codeOf(() => core.call("core_info", {}))).toBe("core_unavailable");
    expect(h.instances[0]!.calls).toBe(entered);
  });

  it("настоящая паника test_panic (вне списка) → failed; sourceTraps=0; core_info не входит в модуль", async () => {
    const h = harness({ ops: [] });
    const core = await started({ wrapExports: h.wrapExports }, testOps);
    expect(codeOf(() => core.call("test_panic"))).toBe("core_unavailable");
    expect(core.diagnostics()).toMatchObject({ state: "failed", sourceTraps: 0 });
    const entered = h.instances[0]!.calls;
    expect(codeOf(() => core.call("core_info", {}))).toBe("core_unavailable");
    expect(h.instances[0]!.calls).toBe(entered);
  });

  it("статус ABI 5 на операции списка → core_response_invalid и failed, не изоляция", async () => {
    let armed = false;
    const core = await started({ wrapExports: (e) => ({ ...e, imperium_call(inPtr, inLen, a, b) {
      return armed ? 5 : e.imperium_call(inPtr, inLen, a, b);
    } }) });
    armed = true;
    expect(codeOf(() => core.call("quality_measure_file", {}))).toBe("core_response_invalid");
    expect(core.diagnostics()).toMatchObject({ state: "failed", sourceTraps: 0, instances: 1 });
    expect(codeOf(() => core.call("core_info", {}))).toBe("core_unavailable");
  });

  it("ответ не разобран строгим читателем на операции списка → core_response_invalid и failed", async () => {
    let armed = false;
    const core = await started({ wrapExports: (e) => ({ ...e, imperium_call(inPtr, inLen, a, b) {
      const status = e.imperium_call(inPtr, inLen, a, b);
      if (armed) {
        const dv = new DataView(e.memory.buffer);
        new Uint8Array(e.memory.buffer, dv.getUint32(a, true), 2).set([0xff, 0xfe]);
      }
      return status;
    } }) });
    armed = true;
    expect(codeOf(() => core.call("quality_measure_file", {}))).toBe("core_response_invalid");
    expect(core.diagnostics()).toMatchObject({ state: "failed", sourceTraps: 0, instances: 1 });
    expect(codeOf(() => core.call("core_info", {}))).toBe("core_unavailable");
  });

  it("объявленная длина ответа выше лимита на операции списка → limit_exceeded (выход) и failed, не изоляция", async () => {
    let armed = false;
    const core = await started({ limit: 2048, wrapExports: (e) => ({ ...e, imperium_call(inPtr, inLen, a, b) {
      const status = e.imperium_call(inPtr, inLen, a, b);
      if (armed) new DataView(e.memory.buffer).setUint32(b, 4096, true);
      return status;
    } }) });
    armed = true;
    expect(codeOf(() => core.call("quality_measure_file", {}))).toBe("limit_exceeded");
    expect(core.diagnostics()).toMatchObject({ state: "failed", sourceTraps: 0, instances: 1 });
    expect(codeOf(() => core.call("core_info", {}))).toBe("core_unavailable");
  });

  it("новый экземпляр после трапа не создан → failed; следующий вызов core_unavailable", async () => {
    const h = harness({ ops: ["quality_measure_file"], refuseNew: true });
    const core = await started({ wrapExports: h.wrapExports });
    expect(codeOf(() => core.call("quality_measure_file", {}))).toBe("core_unavailable");
    expect(core.diagnostics()).toMatchObject({ state: "failed", sourceTraps: 0 });
    expect(codeOf(() => core.call("echo", {}))).toBe("core_unavailable");
  });

  it("операция списка без исключения отдаёт свой ответ как есть; счётчики изоляции не меняются", async () => {
    const core = await started();
    expect(codeOf(() => core.call("quality_measure_file", {}))).toBe("invalid_request");
    expect(core.diagnostics()).toMatchObject({ state: "ready", sourceTraps: 0, instances: 1 });
  });

  // Маркер уникален и заведомо отличим от текстов ядра: его присутствие в тексте отказа означало бы утечку данных запроса.
  const MARKER = "МАРКЕР-ЗАПРОСА-7731-x9";
  /** Все видимые тексты отказа: сообщение, строковое представление, стек, поля params и диагностика ядра. */
  function refusalTexts(error: unknown, core: RustCore): string[] {
    const e = error as RustCoreError;
    return [
      e.message,
      String(e),
      e.stack ?? "",
      Object.entries(e.params).map(([key, value]) => `${key}=${String(value)}`).join(" "),
      Object.values(core.diagnostics()).map(String).join(" "),
    ];
  }
  const refusalPaths: { name: string; code: string; op: string; payload: unknown; build: () => Promise<RustCore> }[] = [
    {
      name: "трап на операции списка (изоляция)", code: "core_source_trap", op: "quality_measure_file", payload: { path: `${MARKER}.js` },
      build: async () => started({ wrapExports: harness({ ops: ["quality_measure_file"], times: 1 }).wrapExports }),
    },
    {
      name: "статус ABI 5 на операции списка", code: "core_response_invalid", op: "quality_measure_file", payload: { path: MARKER },
      build: async () => {
        let armed = false;
        const core = await started({ wrapExports: (e) => ({ ...e, imperium_call(inPtr, inLen, a, b) {
          const status = e.imperium_call(inPtr, inLen, a, b);
          return armed ? 5 : status;
        } }) });
        armed = true;
        return core;
      },
    },
    { name: "неверный запрос (не JSON-грамматика)", code: "invalid_request", op: "echo", payload: { path: MARKER, n: Number.NaN }, build: async () => started() },
    { name: "запрещённый ключ", code: "forbidden_key", op: "echo", payload: { token: MARKER }, build: async () => started() },
    { name: "отказ модуля (неизвестная операция)", code: "unsupported_op", op: "no_such_op", payload: { path: MARKER }, build: async () => started() },
  ];
  it.each(refusalPaths)("$name: маркер запроса не попадает ни в один текст отказа ($code)", async ({ code, op, payload, build }) => {
    const core = await build();
    let caught: unknown;
    try {
      core.call(op, payload as Parameters<RustCore["call"]>[1]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RustCoreError);
    expect((caught as RustCoreError).code).toBe(code);
    for (const text of refusalTexts(caught, core)) expect(text).not.toContain(MARKER);
  });
});

describe("ADR-0013 §5.1 (PR-04): завершение владения экземпляром", () => {
  const released = { state: "not_started", memoryBytes: 0 };

  it("dispose: not_started, память 0, call и start → core_unavailable, накопленные счётчики не растут; повторный dispose то же", async () => {
    const core = await started();
    core.call("echo", 1);
    const before = core.diagnostics();
    core.dispose();
    core.dispose();
    expect(core.state()).toBe("not_started");
    expect(core.diagnostics()).toMatchObject(released);
    expect(codeOf(() => core.call("echo", 1))).toBe("core_unavailable");
    expect(await startCode(core)).toBe("core_unavailable");
    expect(core.diagnostics()).toMatchObject({ ...released, calls: before.calls, instances: before.instances, instanceRecycles: before.instanceRecycles });
  });

  it("dispose до первого start и из failed: дальше только core_unavailable", async () => {
    const idle = own(createRustCore({ artifactPath: release.path }));
    idle.dispose();
    expect(await startCode(idle)).toBe("core_unavailable");
    const failed = own(createRustCore({ exists: () => false }));
    expect(await startCode(failed)).toBe("core_artifact_missing");
    failed.dispose();
    expect(failed.diagnostics()).toMatchObject({ ...released, failure: null });
    expect(await startCode(failed)).toBe("core_unavailable");
  });

  it("dispose при задержанном start: обещание отклоняется core_unavailable, поздняя загрузка не оживляет экземпляр", async () => {
    let instantiated = 0;
    const core = own(createRustCore({ artifactPath: release.path, wrapExports: (e) => ((instantiated += 1), e) }));
    const pending = startCode(core);
    core.dispose();
    expect(await pending).toBe("core_unavailable");
    expect(instantiated).toBe(0);
    expect(core.diagnostics()).toMatchObject({ ...released, instances: 0, coreVersion: null });
    expect(codeOf(() => core.call("echo", 1))).toBe("core_unavailable");
  });

  it("dispose при задержанном сбое start: core_unavailable, а не причина сбоя, состояние не failed", async () => {
    const core = own(createRustCore({ artifactPath: nativeDir({ wasm: new TextEncoder().encode("не модуль") }) }));
    const pending = startCode(core);
    core.dispose();
    expect(await pending).toBe("core_unavailable");
    expect(core.diagnostics()).toMatchObject({ ...released, failure: null });
  });

  it("новая обёртка после освобождения старой → ready; позднее освобождение старой новую не трогает", async () => {
    const old = await started();
    old.dispose();
    const next = await started();
    old.dispose();
    expect(next.state()).toBe("ready");
    expect(next.call("echo", 7)).toBe(7);
  });

  it("после пересоздания вызов идёт в новые экспорты; ошибка пересоздания → failed, старые экспорты не вызываются", async () => {
    const calls: number[] = [];
    let instance = 0;
    let memory!: RustCoreExports["memory"];
    const core = await started({ wrapExports: (e) => {
      const own = (instance += 1);
      if (own === 3) throw new Error("подставной сбой создания");
      memory = e.memory;
      return { ...e, imperium_call: (...a) => (calls.push(own), e.imperium_call(...a)) };
    } });
    const grow = (): number => memory.grow(1025 - memory.buffer.byteLength / 65_536);
    grow();
    core.call("echo", 1);
    core.call("echo", 2);
    expect(calls).toEqual([1, 1, 2]);
    grow();
    expect(codeOf(() => core.call("echo", 3))).toBe("core_unavailable");
    expect(core.diagnostics()).toMatchObject({ state: "failed", memoryBytes: 0 });
    expect(codeOf(() => core.call("echo", 4))).toBe("core_unavailable");
    expect(calls).toEqual([1, 1, 2, 2]);
  });
});
