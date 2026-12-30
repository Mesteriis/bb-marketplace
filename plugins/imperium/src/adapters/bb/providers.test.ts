import { describe, expect, it } from "vitest";
import { createProvidersAdapter, type ProvidersSdk } from "./providers.ts";

interface Call {
  readonly name: string;
  readonly args: unknown;
}

/** Двойник `bb.sdk.providers` и `bb.sdk.hosts`: форма — минимум, нужный адаптеру (поля SDK 0.6.255); каждое обращение к члену и вызов записаны. */
function fakeSdk(opts: {
  list?: () => unknown;
  models?: (args: { providerId?: string }) => unknown;
  status?: (args: { hostId: string; refresh?: boolean }) => unknown;
} = {}) {
  const calls: Call[] = [];
  const touched: string[] = [];
  const providers = {
    list: async (args?: unknown) => {
      calls.push({ name: "providers.list", args });
      return opts.list ? opts.list() : [{ id: "claude-code", available: true }, { id: "codex", available: false }];
    },
    models: async (args: { providerId?: string }) => {
      calls.push({ name: "providers.models", args });
      return opts.models ? opts.models(args) : { modelLoadError: null, models: [{ id: "a", model: "claude-sonnet-5-5" }, { id: "b", model: "claude-opus-5-5" }] };
    },
    // Всё, что адаптеру не положено: счётчик обязан остаться 0.
    setEnabled: async (args: unknown) => void calls.push({ name: "providers.setEnabled", args }),
    catalog: async () => void calls.push({ name: "providers.catalog", args: undefined }),
  };
  const hostsTarget = {
    providerCliStatus: async (args: { hostId: string; refresh?: boolean }) => {
      calls.push({ name: "hosts.providerCliStatus", args });
      return opts.status ? opts.status(args) : { "claude-code": { installed: true }, codex: { installed: false } };
    },
    installProviderCli: async (args: unknown) => void calls.push({ name: "hosts.installProviderCli", args }),
    experimental_startProviderCliInstall: async (args: unknown) => void calls.push({ name: "hosts.experimental_startProviderCliInstall", args }),
    update: async (args: unknown) => void calls.push({ name: "hosts.update", args }),
  };
  const watch = <T extends object>(prefix: string, target: T): T =>
    new Proxy(target, { get: (t, key, r) => { touched.push(`${prefix}.${String(key)}`); return Reflect.get(t, key, r); } });
  const sdk = { providers: watch("providers", providers), hosts: watch("hosts", hostsTarget) } as unknown as ProvidersSdk;
  return { sdk, calls, touched };
}

const callsOf = (calls: readonly Call[], name: string) => calls.filter((c) => c.name === name);

