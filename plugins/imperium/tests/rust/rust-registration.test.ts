// PR-04 (D477, ADR-0013 §5.1): кто владеет экземпляром ядра при загрузке плагина и когда он освобождается.
// Живой BB не проверяется. Загрузка плагина смоделирована по тестовому хосту SDK 0.6.255 (`dist/testing/index.js`, reload и
// dispose): хуки выполняются LIFO, при сбое фабрики — тоже, прежняя копия при этом остаётся. Сам тестовый хост здесь не
// берётся: ему нужен `cron-parser`, которого нет в зависимостях плагина.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { createRustCore, type RustCore } from "../../src/adapters/bb/rust-core.ts";
import { registerRustCore } from "../../src/adapters/bb/rust-registration.ts";
import { composeRustCore } from "../../src/composition/rust-core.ts";
import { buildCoreWasm } from "../support/rust-artifact.ts";
import { RUST_CORE_ARTIFACT, locateRustCoreArtifact } from "../../src/adapters/bb/rust-core.ts";

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

let artifactPath: string;
beforeAll(() => {
  artifactPath = buildCoreWasm().path;
}, 120_000);

/** Поддельное ядро: только то, чем владеет регистрация, с записью порядка. */
function fakeCore(log: string[], start: () => Promise<void> = async () => {}) {
  return {
    start: async () => {
      log.push("start");
      await start();
    },
    dispose: () => void log.push("dispose"),
    call: (op: string) => `ответ ${op}`,
  };
}

function hooks(log: string[], failWith?: Error) {
  const registered: (() => void | Promise<void>)[] = [];
  return {
    registered,
    bb: {
      onDispose: (hook: () => void | Promise<void>) => {
        log.push("onDispose");
        if (failWith) throw failWith;
        registered.push(hook);
      },
    },
  };
}

type Bb = Parameters<typeof composeRustCore>[0];
interface Loaded {
  unload(): Promise<void>;
}

async function load(factory: (bb: Bb) => Promise<void>): Promise<Loaded> {
  const registered: (() => void | Promise<void>)[] = [];
  const unload = async (): Promise<void> => {
    for (const hook of registered.splice(0).reverse()) await hook();
  };
  try {
    await factory({ onDispose: (hook: () => void | Promise<void>) => void registered.push(hook) } as Bb);
  } catch (error) {
    await unload();
    throw error;
  }
  return { unload };
}

const failureOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("ожидался отказ");
};

it("поставляемый артефакт ищется в native/ корня плагина", () => {
  expect(locateRustCoreArtifact(new URL("../../dist/server.js", import.meta.url).href)).toBe(join(pluginRoot, "native", RUST_CORE_ARTIFACT));
});

describe("registerRustCore: владение", () => {
  it("успех: хук освобождения — до первого await, регистрации получают вызов ядра по порядку, освобождает только хук", async () => {
    const log: string[] = [];
    const core = fakeCore(log);
    const { bb, registered } = hooks(log);
    const seen: { call(op: string): string }[] = [];
    let created = 0;
    const done = registerRustCore(bb, () => (created += 1, log.push("create"), core), [
      (_bb, given) => void (log.push("first"), seen.push(given)),
      async (_bb, given) => void (log.push("second"), seen.push(given)),
    ]);
    expect(log).toEqual(["create", "onDispose", "start"]);
    await done;
    expect(log).toEqual(["create", "onDispose", "start", "first", "second"]);
    expect(created).toBe(1);
    expect(seen.map((given) => Object.keys(given))).toEqual([["call"], ["call"]]);
    expect(seen[0]!.call("core_info")).toBe("ответ core_info");
    await registered[0]!();
    expect(log.at(-1)).toBe("dispose");
  });

  it.each([
    ["регистрации хука", "hook", ["onDispose", "dispose"]],
    ["запуска", "start", ["onDispose", "start", "dispose"]],
    ["следующего пакета", "next", ["onDispose", "start", "next", "dispose"]],
  ])("сбой %s: экземпляр освобождён, наружу идёт исходная ошибка, дальше ничего не регистрируется", async (_name, where, expected) => {
    const log: string[] = [];
    const original = new Error(where);
    const core = fakeCore(log, async () => {
      if (where === "start") throw original;
    });
    const { bb } = hooks(log, where === "hook" ? original : undefined);
    const error = await failureOf(registerRustCore(bb, () => core, [
      () => {
        log.push("next");
        throw original;
      },
      () => void log.push("после сбоя"),
    ]));
    expect(error).toBe(original);
    expect(log).toEqual(expected);
  });
});

describe("загрузка и выгрузка плагина с настоящим ядром", () => {
  const create = (): RustCore => createRustCore({ artifactPath });
  /** Фабрика, за экземплярами которой следит тест: регистрации их не получают. */
  const tracked = (cores: RustCore[]) => (): RustCore => {
    const core = create();
    cores.push(core);
    return core;
  };

  it("успех: ядро ready до выгрузки, после выгрузки — not_started; перезагрузка создаёт независимую пару", async () => {
    const cores: RustCore[] = [];
    const factory = (bb: Bb) => registerRustCore(bb, tracked(cores), []);
    const first = await load(factory);
    expect(cores[0]!.state()).toBe("ready");
    const second = await load(factory); // как при перезагрузке: новая копия до выгрузки прежней
    await first.unload();
    expect([cores[0]!.state(), cores[1]!.state()]).toEqual(["not_started", "ready"]);
    await second.unload();
    expect(cores[1]!.diagnostics()).toMatchObject({ state: "not_started", memoryBytes: 0 });
  });

  it("регистрация получает запущенное ядро объектом с одним call: core_info отвечает, освободить и перезапустить нечем", async () => {
    const seen: { keys: string[]; info: unknown; state: string }[] = [];
    const cores: RustCore[] = [];
    const host = await load((bb) => registerRustCore(bb, tracked(cores), [
      (_bb, given) => void seen.push({ keys: Object.keys(given), info: given.call("core_info", {}), state: cores[0]!.state() }),
    ]));
    expect(cores).toHaveLength(1);
    expect(seen[0]!.keys).toEqual(["call"]);
    expect(seen[0]!.state).toBe("ready");
    expect(seen[0]!.info).toMatchObject({ schema_version: 1 });
    await host.unload();
  });

  it("сбой третьей регистрации: уже зарегистрированное освобождается в обратном порядке, ядро не остаётся жить", async () => {
    const log: string[] = [];
    const cores: RustCore[] = [];
    const resource = (name: string) => (bb: Bb) => bb.onDispose(() => void log.push(`освобождён ${name}`));
    const error = await failureOf(load((bb) => registerRustCore(bb, tracked(cores), [
      resource("первый"),
      resource("второй"),
      () => {
        throw new Error("третья регистрация");
      },
    ])));
    expect((error as Error).message).toBe("третья регистрация");
    expect(log).toEqual(["освобождён второй", "освобождён первый"]);
    expect(cores[0]!.diagnostics()).toMatchObject({ state: "not_started", memoryBytes: 0 });
  });

  it("composeRustCore: поставляемый артефакт из native/ загружается, следующая регистрация выполняется", async () => {
    let core!: Pick<RustCore, "call">;
    const host = await load((bb) => composeRustCore(bb, [(_bb, given) => void (core = given)]));
    expect(core.call("core_info", {})).toMatchObject({ schema_version: 1 });
    await host.unload();
    expect(() => core.call("core_info", {})).toThrowError(expect.objectContaining({ code: "core_unavailable" }));
  });
});
