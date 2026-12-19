import { describe, expect, it } from "vitest";
import { createFakeBb } from "../../../tests/support/fake-bb.ts";
import { adapterError } from "../../core/ports/index.ts";
import type { ProbedRow } from "../../core/capabilities/adapter-capability.ts";
import { CapabilityRowSchema } from "../../core/ports/index.ts";
import { probe, probeProviders, startupProbe, type ProbeDeps } from "./probe.ts";

const IDS_LITERAL = [
  "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "B12", "B13", "B14", "B15", "B16", "B17", "B18", "B19", "B20", "B21", "B22",
  "U1", "U1a", "U2", "U3", "U4", "U5", "U6",
];
const NOT_PROBED = ["B10", "B17", "B21", "U1", "U1a", "U2", "U3", "U4", "U5", "U6"];

function setup(opts: Parameters<typeof createFakeBb>[0] = { clockStart: 4242 }) {
  const fake = createFakeBb(opts);
  const deps: ProbeDeps = {
    nodeId: "n1", bb: fake.bb, clock: fake.clock, providers: fake.ports.providers, hosts: fake.ports.hosts, projects: fake.ports.projects,
    hostVersion: fake.hostVersion,
  };
  return { fake, deps };
}
const byId = (rows: readonly ProbedRow[], id: string) => rows.find((r) => r.surface === id);

describe("probe: строки матрицы B1–B22, U1–U6", () => {
  it("возвращает по строке на поверхность в порядке ADR-0004, каждая проходит схему", async () => {
    const { deps } = setup();
    const rows = await probe(deps);
    expect(rows.map((r) => r.surface)).toEqual(IDS_LITERAL);
    // Текст detail зонда пока свободный (запись через recordCapability с кодами — P3A-09/P3C-05b); схема проверяет остальные поля.
    for (const r of rows) expect(CapabilityRowSchema.parse({ ...r, detail: "not_probed" })).toEqual({ ...r, detail: "not_probed" });
    expect(rows.every((r) => r.nodeId === "n1" && r.probedAt === 4242)).toBe(true);
  });
  it("полный хост: зондируемые поверхности доступны, остальные — null (не проверяются)", async () => {
    const { deps } = setup();
    const rows = await probe(deps);
    expect(rows.filter((r) => r.available === null).map((r) => r.surface)).toEqual(NOT_PROBED);
    expect(rows.filter((r) => r.available === false)).toEqual([]);
    expect(byId(rows, "B17")?.detail).toBe("не зондируется: экспорт модуля процессов, проверяет контрактный тест H-2");
    expect(byId(rows, "U3")?.detail).toBe("не зондируется: клиентский код, проверяет контрактный тест U-3");
  });
  it("(1) хост без agents.experimental_contributeMcpServers → B15 available=false, заблокирован только mcp.gateway; данные не изменены (A02)", async () => {
    const { fake, deps } = setup();
    fake.controls.removeSurface("agents.experimental_contributeMcpServers");
    const result = await startupProbe(deps);
    expect(byId(result.rows, "B15")).toEqual({
      nodeId: "n1", surface: "B15", available: false, probedAt: 4242, sdkVersion: "0.6.255",
      detail: "нет: agents.experimental_contributeMcpServers",
    });
    expect(result.blocked).toEqual([{ feature: "mcp.gateway", reasonKey: "blocked.mcp_gateway_missing" }]);
    expect(result.boot).toEqual({ mode: "normal" });
    expect(result.rows.filter((r) => r.available === false).map((r) => r.surface)).toEqual(["B15"]);
  });
  it("зонд только читает: ни одной функции поверхности не вызвано, из методов хоста — только чтения портов", async () => {
    const { fake, deps } = setup();
    await startupProbe(deps);
    const names = fake.calls.map((c) => c.method);
    expect(names.filter((n) => n.startsWith("surface:"))).toEqual([]);
    expect(names.filter((n) => !n.startsWith("port:"))).toEqual([]);
    expect([...new Set(names)].sort()).toEqual([
      "port:hosts.listHosts", "port:projects.listProjects", "port:providers.checkExecutablePresent", "port:providers.listProviders",
    ]);
  });
  it("необязательные члены отражаются в detail, но не снимают доступность (B3 без пакетного чтения)", async () => {
    const { fake, deps } = setup();
    fake.controls.removeSurface("sdk.threads.experimental_listPluginMetadata");
    const rows = await probe(deps);
    expect(byId(rows, "B3")).toMatchObject({ available: true, detail: "найдено; нет необязательного: sdk.threads.experimental_listPluginMetadata" });
  });
  it("(3) версия хост-SDK из источника версии: двойник отдаёт 0.6.255 → во всех строках", async () => {
    const { deps } = setup();
    const rows = await probe(deps);
    expect(new Set(rows.map((r) => r.sdkVersion))).toEqual(new Set(["0.6.255"]));
  });
  it("версия не определена → sdkVersion=null, зонд не падает; источник бросает → то же", async () => {
    const { fake, deps } = setup();
    fake.controls.setHostSdkVersion(null);
    expect(new Set((await probe(deps)).map((r) => r.sdkVersion))).toEqual(new Set([null]));
    const thrown = await probe({ ...deps, hostVersion: async () => { throw new Error("boom"); } });
    expect(new Set(thrown.map((r) => r.sdkVersion))).toEqual(new Set([null]));
  });
});

