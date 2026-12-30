// P7-08b: снимок известных значений — имена, гонки `onChange` с чтением, прежнее значение, отказ источника. Значения выдуманы.
import { describe, expect, it } from "vitest";
import type { AdapterResult, SecretsPort } from "../../core/ports/index.ts";
import { adapterError } from "../../core/ports/index.ts";
import { SECRET_LABELS } from "./orchestration-start.ts";
import { createSensitiveSnapshot, NODE_KEY_REF } from "./sensitive-snapshot.ts";

type Values = Record<string, string | undefined>;

function setup(initial: Values = {}, key: AdapterResult<string | null> = { ok: true, value: null }) {
  const state = { values: { ...initial } as Values, key, keyState: "ok" as "ok" | "key_missing", keyReads: 0, failGet: false, gate: undefined as Promise<void> | undefined };
  let listener: ((next: Values, prev: Values) => void) | undefined;
  const settings = {
    get: async () => {
      if (state.failGet) throw new Error("host");
      const seen = { ...state.values };
      await state.gate;
      return seen;
    },
    experimental_set: async (next: Record<string, unknown>) => void Object.assign(state.values, next),
    onChange: (fn: (next: Values, prev: Values) => void) => void (listener = fn),
  };
  const port: SecretsPort = {
    readSecret: async () => ({ ok: true, value: null }),
    writeSecret: async () => ({ ok: true, value: undefined }),
    readNodeKey: async () => (state.keyReads++, state.key),
    writeNodeKey: async () => ({ ok: true, value: undefined }),
  };
  const snapshot = createSensitiveSnapshot();
  snapshot.attach({ names: Object.keys(SECRET_LABELS), settings, secrets: port, keyState: () => state.keyState });
  const change = (values: Values) => {
    const prev = state.values;
    state.values = values;
    listener!(values, prev);
  };
  return { snapshot, state, change, port };
}

const list = (snapshot: ReturnType<typeof createSensitiveSnapshot>) => snapshot.known().map((e) => `${e.ref}=${e.value}`);

describe("имена и загрузка", () => {
  it("имена — секретные настройки и ключ узла; пустое значение не входит", async () => {
    const { snapshot } = setup({ mcp_token: "SECRET-CANARY-1", node_transport_token: "", owner_confirm: "не секрет" }, { ok: true, value: "SECRET-CANARY-3" });
    expect(Object.keys(SECRET_LABELS).concat(NODE_KEY_REF)).toEqual(["mcp_token", "node_transport_token", "node_key"]);
    expect([snapshot.loaded(), await snapshot.refresh(), snapshot.loaded()]).toEqual([false, true, true]);
    expect(list(snapshot)).toEqual(["mcp_token=SECRET-CANARY-1", "node_key=SECRET-CANARY-3"]);
  });

  it("до загрузки список пуст: текст не проверить, запись очищается по форме и именам", () => {
    const { snapshot } = setup();
    expect(snapshot.sanitizer.text("обычный текст")).toBeNull();
    expect(snapshot.sanitizer.dirty("обычный текст")).toBe(true);
    expect(snapshot.sanitizer.record({ password: "x9", note: "ok" })).toEqual({ password: "[redacted]", note: "ok" });
  });

  it("ключ при key_missing не читается, загрузка состоялась", async () => {
    const h = setup();
    h.state.keyState = "key_missing";
    expect(await h.snapshot.refresh()).toBe(true);
    expect(h.state.keyReads).toBe(0);
  });

  it.each([
    ["настройки", (h: ReturnType<typeof setup>) => void (h.state.failGet = true)],
    ["ключ узла", (h: ReturnType<typeof setup>) => void (h.state.key = { ok: false, error: adapterError("AdapterUnavailable", "нет") })],
  ])("отказ источника (%s): не загружен, следующее чтение загружает", async (_, spoil) => {
    const h = setup({ mcp_token: "SECRET-CANARY-1" });
    spoil(h);
    expect([await h.snapshot.refresh(), h.snapshot.loaded()]).toEqual([false, false]);
    h.state.failGet = false;
    h.state.key = { ok: true, value: null };
    expect([await h.snapshot.refresh(), h.snapshot.loaded()]).toEqual([true, true]);
  });

  it("без подключённых источников не загружен", async () => {
    const snapshot = createSensitiveSnapshot();
    expect([await snapshot.refresh(), snapshot.loaded()]).toEqual([false, false]);
  });
});

