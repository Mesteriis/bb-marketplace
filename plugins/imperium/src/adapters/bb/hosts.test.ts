import { describe, expect, it } from "vitest";
import { createHostsAdapter, type HostsSdk } from "./hosts.ts";

function fakeSdk(list: () => unknown) {
  const calls: unknown[] = [];
  const touched: string[] = [];
  const target = {
    list: async (args?: unknown) => { calls.push(args); return list(); },
    delete: async () => { throw new Error("запись недопустима"); },
    update: async () => { throw new Error("запись недопустима"); },
    experimental_suspend: async () => { throw new Error("запись недопустима"); },
  };
  const hosts = new Proxy(target, { get: (t, k, r) => { touched.push(String(k)); return Reflect.get(t, k, r); } }) as unknown as HostsSdk["hosts"];
  return { sdk: { hosts } satisfies HostsSdk, calls, touched };
}

const host = (over: Record<string, unknown> = {}) => ({
  id: "host_1", name: "Сервер", status: "connected", os: { family: "linux", id: "debian", idLike: [], name: "Debian", version: "12" }, ...over,
});

describe("HostsPort.listHosts (P3C-05b)", () => {
  it("отображает id, name, семейство ОС и связь (connected только при status=connected)", async () => {
    const { sdk } = fakeSdk(() => [
      host(),
      host({ id: "host_2", name: "Мак", status: "disconnected", os: { family: "macos" } }),
      host({ id: "host_3", name: "Окна", os: { family: "windows" } }),
      host({ id: "host_4", name: "Прочее", os: { family: "other" } }),
    ]);
    expect(await createHostsAdapter(sdk).listHosts()).toEqual({
      ok: true,
      value: [
        { id: "host_1", name: "Сервер", osFamily: "linux", connected: true },
        { id: "host_2", name: "Мак", osFamily: "macos", connected: false },
        { id: "host_3", name: "Окна", osFamily: "windows", connected: true },
        { id: "host_4", name: "Прочее", osFamily: "other", connected: true },
      ],
    });
  });
  it("os: null (ОС не сообщена) → osFamily null; неизвестное семейство → other, а не отказ всего списка", async () => {
    const { sdk } = fakeSdk(() => [host({ os: null }), host({ id: "host_9", os: { family: "plan9" } })]);
    const result = await createHostsAdapter(sdk).listHosts();
    expect(result.ok && result.value.map((h) => h.osFamily)).toEqual([null, "other"]);
  });
  it("статус вне connected/disconnected не читается как «на связи»", async () => {
    const { sdk } = fakeSdk(() => [host({ status: "weird" }), host({ id: "h2", status: "CONNECTED" })]);
    const result = await createHostsAdapter(sdk).listHosts();
    expect(result.ok && result.value.map((h) => h.connected)).toEqual([false, false]);
  });
  it("пустой список — успех", async () => {
    expect(await createHostsAdapter(fakeSdk(() => []).sdk).listHosts()).toEqual({ ok: true, value: [] });
  });
  it("запись без id/name или не массив → AdapterUnavailable без текста хоста", async () => {
    for (const bad of [[{ name: "x", status: "connected", os: null }], [host({ id: "" })], [host({ name: 5 })], {}, null, "text"]) {
      const result = await createHostsAdapter(fakeSdk(() => bad).sdk).listHosts();
      expect(result, JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", message: "host response does not match the hosts list" } });
    }
  });
  it("только hosts.list: ни одного другого члена не тронуто, в вызов передан сигнал", async () => {
    const { sdk, touched, calls } = fakeSdk(() => [host()]);
    await createHostsAdapter(sdk).listHosts();
    expect([...new Set(touched)]).toEqual(["list"]);
    expect(Object.keys(calls[0] as object)).toEqual(["signal"]);
  });
  it("сбой хоста → AdapterUnavailable; таймаут → AdapterTimeout; отказ 403 → AdapterRejected", async () => {
    class Http extends Error { constructor(readonly status: number, readonly code: string) { super(`${status} ${code}`); } }
    expect(await createHostsAdapter(fakeSdk(() => { throw new Error("reset"); }).sdk).listHosts()).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    expect(await createHostsAdapter(fakeSdk(() => new Promise(() => undefined)).sdk).listHosts({ timeoutMs: 20 })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
    expect(await createHostsAdapter(fakeSdk(() => { throw new Http(403, "forbidden"); }).sdk).listHosts()).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
  });
});