describe("ProvidersPort: listProviders и listModels", () => {
  it("listProviders: отображает id и available хоста в reportedAvailable", async () => {
    const { sdk } = fakeSdk();
    const port = createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "host_srv" });
    expect(await port.listProviders()).toEqual({
      ok: true, value: [{ id: "claude-code", reportedAvailable: true }, { id: "codex", reportedAvailable: false }],
    });
  });
  it("listProviders: строка без id или с нелогическим available → весь ответ отвергнут как AdapterUnavailable, текст хоста не утекает в message", async () => {
    for (const bad of [[{ id: "", available: true }], [{ id: "x", available: "yes" }], [{ available: true }], { id: "x" }, null]) {
      const { sdk } = fakeSdk({ list: () => bad });
      const result = await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).listProviders();
      expect(result, JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", message: "host response does not match the providers list" } });
    }
  });
  it("listProviders: пустой список — успех с пустым массивом", async () => {
    const { sdk } = fakeSdk({ list: () => [] });
    expect(await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).listProviders()).toEqual({ ok: true, value: [] });
  });
  it("listProviders: сбой хоста → AdapterUnavailable с оригиналом в originalDetail", async () => {
    const { sdk } = fakeSdk({ list: () => { throw new Error("connection lost"); } });
    expect(await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).listProviders()).toMatchObject({
      ok: false, error: { code: "AdapterUnavailable", originalDetail: "connection lost" },
    });
  });
  it("listModels: имена моделей в порядке хоста; в хост уходит providerId", async () => {
    const { sdk, calls } = fakeSdk();
    const result = await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).listModels("claude-code");
    expect(result).toEqual({ ok: true, value: ["claude-sonnet-5-5", "claude-opus-5-5"] });
    expect(callsOf(calls, "providers.models").map((c) => (c.args as { providerId: string }).providerId)).toEqual(["claude-code"]);
  });
  it("listModels: хост не смог загрузить каталог (modelLoadError) → AdapterUnavailable с кодом; пустой список не выдаётся за «моделей нет»", async () => {
    const { sdk } = fakeSdk({ models: () => ({ models: [], modelLoadError: { code: "missing_executable", detail: "S3CR3T /home/x", providerId: "claude-code" } }) });
    const result = await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).listModels("claude-code");
    expect(result).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", message: "host could not load the model catalog: missing_executable" } });
    expect(JSON.stringify(result.ok ? null : result.error.message)).not.toContain("S3CR3T");
  });
  it("listModels: пустой providerId отвергается до обращения к хосту", async () => {
    const { sdk, calls } = fakeSdk();
    const result = await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).listModels("");
    expect(result).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request", beforeCreation: true } });
    expect(calls).toEqual([]);
  });
  it("listModels: запись модели без строки model → ответ отвергнут", async () => {
    const { sdk } = fakeSdk({ models: () => ({ models: [{ id: "a" }], modelLoadError: null }) });
    expect(await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).listModels("x")).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
  });
});