describe("probe: отказные и граничные пути", () => {
  it("(негативный) нет bb.storage.database() → B7 false, безопасный режим с диагностикой, исключения нет", async () => {
    const { fake, deps } = setup();
    fake.controls.removeSurface("storage.database");
    const result = await startupProbe(deps);
    expect(byId(result.rows, "B7")).toMatchObject({ available: false, detail: "нет: storage.database" });
    expect(result.boot).toEqual({ mode: "safe", reasonKey: "blocked.storage_missing" });
    expect(result.blocked).toEqual([{ feature: "storage.domain", reasonKey: "blocked.storage_missing" }]);
  });
  it("RR-01: хост без sdk.threads.list → стартовый зонд возвращает режим только чтения и блокировку запуска и сверки", async () => {
    const { fake, deps } = setup();
    fake.controls.removeSurface("sdk.threads.list");
    const result = await startupProbe(deps);
    expect(result.boot).toEqual({ mode: "read_only", reasonKey: "blocked.threads_read_missing" });
    expect(result.blocked).toEqual([
      { feature: "thread.launch", reasonKey: "blocked.threads_read_missing" },
      { feature: "thread.reconcile", reasonKey: "blocked.threads_read_missing" },
    ]);
  });
  it("весь корень bb пуст: все зондируемые поверхности false, 29 строк, без исключения", async () => {
    const { deps } = setup();
    const rows = await probe({ ...deps, bb: {} });
    expect(rows.length).toBe(29);
    expect(rows.filter((r) => r.available === true).map((r) => r.surface)).toEqual([]);
    const nullBb = await probe({ ...deps, bb: null });
    expect(nullBb.filter((r) => r.available === false).length).toBe(19);
  });
  it("чтение члена бросает → поверхность false; текст исключения в строку не попадает", async () => {
    const { fake, deps } = setup();
    fake.controls.throwOnSurface("agents.experimental_contributeMcpServers");
    const rows = await probe(deps);
    const b15 = byId(rows, "B15");
    expect(b15?.available).toBe(false);
    expect(b15?.detail).toBe("нет: agents.experimental_contributeMcpServers (чтение члена бросило Error)");
    expect(JSON.stringify(rows)).not.toContain("S3CR3T");
  });
  it("B18: отказ порта чтения → available=false с кодом отказа, без текста оригинала", async () => {
    const { fake, deps } = setup();
    fake.controls.failPort("hosts.listHosts", adapterError("AdapterUnavailable", "нет связи", { originalDetail: "S3CR3T" }));
    const result = await startupProbe(deps);
    expect(byId(result.rows, "B18")).toMatchObject({ available: false, detail: "вызов hosts.listHosts отказал: AdapterUnavailable" });
    expect(result.blocked).toEqual([
      { feature: "node.capability_snapshot", reasonKey: "blocked.providers_missing" },
      { feature: "assignment.create", reasonKey: "blocked.providers_missing" },
    ]);
    expect(JSON.stringify(result.rows)).not.toContain("S3CR3T");
  });
  it("B18: хост не поддерживает чтение (AdapterUnsupported) → false", async () => {
    const { fake, deps } = setup();
    fake.controls.failPort("projects.listProjects", adapterError("AdapterUnsupported", "нет"));
    expect(byId(await probe(deps), "B18")).toMatchObject({ available: false, detail: "вызов projects.listProjects отказал: AdapterUnsupported" });
  });
  it("сигнал отмены передаётся в порты, зонд не зависает на отменённом вызове", async () => {
    const { deps } = setup();
    const seen: unknown[] = [];
    const rows = await probe(
      { ...deps, providers: { ...deps.providers, listProviders: async (o) => { seen.push(o); return deps.providers.listProviders(o); } } },
      { timeoutMs: 321 },
    );
    expect(seen).toEqual([{ timeoutMs: 321 }]);
    expect(rows.length).toBe(29);
  });
});

