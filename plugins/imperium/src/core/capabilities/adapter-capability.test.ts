import { describe, expect, it } from "vitest";
import {
  NOT_PROBED_OWNERS, CapabilityRowSchema, SURFACES, SURFACE_IDS, blockedFeatures, bootModeOf, providerLaunchability, type CapabilityRow,
} from "./adapter-capability.ts";

// Литералы перенесены вручную из ADR-0004 §3 (колонки «Ур.» и «Тест»), §3.3 и §4; не вычисляются из проверяемого кода.
const IDS_LITERAL = [
  "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "B12", "B13", "B14", "B15", "B16", "B17", "B18", "B19", "B20", "B21", "B22",
  "U1", "U1a", "U2", "U3", "U4", "U5", "U6",
];
const TESTS_LITERAL: Record<string, readonly string[]> = {
  B1: ["A-1", "A-2"], B2: ["A-3"], B3: ["A-2"], B4: ["A-5"], B5: ["A-4"], B6: ["H-1"], B7: ["M-1", "B-1"], B8: [], B9: ["D-1"],
  B10: ["S-1"], B11: ["N-1"], B12: ["R-1"], B13: ["C-1"], B14: ["TL-1"], B15: ["G-1"], B16: ["H-2"], B17: ["H-2"], B18: ["P-1"],
  B19: [], B20: [], B21: ["ASR-T2"], B22: ["P-2"],
  U1: ["U-1"], U1a: ["U-6"], U2: ["U-2"], U3: ["U-3"], U4: ["U-4"], U5: ["R-1"], U6: ["U-5"],
};
const SDK = "0.6.255";

function rows(overrides: Readonly<Record<string, boolean | null>> = {}): CapabilityRow[] {
  return IDS_LITERAL.map((surface) => ({
    nodeId: "n1", surface, probedAt: 1000, sdkVersion: SDK,
    available: surface in overrides ? (overrides[surface] as boolean | null) : surface.startsWith("U") || ["B10", "B17", "B21"].includes(surface) ? null : true,
    detail: "x",
  })) as CapabilityRow[];
}

describe("каталог поверхностей (ADR-0004 §3)", () => {
  it("содержит ровно B1–B22 и U1–U6 в порядке документа", () => {
    expect([...SURFACE_IDS]).toEqual(IDS_LITERAL);
  });
  it("у каждой строки контрактный тест из ADR-0004 §3 (пусто там, где в таблице «—»)", () => {
    const got: Record<string, readonly string[]> = {};
    for (const s of SURFACES) got[s.id] = s.tests;
    expect(got).toEqual(TESTS_LITERAL);
  });
  it("уровень строки: [Д] только у U1, остальные [К]", () => {
    expect(SURFACES.filter((s) => s.level === "declared").map((s) => s.id)).toEqual(["U1"]);
    expect(SURFACES.filter((s) => s.level === "found_in_code").length).toBe(28);
  });
});