describe("смена значения", () => {
  it("onChange действует без перечитывания; прежнее только маскируется, хранится одно", async () => {
    const h = setup({ mcp_token: "SECRET-CANARY-1" });
    await h.snapshot.refresh();
    h.change({ mcp_token: "SECRET-CANARY-2" });
    expect(h.snapshot.sanitizer.text("SECRET-CANARY-2 SECRET-CANARY-1")).toBe("credential_ref:mcp_token [redacted]");
    h.change({ mcp_token: "SECRET-CANARY-3" });
    expect(list(h.snapshot)).toEqual(["mcp_token=SECRET-CANARY-3", "=SECRET-CANARY-2"]);
    h.change({ mcp_token: "SECRET-CANARY-3" });
    expect(list(h.snapshot)).toEqual(["mcp_token=SECRET-CANARY-3", "=SECRET-CANARY-2"]);
    h.change({});
    expect(list(h.snapshot)).toEqual(["=SECRET-CANARY-3"]);
  });

  it("ответ раннего чтения не затирает значение из onChange", async () => {
    const h = setup({ mcp_token: "SECRET-CANARY-1" });
    let release!: () => void;
    h.state.gate = new Promise<void>((done) => (release = done));
    const early = h.snapshot.refresh();
    h.change({ mcp_token: "SECRET-CANARY-2" });
    release();
    await early;
    expect(list(h.snapshot)).toEqual(["mcp_token=SECRET-CANARY-2"]);
  });

  it("запись через порт: значение в снимке до возврата успеха", async () => {
    const h = setup();
    await h.snapshot.refresh();
    const port = h.snapshot.tracked(h.port);
    expect((await port.writeSecret("node_transport_token", "SECRET-CANARY-2")).ok).toBe(true);
    expect((await port.writeNodeKey("SECRET-CANARY-3")).ok).toBe(true);
    expect(list(h.snapshot)).toEqual(["node_transport_token=SECRET-CANARY-2", "node_key=SECRET-CANARY-3"]);
  });

  it("неудачная запись снимок не меняет", async () => {
    const h = setup();
    const failing = { ok: false as const, error: adapterError("AdapterUnavailable", "нет") };
    const port = h.snapshot.tracked({ ...h.port, writeSecret: async () => failing, writeNodeKey: async () => failing });
    await port.writeSecret("mcp_token", "SECRET-CANARY-1");
    await port.writeNodeKey("SECRET-CANARY-3");
    expect(list(h.snapshot)).toEqual([]);
  });
});

describe("раздельное чтение при старте", () => {
  it("настройки отдаются тому же чтению; загружен только после обоих источников", async () => {
    const h = setup({ mcp_token: "SECRET-CANARY-1" });
    expect(await h.snapshot.refreshSettings()).toEqual({ mcp_token: "SECRET-CANARY-1" });
    expect(h.snapshot.loaded()).toBe(false);
    expect([await h.snapshot.refreshKey(), h.snapshot.loaded(), h.state.keyReads]).toEqual([true, true, 1]);
  });

  it("ответ раннего чтения ключа не затирает записанный через порт", async () => {
    const h = setup();
    let release!: (value: AdapterResult<string | null>) => void;
    const slow: SecretsPort = { ...h.port, readNodeKey: () => new Promise((done) => (release = done)) };
    const snapshot = createSensitiveSnapshot();
    snapshot.attach({ names: [], settings: { get: async () => ({}), experimental_set: async () => undefined }, secrets: slow, keyState: () => "ok" });
    const early = snapshot.refreshKey();
    await snapshot.tracked(slow).writeNodeKey("SECRET-CANARY-3");
    release({ ok: true, value: "SECRET-CANARY-1" });
    await early;
    expect(list(snapshot)).toEqual(["node_key=SECRET-CANARY-3"]);
  });
});
