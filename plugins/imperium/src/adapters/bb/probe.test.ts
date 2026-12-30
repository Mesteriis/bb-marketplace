import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeBb } from "../../../tests/support/fake-bb.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { listCapability } from "../../core/storage/capability.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { adapterError } from "../../core/ports/index.ts";
import { CAPABILITY_DETAIL_CODES, CapabilityRowSchema, type CapabilityRow } from "../../core/ports/index.ts";
import { blockedFeatures } from "../../core/capabilities/adapter-capability.ts";
import { DEFAULT_READ_TIMEOUT_MS, READ_STAGES, guardLimitMs, probe, probeProviders, runStartupProbe, startupProbe, type ProbeDeps } from "./probe.ts";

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
const byId = (rows: readonly CapabilityRow[], id: string) => rows.find((r) => r.surface === id);

describe("probe: строки матрицы B1–B22, U1–U6", () => {
  it("возвращает по строке на поверхность в порядке ADR-0004, каждая проходит схему", async () => {
    const { deps } = setup();
    const rows = await probe(deps);
    expect(rows.map((r) => r.surface)).toEqual(IDS_LITERAL);
    // T349 R-02: каждая строка проходит схему без подмены `detail`, код — из закрытого перечня.
    for (const r of rows) expect(CapabilityRowSchema.parse(r)).toEqual(r);
    expect(rows.every((r) => (CAPABILITY_DETAIL_CODES as readonly string[]).includes(r.detail))).toBe(true);
    expect(rows.every((r) => r.nodeId === "n1" && r.probedAt === 4242)).toBe(true);
  });
  it("полный хост: зондируемые поверхности доступны, остальные — null (не проверяются)", async () => {
    const { deps } = setup();
    const rows = await probe(deps);
    expect(rows.filter((r) => r.available === null).map((r) => r.surface)).toEqual(NOT_PROBED);
    expect(rows.filter((r) => r.available === false)).toEqual([]);
    expect(rows.filter((r) => r.available === null).map((r) => r.detail)).toEqual(NOT_PROBED.map(() => "not_probed"));
    expect(rows.filter((r) => r.available === true).map((r) => r.detail)).toEqual(Array.from({ length: 19 }, () => "found"));
  });
  it("(1) хост без agents.experimental_contributeMcpServers → B15 available=false, заблокирован только mcp.gateway; данные не изменены (A02)", async () => {
    const { fake, deps } = setup();
    fake.controls.removeSurface("agents.experimental_contributeMcpServers");
    const result = await startupProbe(deps);
    expect(byId(result.rows, "B15")).toEqual({
      nodeId: "n1", surface: "B15", available: false, probedAt: 4242, sdkVersion: "0.6.255",
      detail: "absent",
    });
    expect(result.blocked).toEqual(expectedBlocked({ "mcp.gateway": "blocked.mcp_gateway_missing" }));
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
    expect(byId(rows, "B3")).toMatchObject({ available: true, detail: "found_partial" });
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
    expect(byId(result.rows, "B7")).toMatchObject({ available: false, detail: "absent" });
    expect(result.blocked).toEqual(expectedBlocked({ "storage.domain": "blocked.storage_missing" }));
  });
  it("RR-01: хост без sdk.threads.list → строка B2 absent, заблокированы запуск и сверка с ключом blocked.threads_read_missing (режим выбирает P3D-01b, не зонд)", async () => {
    const { fake, deps } = setup();
    fake.controls.removeSurface("sdk.threads.list");
    const result = await startupProbe(deps);
    expect(byId(result.rows, "B2")).toMatchObject({ available: false, detail: "absent" });
    expect(result.blocked).toEqual(expectedBlocked({ "thread.launch": "blocked.threads_read_missing", "thread.reconcile": "blocked.threads_read_missing" }));
  });
  it("весь корень bb пуст: все зондируемые поверхности false, 29 строк, без исключения", async () => {
    const { deps } = setup();
    const rows = await probe({ ...deps, bb: {} });
    expect(rows.length).toBe(29);
    expect(rows.filter((r) => r.available === true).map((r) => r.surface)).toEqual([]);
    const nullBb = await probe({ ...deps, bb: null });
    expect(nullBb.filter((r) => r.available === false).length).toBe(19);
  });
  it("чтение члена бросает → поверхность 0/probe_failed (сбой не доказывает отсутствия; блокирует surfaceVerdict); текст исключения в строку не попадает", async () => {
    const { fake, deps } = setup();
    fake.controls.throwOnSurface("agents.experimental_contributeMcpServers");
    const rows = await probe(deps);
    const b15 = byId(rows, "B15");
    expect(b15?.available).toBe(false);
    expect(b15?.detail).toBe("probe_failed");
    expect(JSON.stringify(rows)).not.toContain("S3CR3T");
  });
  it("T427 D-01: get бросает → B2 {available: false, detail: probe_failed}, запуск и сверка заблокированы с blocked.capability_unknown", async () => {
    const { fake, deps } = setup();
    fake.controls.throwOnSurface("sdk.threads.get");
    const result = await startupProbe(deps);
    expect(byId(result.rows, "B2")).toEqual({ nodeId: "n1", surface: "B2", available: false, detail: "probe_failed", probedAt: 4242, sdkVersion: "0.6.255" });
    expect(result.blocked).toEqual(expectedBlocked({ "thread.launch": "blocked.capability_unknown", "thread.reconcile": "blocked.capability_unknown" }));
  });
  it("B18: отказ порта чтения (недоступен) → available=0, probe_failed, без текста оригинала", async () => {
    const { fake, deps } = setup();
    fake.controls.failPort("hosts.listHosts", adapterError("AdapterUnavailable", "нет связи", { originalDetail: "S3CR3T" }));
    const result = await startupProbe(deps);
    expect(byId(result.rows, "B18")).toMatchObject({ available: false, detail: "probe_failed" });
    expect(result.blocked).toEqual(expectedBlocked({ "node.capability_snapshot": "blocked.capability_unknown", "assignment.create": "blocked.capability_unknown" }));
    expect(JSON.stringify(result.rows)).not.toContain("S3CR3T");
  });
  it("B18: хост не поддерживает чтение (AdapterUnsupported) → false", async () => {
    const { fake, deps } = setup();
    fake.controls.failPort("projects.listProjects", adapterError("AdapterUnsupported", "нет"));
    expect(byId(await probe(deps), "B18")).toMatchObject({ available: false, detail: "absent" });
  });
  it("B18: хост отказал в чтении (AdapterRejected) → host_rejected; текст отказа в строку не попадает", async () => {
    const { fake, deps } = setup();
    fake.controls.failPort("hosts.listHosts", adapterError("AdapterRejected", "нет прав", { originalDetail: "S3CR3T" }));
    const rows = await probe(deps);
    expect(byId(rows, "B18")).toMatchObject({ available: false, detail: "host_rejected" });
    expect(JSON.stringify(rows)).not.toContain("S3CR3T");
  });
  it("сигнал отмены передаётся в порты, зонд не зависает на отменённом вызове", async () => {
    const { deps } = setup();
    const seen: unknown[] = [];
    const rows = await probe(
      { ...deps, providers: { ...deps.providers, listProviders: async (o) => { seen.push(o); return deps.providers.listProviders(o); } } },
      { timeoutMs: 321 },
    );
    expect(seen).toMatchObject([{ timeoutMs: 321 }]);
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
    expect(byId(after, surface)).toMatchObject({ available: false, detail: "absent" });
    expect(after.filter((r) => r.surface !== surface)).toEqual(before.filter((r) => r.surface !== surface));
  });
  it.each(MEMBERS.filter(([, p]) => !["storage.kv", "rpc", "hosts.experimental_client", "settings", "log", "experimental_serverAccess"].includes(p)))(
    "объект на месте функции %s ← %s → функция считается отсутствующей (M7)",
    async (surface, path) => {
      const { fake, deps } = setup();
      fake.controls.setSurfaceNonFunction(path);
      expect(byId(await probe(deps), surface)).toMatchObject({ available: false, detail: "absent" });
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
    expect(byId(result.rows, "B18")).toMatchObject({ available: false, detail: "probe_failed" });
  });
});