describe("blockedFeatures", () => {
  it("полный набор поверхностей: ничего не заблокировано", () => {
    expect(blockedFeatures(rows())).toEqual([]);
  });
  it("нет B15 → заблокирован только mcp.gateway с ключом blocked.mcp_gateway_missing (A02)", () => {
    expect(blockedFeatures(rows({ B15: false }))).toEqual([{ feature: "mcp.gateway", reasonKey: "blocked.mcp_gateway_missing" }]);
  });
  // Литеральная таблица «поверхность → блокируемые функции» по колонке «При отсутствии» ADR-0004 §3 (R-01 T221). Перенесена вручную.
  // Порядок функций — порядок отчёта. Пустой список — у поверхности есть запасной путь или она не используется (в колонке «—», «цена», «запасной путь»).
  type Blocked = readonly [feature: string, key: string];
  const L = (feature: string, key: string): Blocked => [feature, key];
  const BY_SURFACE: Record<string, readonly Blocked[]> = {
    B1: [L("thread.launch", "blocked.spawn_missing")],
    B2: [L("thread.launch", "blocked.threads_read_missing"), L("thread.reconcile", "blocked.threads_read_missing")],
    B3: [L("thread.launch", "blocked.metadata_missing"), L("thread.metadata", "blocked.metadata_missing")],
    B4: [L("thread.messaging", "blocked.send_missing")],
    B5: [], // опрос threads.list/get
    B6: [], // hook — страховка
    B7: [L("storage.domain", "blocked.storage_missing")],
    B8: [], // не для домена
    B9: [], // запасной путь — каталог владельца
    B10: [L("federation.transport", "blocked.secrets_missing"), L("mcp.http_oauth", "blocked.secrets_missing")],
    B11: [L("federation.ingress", "blocked.http_route_missing"), L("mcp.gateway", "blocked.http_route_missing")],
    B12: [L("ui.rpc", "blocked.rpc_missing")],
    B13: [], // остаются UI и tools
    B14: [L("agent.tools", "blocked.agent_tools_missing")],
    B15: [L("mcp.gateway", "blocked.mcp_gateway_missing")],
    B16: [L("mcp.remote_stdio", "blocked.host_entry_missing")],
    B17: [L("mcp.remote_stdio", "blocked.host_entry_missing")],
    B18: [L("node.capability_snapshot", "blocked.providers_missing"), L("assignment.create", "blocked.providers_missing")],
    B19: [], B20: [], B21: [],
    B22: [L("thread.mirror", "blocked.provider_bridge_missing")],
    U1: [L("plugin.install", "blocked.nav_panel_missing")],
    U1a: [], U2: [], // U2: функция помечается «ограничена», не блокируется
    U3: [L("ui.thread_chat", "blocked.thread_chat_missing")],
    U4: [], // null в браузере — показываем node_id
    U5: [L("ui.data", "blocked.ui_runtime_missing")],
    U6: [],
  };
  it("таблица покрывает все 29 поверхностей", () => {
    expect(Object.keys(BY_SURFACE)).toEqual(IDS_LITERAL);
  });
  it.each(IDS_LITERAL)("нет %s → заблокированы ровно перечисленные функции, прочие доступны", (surface) => {
    const expected = (BY_SURFACE[surface] ?? []).map(([feature, reasonKey]) => ({ feature, reasonKey }));
    expect(blockedFeatures(rows({ [surface]: false }))).toEqual(expected);
  });
  it("нет B2 и B3 вместе: запуск называет причину первой отсутствующей поверхности (B2)", () => {
    expect(blockedFeatures(rows({ B2: false, B3: false }))).toEqual([
      { feature: "thread.launch", reasonKey: "blocked.threads_read_missing" },
      { feature: "thread.reconcile", reasonKey: "blocked.threads_read_missing" },
      { feature: "thread.metadata", reasonKey: "blocked.metadata_missing" },
    ]);
  });
  it("нет B11 и B15 вместе: mcp.gateway называет причину B15 (первая в правиле)", () => {
    expect(blockedFeatures(rows({ B11: false, B15: false }))).toEqual([
      { feature: "federation.ingress", reasonKey: "blocked.http_route_missing" },
      { feature: "mcp.gateway", reasonKey: "blocked.mcp_gateway_missing" },
    ]);
  });
  it("строка null («зондом не проверяется») не блокирует", () => {
    expect(blockedFeatures(rows({ B16: null, B17: null, B10: null, U1: null }))).toEqual([]);
  });
  it("строки нет вовсе → функция заблокирована (fail-closed)", () => {
    expect(blockedFeatures(rows().filter((r) => r.surface !== "B15"))).toEqual([{ feature: "mcp.gateway", reasonKey: "blocked.mcp_gateway_missing" }]);
  });
  it("B16 и B17 вместе дают одну запись", () => {
    expect(blockedFeatures(rows({ B16: false, B17: false }))).toEqual([{ feature: "mcp.remote_stdio", reasonKey: "blocked.host_entry_missing" }]);
  });
  it("порядок записей — порядок таблицы функций, не порядок строк", () => {
    expect(blockedFeatures(rows({ B15: false, B1: false }))).toEqual([
      { feature: "thread.launch", reasonKey: "blocked.spawn_missing" },
      { feature: "mcp.gateway", reasonKey: "blocked.mcp_gateway_missing" },
    ]);
  });
});