describe("probeProviders (T009 п.6: available:true ≠ можно запустить)", () => {
  it("(2) available:true, executable_present=false → model_unavailable, не «доступно»", async () => {
    const { deps } = setup({ unlaunchableProviders: ["claude-code"] });
    const result = await probeProviders(deps);
    if (!result.ok) throw new Error("ожидали успех");
    expect(result.value).toEqual([
      { providerId: "claude-code", reportedAvailable: true, executablePresent: false, runnable: false, blockReason: "model_unavailable" },
      { providerId: "codex", reportedAvailable: true, executablePresent: true, runnable: true, blockReason: null },
      { providerId: "pi", reportedAvailable: true, executablePresent: true, runnable: true, blockReason: null },
      { providerId: "acp", reportedAvailable: true, executablePresent: true, runnable: true, blockReason: null },
    ]);
  });
  it("проверка исполняемого файла отказала → executablePresent=null, runnable=false (fail-closed)", async () => {
    const { fake, deps } = setup();
    fake.controls.failPort("providers.checkExecutablePresent", adapterError("AdapterTimeout", "долго"));
    const result = await probeProviders(deps);
    if (!result.ok) throw new Error("ожидали успех");
    expect(result.value.map((p) => [p.providerId, p.executablePresent, p.runnable, p.blockReason])).toEqual([
      ["claude-code", null, false, "model_unavailable"], ["codex", null, false, "model_unavailable"],
      ["pi", null, false, "model_unavailable"], ["acp", null, false, "model_unavailable"],
    ]);
  });
  it("список провайдеров отказал → отказ передаётся как есть", async () => {
    const { fake, deps } = setup();
    const error = adapterError("AdapterUnavailable", "нет связи");
    fake.controls.failPort("providers.listProviders", error);
    expect(await probeProviders(deps)).toEqual({ ok: false, error });
  });
  it("в стартовом зонде провайдеры входят в результат; зонд не падает при отказе их списка", async () => {
    const { fake, deps } = setup({ unlaunchableProviders: ["claude-code"] });
    const ok = await startupProbe(deps);
    expect(ok.providers.find((p) => p.providerId === "claude-code")?.blockReason).toBe("model_unavailable");
    fake.controls.failPort("providers.listProviders", adapterError("AdapterUnavailable", "x"));
    expect((await startupProbe(deps)).providers).toEqual([]);
  });
});