/** Порядок функций в отчёте `blockedFeatures` (литерал из adapter-capability.ts, 18 функций). */
const FEATURE_ORDER = [
  "thread.launch", "thread.reconcile", "thread.metadata", "thread.messaging", "thread.mirror", "storage.domain", "federation.ingress",
  "ui.rpc", "ui.data", "ui.thread_chat", "plugin.install", "agent.tools", "mcp.gateway",
  "mcp.remote_stdio", "node.capability_snapshot", "assignment.create",
];
/**
 * Функции, которые остаются заблокированными на здоровом хосте: на свежей установке строк U1, U3, U5 нет (клиент не отчитался), а право даёт только
 * `available = 1` — `blocked.capability_unknown`, пока `capability.report_client` не запишет 1. B10 и B17 функциями зонда не требуются (T497).
 */
const BASELINE_UNKNOWN = ["ui.data", "ui.thread_chat", "plugin.install"];
/** Ожидаемый список блокировок: базовые «неизвестно» плюс переопределения `функция → ключ` (переопределение может и заменить базовую запись). */
function expectedBlocked(over: Record<string, string> = {}) {
  return FEATURE_ORDER.filter((f) => f in over || BASELINE_UNKNOWN.includes(f)).map((feature) => ({ feature, reasonKey: over[feature] ?? "blocked.capability_unknown" }));
}
const ALL_UNKNOWN = FEATURE_ORDER.map((feature) => ({ feature, reasonKey: "blocked.capability_unknown" }));