describe("bootModeOf", () => {
  it("B7 доступна → normal", () => {
    expect(bootModeOf(rows())).toEqual({ mode: "normal" });
  });
  it("нет bb.storage.database() (B7=false) → safe с ключом диагностики", () => {
    expect(bootModeOf(rows({ B7: false }))).toEqual({ mode: "safe", reasonKey: "blocked.storage_missing" });
  });
  it("RR-01, ADR-0004 §3 B2: нет сверки (B2) → старт в режиме только чтения с ключом blocked.threads_read_missing; запуски и сверка заблокированы", () => {
    const r = rows({ B2: false });
    expect(bootModeOf(r)).toEqual({ mode: "read_only", reasonKey: "blocked.threads_read_missing" });
    expect(blockedFeatures(r)).toEqual([
      { feature: "thread.launch", reasonKey: "blocked.threads_read_missing" },
      { feature: "thread.reconcile", reasonKey: "blocked.threads_read_missing" },
    ]);
  });
  it("нет B2 и B7 → безопасный режим приоритетнее режима только чтения", () => {
    expect(bootModeOf(rows({ B2: false, B7: false }))).toEqual({ mode: "safe", reasonKey: "blocked.storage_missing" });
  });
  it("нет строки B2 → режим только чтения (fail-closed); B3 без B2 режима не меняет", () => {
    expect(bootModeOf(rows().filter((r) => r.surface !== "B2"))).toEqual({ mode: "read_only", reasonKey: "blocked.threads_read_missing" });
    expect(bootModeOf(rows({ B3: false }))).toEqual({ mode: "normal" });
  });
  it("нет строки B7 → safe (fail-closed)", () => {
    expect(bootModeOf(rows().filter((r) => r.surface !== "B7"))).toEqual({ mode: "safe", reasonKey: "blocked.storage_missing" });
  });
});

describe("providerLaunchability (зонд T009 п.6: available ≠ можно запустить)", () => {
  it("available:true, executable_present=false → model_unavailable", () => {
    expect(providerLaunchability({ providerId: "claude-code", reportedAvailable: true, executablePresent: false })).toEqual({
      providerId: "claude-code", reportedAvailable: true, executablePresent: false, runnable: false, blockReason: "model_unavailable",
    });
  });
  it("available:true, executable_present=true → можно", () => {
    expect(providerLaunchability({ providerId: "codex", reportedAvailable: true, executablePresent: true })).toEqual({
      providerId: "codex", reportedAvailable: true, executablePresent: true, runnable: true, blockReason: null,
    });
  });
  it("available:false → model_unavailable даже при наличии файла", () => {
    expect(providerLaunchability({ providerId: "pi", reportedAvailable: false, executablePresent: true }).blockReason).toBe("model_unavailable");
  });
  it("проверка не выполнена (null) → не «доступно» (fail-closed)", () => {
    expect(providerLaunchability({ providerId: "pi", reportedAvailable: true, executablePresent: null })).toEqual({
      providerId: "pi", reportedAvailable: true, executablePresent: null, runnable: false, blockReason: "model_unavailable",
    });
  });
});

describe("CapabilityRowSchema", () => {
  const ok = { nodeId: "n1", surface: "B15", available: false, detail: "нет", probedAt: 5, sdkVersion: SDK };
  it("принимает строку и null у available/sdkVersion", () => {
    expect(CapabilityRowSchema.parse(ok)).toEqual(ok);
    expect(CapabilityRowSchema.parse({ ...ok, available: null, sdkVersion: null })).toEqual({ ...ok, available: null, sdkVersion: null });
  });
  it("отвергает неизвестную поверхность, лишнее поле и пустой node_id", () => {
    expect(CapabilityRowSchema.safeParse({ ...ok, surface: "B99" }).success).toBe(false);
    expect(CapabilityRowSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(CapabilityRowSchema.safeParse({ ...ok, nodeId: "" }).success).toBe(false);
  });
});

describe("владельцы непроверяемых зондом поверхностей (R-10, карточка P3C-05)", () => {
  it("за B10 отвечает P3C-04, за B17 — P3C-08", () => {
    expect(NOT_PROBED_OWNERS).toEqual({ B10: "P3C-04", B17: "P3C-08" });
  });
  it("строка null у этих поверхностей не блокирует функции (неизвестное — не отсутствие)", () => {
    expect(blockedFeatures(rows({ B10: null, B17: null }))).toEqual([]);
  });
});