// D-3 (T220): каждый обязательный член каждой поверхности проверяется поодиночке. Литерал переписан вручную с ADR-0004 §3.
const REQUIRED_BY_SURFACE: Record<string, readonly string[]> = {
  B1: ["sdk.threads.spawn"],
  B2: ["sdk.threads.get", "sdk.threads.list", "sdk.threads.events.list"],
  B3: ["sdk.threads.getPluginMetadata", "sdk.threads.updatePluginMetadata"],
  B4: ["sdk.threads.send", "sdk.threads.stop", "sdk.threads.queue.list"],
  B5: ["events.on"], B6: ["experimental_hooks.on"], B7: ["storage.database", "storage.migrate"], B8: ["storage.kv"],
  B9: ["storage.experimental_directory"], B11: ["http.route"], B12: ["rpc"], B13: ["cli.register"],
  B14: ["agents.registerTool", "agents.configure", "agents.contributeInstructions"], B15: ["agents.experimental_contributeMcpServers"],
  B16: ["hosts.experimental_client"],
  B18: ["sdk.providers.list", "sdk.providers.models", "sdk.hosts.list", "sdk.projects.list", "sdk.skills.list", "sdk.skills.getContent", "sdk.skills.listFiles"],
  B19: ["settings", "log"], B20: ["experimental_serverAccess"], B22: ["providers.register"],
};
const MEMBERS = Object.entries(REQUIRED_BY_SURFACE).flatMap(([surface, paths]) => paths.map((path) => [surface, path] as const));

describe("probe: каждый обязательный член поодиночке (D-3, M22/M24)", () => {
  it.each(MEMBERS)("нет члена %s ← %s → строка false с именем члена, прочие строки без изменений", async (surface, path) => {
    const { fake, deps } = setup();
    const before = await probe(deps);
    fake.controls.removeSurface(path);
    const after = await probe(deps);
    expect(byId(after, surface)).toMatchObject({ available: false, detail: `нет: ${path}` });
    expect(after.filter((r) => r.surface !== surface)).toEqual(before.filter((r) => r.surface !== surface));
  });
  it.each(MEMBERS.filter(([, p]) => !["storage.kv", "rpc", "hosts.experimental_client", "settings", "log", "experimental_serverAccess"].includes(p)))(
    "объект на месте функции %s ← %s → функция считается отсутствующей (M7)",
    async (surface, path) => {
      const { fake, deps } = setup();
      fake.controls.setSurfaceNonFunction(path);
      expect(byId(await probe(deps), surface)).toMatchObject({ available: false, detail: `нет: ${path}` });
    },
  );
});

describe("probeProviders: исключение порта (D-3, M15)", () => {
  it("checkExecutablePresent бросает → executablePresent=null, провайдер недоступен с причиной model_unavailable, текст исключения не попадает", async () => {
    const { deps } = setup();
    const result = await probeProviders({
      providers: { ...deps.providers, checkExecutablePresent: async () => { throw new Error("S3CR3T"); } },
    });
    if (!result.ok) throw new Error("ожидали успех");
    expect(result.value.map((p) => [p.providerId, p.executablePresent, p.runnable, p.blockReason])).toEqual([
      ["claude-code", null, false, "model_unavailable"], ["codex", null, false, "model_unavailable"],
      ["pi", null, false, "model_unavailable"], ["acp", null, false, "model_unavailable"],
    ]);
    expect(JSON.stringify(result)).not.toContain("S3CR3T");
  });
  it("listProviders бросает → стартовый зонд не падает, провайдеров нет", async () => {
    const { deps } = setup();
    const result = await startupProbe({ ...deps, providers: { ...deps.providers, listProviders: async () => { throw new Error("S3CR3T"); } } });
    expect(result.providers).toEqual([]);
    expect(byId(result.rows, "B18")).toMatchObject({ available: false, detail: "вызов providers.listProviders бросил Error" });
  });
});