describe("ProvidersPort.checkExecutablePresent (P3C-05b проверка 1)", () => {
  it("читает installed из providerCliStatus({hostId, refresh:false})[providerId]", async () => {
    const { sdk, calls } = fakeSdk();
    const port = createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "host_srv" });
    expect(await port.checkExecutablePresent("claude-code", "host_a")).toEqual({ ok: true, value: true });
    expect(await port.checkExecutablePresent("codex", "host_a")).toEqual({ ok: true, value: false });
    expect(callsOf(calls, "hosts.providerCliStatus").map((c) => ({ hostId: (c.args as { hostId: string }).hostId, refresh: (c.args as { refresh?: boolean }).refresh }))).toEqual([
      { hostId: "host_a", refresh: false },
      { hostId: "host_a", refresh: false },
    ]);
  });
  it("hostId: null разрешается в идентификатор хоста сервера плагина (SDK требует строку)", async () => {
    const { sdk, calls } = fakeSdk();
    const port = createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "host_srv" });
    expect(await port.checkExecutablePresent("claude-code", null)).toEqual({ ok: true, value: true });
    expect((callsOf(calls, "hosts.providerCliStatus")[0]?.args as { hostId: string }).hostId).toBe("host_srv");
  });
  it("источник идентификатора сервера может быть асинхронным", async () => {
    const { sdk, calls } = fakeSdk();
    await createProvidersAdapter({ ...sdk2(sdk), serverHostId: async () => "host_async" }).checkExecutablePresent("codex", null);
    expect((callsOf(calls, "hosts.providerCliStatus")[0]?.args as { hostId: string }).hostId).toBe("host_async");
  });
  it("счётчик: refresh:true не выполнен ни разу, installProviderCli и прочие члены хоста не тронуты", async () => {
    const { sdk, calls, touched } = fakeSdk();
    const port = createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "host_srv" });
    await port.checkExecutablePresent("claude-code", "h1");
    await port.checkExecutablePresent("codex", null);
    await port.checkExecutablePresent("unknown", null);
    await port.listProviders();
    await port.listModels("claude-code");
    expect(calls.filter((c) => (c.args as { refresh?: boolean } | undefined)?.refresh === true)).toEqual([]);
    expect(callsOf(calls, "hosts.installProviderCli")).toHaveLength(0);
    expect(callsOf(calls, "hosts.experimental_startProviderCliInstall")).toHaveLength(0);
    expect([...new Set(touched)].sort()).toEqual(["hosts.providerCliStatus", "providers.list", "providers.models"]);
  });
  it("провайдера нет в ответе хоста → AdapterUnsupported (неизвестное не читается как «установлен» или «не установлен»)", async () => {
    const { sdk } = fakeSdk();
    const port = createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" });
    expect(await port.checkExecutablePresent("pi", "h")).toMatchObject({ ok: false, error: { code: "AdapterUnsupported" } });
  });
  it("имя провайдера из прототипа объекта (constructor, __proto__, toString) не находится как запись", async () => {
    const { sdk } = fakeSdk();
    const port = createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" });
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(await port.checkExecutablePresent(name, "h"), name).toMatchObject({ ok: false, error: { code: "AdapterUnsupported" } });
    }
  });
  it("installed не логическое или запись не объект → AdapterUnavailable (ответ хоста не по SDK)", async () => {
    for (const status of [{ x: { installed: "yes" } }, { x: null }, { x: {} }, null, []]) {
      const { sdk } = fakeSdk({ status: () => status });
      const result = await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).checkExecutablePresent("x", "h");
      expect(result, JSON.stringify(status)).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    }
  });
  it("хост сервера не определён (null, пустая строка, исключение) → AdapterUnavailable, вызова хоста нет", async () => {
    for (const serverHostId of [() => null, () => "", () => { throw new Error("S3CR3T"); }, async () => { throw new Error("S3CR3T"); }]) {
      const { sdk, calls } = fakeSdk();
      const result = await createProvidersAdapter({ ...sdk2(sdk), serverHostId }).checkExecutablePresent("claude-code", null);
      expect(result).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", message: "server host id is unknown" } });
      expect(JSON.stringify(result)).not.toContain("S3CR3T");
      expect(calls).toEqual([]);
    }
  });
  it("пустые providerId и hostId отвергаются до обращения к хосту", async () => {
    const { sdk, calls } = fakeSdk();
    const port = createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" });
    expect(await port.checkExecutablePresent("", "h")).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request" } });
    expect(await port.checkExecutablePresent("claude-code", "")).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request" } });
    expect(calls).toEqual([]);
  });
  it("хост отказал (404 машины) → AdapterRejected, оригинал в originalDetail; сбой связи → AdapterUnavailable", async () => {
    class Http extends Error { constructor(readonly status: number, readonly code: string) { super(`${status} ${code}`); } }
    const missing = fakeSdk({ status: () => { throw new Http(404, "not_found"); } });
    expect(await createProvidersAdapter({ ...sdk2(missing.sdk), serverHostId: () => "h" }).checkExecutablePresent("x", "h")).toMatchObject({
      ok: false, error: { code: "AdapterRejected", originalDetail: "404 not_found" },
    });
    const down = fakeSdk({ status: () => { throw new Error("socket hang up"); } });
    expect(await createProvidersAdapter({ ...sdk2(down.sdk), serverHostId: () => "h" }).checkExecutablePresent("x", "h")).toMatchObject({
      ok: false, error: { code: "AdapterUnavailable" },
    });
  });
  it("предел времени из CallOptions: зависший хост → AdapterTimeout", async () => {
    const { sdk } = fakeSdk({ status: () => new Promise(() => undefined) });
    const result = await createProvidersAdapter({ ...sdk2(sdk), serverHostId: () => "h" }).checkExecutablePresent("x", "h", { timeoutMs: 20 });
    expect(result).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
  });
});

/** Разбирает двойник на поля зависимостей адаптера. */
function sdk2(sdk: ProvidersSdk) {
  return { providers: sdk.providers, hosts: sdk.hosts };
}
