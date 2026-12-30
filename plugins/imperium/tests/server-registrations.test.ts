// server.ts: две независимые регистрации — ядро Rust (PR-04) и корень Империума (P3D-01c). Порядок, число и то, что отказ
// одной не отменяет другую. Обе композиции подменены: проверяется только проводка server.ts.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../server.ts";

const seen = vi.hoisted(() => ({ calls: [] as string[], fail: null as "core" | "root" | null }));

vi.mock("../src/composition/rust-core.ts", () => ({
  composeRustCore: async (_bb: unknown, registrations: readonly unknown[]) => {
    seen.calls.push(`core:${registrations.length}`);
    if (seen.fail === "core") throw Object.assign(new Error("секрет"), { code: "core_load_failed" });
  },
}));
vi.mock("../src/composition/root.ts", () => ({
  registerImperium: async () => {
    seen.calls.push("root");
    if (seen.fail === "root") throw new TypeError("секрет");
  },
}));

const load = async (): Promise<string[]> => {
  const logs: string[] = [];
  await plugin({ log: { error: (message: string) => void logs.push(message) } } as unknown as BbPluginApi);
  return logs;
};

beforeEach(() => {
  seen.calls.length = 0;
  seen.fail = null;
});

describe("регистрации server.ts", () => {
  it("ровно две, по порядку: ядро Rust, затем корень; без отказов журнал пуст", async () => {
    expect(await load()).toEqual([]);
    expect(seen.calls).toEqual(["core:1", "root"]);
  });

  it("отказ ядра Rust не мешает корню; в журнале код без текста исключения", async () => {
    seen.fail = "core";
    expect(await load()).toEqual(["Регистрация «rust-core» не выполнена: core_load_failed"]);
    expect(seen.calls).toEqual(["core:1", "root"]);
  });

  it("отказ корня не отменяет ядро и не отклоняет загрузку плагина", async () => {
    seen.fail = "root";
    expect(await load()).toEqual(["Регистрация «imperium» не выполнена: unknown"]);
    expect(seen.calls).toEqual(["core:1", "root"]);
  });
});