/** Запись «чужого» узла: доказывает, что хранилище принимает записи, и не пересекается с выборкой по узлу n1. */
const WRITE_CHECK = "INSERT INTO adapter_capability (node_id, surface, available, detail, probed_at, sdk_version) VALUES ('other', 'B1', 1, 'found', 1, NULL)";

describe("runStartupProbe: запуск зонда при старте и запись через recordCapability (P3C-05b проверки 2–4)", () => {
  let st: TestStorage;
  let uow: UnitOfWork;
  beforeEach(() => {
    st = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    uow = createUnitOfWork(st.port, () => null);
  });
  afterEach(() => st.close());
  const stored = () => st.port.all<{ surface: string; available: number | null; detail: string; sdk_version: string | null; probed_at: number }>(
    "SELECT surface, available, detail, sdk_version, probed_at FROM adapter_capability WHERE node_id = 'n1' ORDER BY surface",
  );

  it("(4) строки зонда записаны через recordCapability: 29 строк, detail из закрытого перечня, прочитаны listCapability без отброшенных", async () => {
    const { deps } = setup();
    const outcome = await runStartupProbe({ probe: deps, uow, log: () => undefined });
    expect(outcome.status).toBe("ok");
    const listed = uow.read((r) => listCapability(r, "n1"));
    expect(listed.invalid).toBe(0);
    expect(listed.rows.length).toBe(29);
    expect(new Set(listed.rows.map((r) => r.detail))).toEqual(new Set(["found", "not_probed"]));
    expect(listed.rows.find((r) => r.surface === "B15")).toEqual({ nodeId: "n1", surface: "B15", available: true, detail: "found", probedAt: 4242, sdkVersion: "0.6.255" });
    expect(listed.rows.find((r) => r.surface === "B10")).toEqual({ nodeId: "n1", surface: "B10", available: null, detail: "not_probed", probedAt: 4242, sdkVersion: "0.6.255" });
    expect(blockedFeatures(outcome.rows)).toEqual(expectedBlocked());
    expect(outcome.recorded).toBe(true);
  });
  it("(3) hostVersion() = 0.6.255 → sdk_version во всех строках; null → NULL", async () => {
    const a = setup();
    await runStartupProbe({ probe: a.deps, uow, log: () => undefined });
    expect([...new Set(stored().map((r) => r.sdk_version))]).toEqual(["0.6.255"]);
    a.fake.controls.setHostSdkVersion(null);
    await runStartupProbe({ probe: a.deps, uow, log: () => undefined });
    expect([...new Set(stored().map((r) => r.sdk_version))]).toEqual([null]);
  });
  it("повторный запуск перезаписывает строки (состояние, не журнал): 29 строк, новое probed_at", async () => {
    const { fake, deps } = setup();
    await runStartupProbe({ probe: deps, uow, log: () => undefined });
    fake.clock.set(9000);
    await runStartupProbe({ probe: deps, uow, log: () => undefined });
    expect(stored().length).toBe(29);
    expect([...new Set(stored().map((r) => r.probed_at))]).toEqual([9000]);
  });
  it("отсутствующая поверхность записывается как absent и блокирует только свою функцию", async () => {
    const { fake, deps } = setup();
    fake.controls.removeSurface("agents.experimental_contributeMcpServers");
    const outcome = await runStartupProbe({ probe: deps, uow, log: () => undefined });
    expect(stored().find((r) => r.surface === "B15")).toMatchObject({ available: 0, detail: "absent" });
    expect(blockedFeatures(outcome.rows)).toEqual(expectedBlocked({ "mcp.gateway": "blocked.mcp_gateway_missing" }));
  });
  it("(2) startupProbe бросил → исключение не выходит, хранилище работает, все функции заблокированы (capability_unknown), строки 0/probe_failed записаны, текст исключения не в журнале", async () => {
    const { fake, deps } = setup();
    const logged: string[] = [];
    const outcome = await runStartupProbe({
      probe: { ...deps, clock: { now: () => { throw new Error("S3CR3T"); } } }, uow, log: (l) => logged.push(l),
    });
    expect(outcome.status).toBe("failed");
    expect(blockedFeatures(outcome.rows)).toEqual(ALL_UNKNOWN);
    expect(outcome.rows.length).toBe(29);
    // часы бросили: время неизвестно (0), версия не читалась (NULL)
    expect(stored().length).toBe(29);
    expect(new Set(stored().map((r) => r.probed_at))).toEqual(new Set([0]));
    expect(stored().filter((r) => r.available === 0).map((r) => r.detail)).toEqual(Array.from({ length: 19 }, () => "probe_failed"));
    expect(stored().filter((r) => r.available === null).map((r) => r.detail)).toEqual(Array.from({ length: 10 }, () => "not_probed"));
    expect(uow.run((tx) => tx.run(WRITE_CHECK)).ok).toBe(true);
    expect(logged).toEqual(["startup probe failed: Error"]);
    expect(fake.calls.filter((c) => c.method.startsWith("surface:"))).toEqual([]);
  });
  it("(2) общий предел-страховка короче пределов чтений (рассогласованная настройка) → отказ зонда по пределу; хранилище доступно, пока зонд висит", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = setup();
      const logged: string[] = [];
      const hang = { ...deps.providers, listProviders: () => new Promise<never>(() => undefined) };
      const pending = runStartupProbe({ probe: { ...deps, providers: hang, readTimeoutMs: 60_000 }, uow, log: (l) => logged.push(l), timeoutMs: 5000 });
      // старт хранилища не ждёт зонда: запись доступна, пока зонд ещё не ответил
      expect(uow.run((tx) => tx.run(WRITE_CHECK)).ok).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      const outcome = await pending;
      expect(outcome.status).toBe("timeout");
      expect(blockedFeatures(outcome.rows)).toEqual(ALL_UNKNOWN);
      expect(logged).toEqual(["startup probe failed: timeout"]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("T445 R-01: listProviders отвечает через 16 с → status ok, B2 found, режим normal, B18 probe_failed, заблокированы только функции B18", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = setup();
      let answered = false;
      const late = { ...deps.providers, listProviders: async () => { await new Promise((r) => setTimeout(r, 16_000)); answered = true; return deps.providers.listProviders(); } };
      const pending = runStartupProbe({ probe: { ...deps, providers: late }, uow, log: () => undefined });
      await vi.advanceTimersByTimeAsync(40_000);
      const outcome = await pending;
      expect(answered).toBe(true); // хост ответил, но позже предела чтения: этот ответ не используется
      expect(outcome.status).toBe("ok");
      expect(blockedFeatures(outcome.rows)).toEqual(expectedBlocked({ "node.capability_snapshot": "blocked.capability_unknown", "assignment.create": "blocked.capability_unknown" }));
      expect(stored().find((r) => r.surface === "B2")).toMatchObject({ available: 1, detail: "found" });
      expect(stored().find((r) => r.surface === "B18")).toMatchObject({ available: 0, detail: "probe_failed" });
      expect(stored().filter((r) => r.available === 1).length).toBe(18);
      expect(outcome.providers).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("T445 R-01: медленное чтение hosts или projects влияет только на B18; hostVersion, не вернувшийся в срок, даёт sdk_version NULL, а не отказ зонда", async () => {
    vi.useFakeTimers();
    try {
      for (const slowPort of ["hosts", "projects"] as const) {
        const { deps } = setup();
        const hang = slowPort === "hosts" ? { hosts: { listHosts: () => new Promise<never>(() => undefined) } } : { projects: { ...deps.projects, listProjects: () => new Promise<never>(() => undefined) } };
        const pending = runStartupProbe({ probe: { ...deps, ...hang }, uow, log: () => undefined });
        await vi.advanceTimersByTimeAsync(40_000);
        const outcome = await pending;
        expect(outcome.status, slowPort).toBe("ok");
        expect(blockedFeatures(outcome.rows), slowPort).toEqual(expectedBlocked({ "node.capability_snapshot": "blocked.capability_unknown", "assignment.create": "blocked.capability_unknown" }));
      }
      const { deps } = setup();
      const pending = runStartupProbe({ probe: { ...deps, hostVersion: () => new Promise<string | null>(() => undefined) }, uow, log: () => undefined });
      await vi.advanceTimersByTimeAsync(40_000);
      const outcome = await pending;
      expect(outcome.status).toBe("ok");
      expect(new Set(outcome.rows.map((r) => r.sdkVersion))).toEqual(new Set([null]));
      expect(blockedFeatures(outcome.rows)).toEqual(expectedBlocked());
    } finally {
      vi.useRealTimers();
    }
  });
  it("T445 R-01: чтения идут параллельно и каждое ограничено своим пределом: общее время при трёх зависших чтениях — не больше трёх пределов", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = setup();
      const never = () => new Promise<never>(() => undefined);
      const hung = { providers: { ...deps.providers, listProviders: never }, hosts: { listHosts: never }, projects: { ...deps.projects, listProjects: never } };
      let settled = false;
      const pending = runStartupProbe({ probe: { ...deps, ...hung, readTimeoutMs: 1000 }, uow, log: () => undefined }).then((o) => { settled = true; return o; });
      await vi.advanceTimersByTimeAsync(2000); // B18 (параллельно, 1 предел) + listProviders (1 предел)
      expect(settled).toBe(true);
      expect((await pending).status).toBe("ok");
    } finally {
      vi.useRealTimers();
    }
  });
  it("T445 R-01: у проверки исполняемого файла свой предел: зависшая проверка одного провайдера → executablePresent=null, остальные провайдеры и строки целы", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = setup();
      const providers = { ...deps.providers, checkExecutablePresent: (id: string, h: string | null, o?: Parameters<typeof deps.providers.checkExecutablePresent>[2]) => id === "codex" ? new Promise<never>(() => undefined) : deps.providers.checkExecutablePresent(id, h, o) };
      const pending = runStartupProbe({ probe: { ...deps, providers }, uow, log: () => undefined });
      await vi.advanceTimersByTimeAsync(40_000);
      const outcome = await pending;
      expect(outcome.status).toBe("ok");
      expect(outcome.providers.map((p) => [p.providerId, p.executablePresent, p.runnable])).toEqual([
        ["claude-code", true, true], ["codex", null, false], ["pi", true, true], ["acp", true, true],
      ]);
      expect(blockedFeatures(outcome.rows)).toEqual(expectedBlocked());
    } finally {
      vi.useRealTimers();
    }
  });
  it("T503: четыре последовательные стадии по 9,9 с (версия, B18, список провайдеров, проверки файла) → status ok, строки путей целы, блокировки только по правилам", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = setup();
      const wait = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 9_900));
      const slow = {
        ...deps,
        hostVersion: () => wait<string | null>("0.6.255"),
        providers: {
          ...deps.providers,
          listProviders: async () => wait(await deps.providers.listProviders()),
          checkExecutablePresent: async (id: string, h: string | null) => wait(await deps.providers.checkExecutablePresent(id, h)),
        },
        hosts: { listHosts: async () => wait(await deps.hosts.listHosts()) },
        projects: { ...deps.projects, listProjects: async () => wait(await deps.projects.listProjects()) },
      };
      const pending = runStartupProbe({ probe: slow, uow, log: () => undefined });
      await vi.advanceTimersByTimeAsync(50_000);
      const outcome = await pending;
      expect(outcome.status).toBe("ok");
      expect(new Set(outcome.rows.map((r) => r.sdkVersion))).toEqual(new Set(["0.6.255"]));
      expect(blockedFeatures(outcome.rows)).toEqual(expectedBlocked());
      expect(outcome.providers.every((p) => p.runnable)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("T503 страж: предел зонда выводится из перечня стадий — добавили стадию, предел вырос на предел чтения", () => {
    expect([...READ_STAGES]).toEqual(["host_version", "capability_reads", "provider_list", "executable_checks"]);
    expect(guardLimitMs(DEFAULT_READ_TIMEOUT_MS, 4)).toBe(45_000);
    expect(guardLimitMs(DEFAULT_READ_TIMEOUT_MS, 5) - guardLimitMs(DEFAULT_READ_TIMEOUT_MS, 4)).toBe(DEFAULT_READ_TIMEOUT_MS);
    expect(guardLimitMs(DEFAULT_READ_TIMEOUT_MS, READ_STAGES.length)).toBe(45_000);
    expect(guardLimitMs(1000, READ_STAGES.length)).toBe(9_000);
  });
  it("T445 R-04: сигнал, переданный портам, отменяется по завершении зонда; зависшее чтение не живёт дальше", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = setup();
      let seen: { aborted: boolean } | undefined;
      const providers = { ...deps.providers, listProviders: (o?: { signal?: { aborted: boolean } }) => { seen = o?.signal; return new Promise<never>(() => undefined); } };
      const pending = runStartupProbe({ probe: { ...deps, providers: providers as typeof deps.providers }, uow, log: () => undefined });
      await vi.advanceTimersByTimeAsync(40_000);
      await pending;
      expect(seen?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("T445 R-04: сигнал вызывающего отменяет и сигнал чтений", async () => {
    const { deps } = setup();
    const external = new AbortController();
    let seen: { aborted: boolean } | undefined;
    const providers = { ...deps.providers, listProviders: (o?: { signal?: { aborted: boolean } }) => { seen = o?.signal; external.abort(); return new Promise<never>(() => undefined); } };
    vi.useFakeTimers();
    try {
      const pending = runStartupProbe({ probe: { ...deps, providers: providers as typeof deps.providers }, uow, log: () => undefined, options: { signal: external.signal } });
      await vi.advanceTimersByTimeAsync(40_000);
      await pending;
      expect(seen?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("T445 R-02: успешный зонд, затем отказ → в БД нет строк available=1 со старым probed_at; listCapability блокирует то же, что outcome.blocked", async () => {
    const { fake, deps } = setup();
    await runStartupProbe({ probe: deps, uow, log: () => undefined });
    expect(stored().filter((r) => r.available === 1).length).toBe(19);
    fake.clock.set(9000);
    const failing = { ...deps, clock: { now: () => { if (fake.clock.now() === 9000) { throw new Error("S3CR3T"); } return 0; } } };
    const outcome = await runStartupProbe({ probe: failing, uow, log: () => undefined });
    expect(outcome.status).toBe("failed");
    expect(stored().filter((r) => r.available === 1)).toEqual([]);
    expect(stored().filter((r) => r.probed_at === 4242)).toEqual([]);
    const listed = uow.read((r) => listCapability(r, "n1"));
    expect(listed.invalid).toBe(0);
    expect(blockedFeatures(listed.rows)).toEqual(blockedFeatures(outcome.rows));
    expect(blockedFeatures(listed.rows)).toEqual(ALL_UNKNOWN);
  });
  it("запись отказала (безопасный режим хранилища) → recorded=false, строки зонда в памяти целы, исключения нет", async () => {
    const { fake, deps } = setup();
    fake.controls.removeSurface("http.route");
    const logged: string[] = [];
    const locked = createUnitOfWork(st.port, () => "schema_too_new");
    const outcome = await runStartupProbe({ probe: deps, uow: locked, log: (l) => logged.push(l) });
    expect(outcome.status).toBe("ok");
    expect(outcome.recorded).toBe(false);
    expect(outcome.rows.length).toBe(29);
    expect(blockedFeatures(outcome.rows)).toEqual(expectedBlocked({ "federation.ingress": "blocked.http_route_missing", "mcp.gateway": "blocked.http_route_missing" }));
    expect(stored()).toEqual([]);
    expect(logged.length).toBe(1);
    expect(logged[0]).toMatch(/^startup probe not recorded: /);
  });
  it("uow.run бросил → recorded=false, исключение не выходит; бросающий журнал не мешает", async () => {
    const { deps } = setup();
    const throwing: UnitOfWork = { run: () => { throw new Error("S3CR3T"); }, read: () => { throw new Error("no"); } };
    const outcome = await runStartupProbe({ probe: deps, uow: throwing, log: () => { throw new Error("log down"); } });
    expect(outcome.status).toBe("ok");
    expect(outcome.recorded).toBe(false);
    expect(outcome.rows.length).toBe(29);
  });
  it("строка, не прошедшая схему, откатывает запись целиком (ни одной строки), recorded=false", async () => {
    const { deps } = setup();
    // имя узла пустое: CapabilityRowSchema отвергает первую же строку, единица работы откатывается
    const outcome = await runStartupProbe({ probe: { ...deps, nodeId: "" }, uow, log: () => undefined });
    expect(outcome.status).toBe("ok");
    expect(outcome.recorded).toBe(false);
    expect(st.port.all("SELECT 1 FROM adapter_capability")).toEqual([]);
  });
});
