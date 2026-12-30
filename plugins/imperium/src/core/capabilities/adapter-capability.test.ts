import { describe, expect, it } from "vitest";
import type { CapabilityRow } from "../ports/index.ts";
import {
  NOT_PROBED_OWNERS, SURFACES, SURFACE_IDS, blockedFeatures, bootModeOf, providerLaunchability,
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

/** Все 29 поверхностей доказаны (`available=1`), если не сказано иное: `false` — absent, `null` — не проверена/сбой зонда. Пары available/detail допустимы по §7. */
function rows(overrides: Readonly<Record<string, boolean | null>> = {}): CapabilityRow[] {
  return IDS_LITERAL.map((surface): CapabilityRow => {
    const available = surface in overrides ? (overrides[surface] as boolean | null) : true;
    return {
      nodeId: "n1", surface, probedAt: 1000, sdkVersion: SDK, available,
      detail: available === true ? "found" : available === false ? "absent" : "not_probed",
    };
  });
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
  it("все поверхности доказаны (available=1): ничего не заблокировано", () => {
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
    B10: [], // не входит в набор требований ни одной функции зонда (карточка P3C-05b, T497)
    B11: [L("federation.ingress", "blocked.http_route_missing"), L("mcp.gateway", "blocked.http_route_missing")],
    B12: [L("ui.rpc", "blocked.rpc_missing")],
    B13: [], // остаются UI и tools
    B14: [L("agent.tools", "blocked.agent_tools_missing")],
    B15: [L("mcp.gateway", "blocked.mcp_gateway_missing")],
    B16: [L("mcp.remote_stdio", "blocked.host_entry_missing")],
    B17: [], // то же: проверяет P3C-08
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
  // T427 D-01: право на действие даёт только available=1; NULL, нет строки и недопустимая строка блокируют с причиной «неизвестно».
  it.each(IDS_LITERAL)("%s: available=NULL (not_probed) блокирует те же функции, причина — blocked.capability_unknown; мутация «NULL не блокирует» краснит тест", (surface) => {
    const expected = (BY_SURFACE[surface] ?? []).map(([feature]) => ({ feature, reasonKey: "blocked.capability_unknown" }));
    expect(blockedFeatures(rows({ [surface]: null }))).toEqual(expected);
  });
  it("сбой зонда (0, probe_failed) у B2 → thread.launch и thread.reconcile заблокированы с blocked.capability_unknown, не с «нет чтения тредов»", () => {
    const r = rows().map((x) => (x.surface === "B2" ? { ...x, available: false, detail: "probe_failed" as const } : x));
    expect(blockedFeatures(r)).toEqual([
      { feature: "thread.launch", reasonKey: "blocked.capability_unknown" },
      { feature: "thread.reconcile", reasonKey: "blocked.capability_unknown" },
    ]);
  });
  it("строки нет вовсе → функция заблокирована с blocked.capability_unknown (fail-closed)", () => {
    expect(blockedFeatures(rows().filter((r) => r.surface !== "B15"))).toEqual([{ feature: "mcp.gateway", reasonKey: "blocked.capability_unknown" }]);
  });
  it("недопустимая строка (available=1 при not_probed, available не логическое) → blocked.capability_unknown", () => {
    const r = rows().map((x) => (x.surface === "B15" ? { ...x, detail: "not_probed" as const } : x.surface === "B4" ? ({ ...x, available: 1 } as never) : x));
    expect(blockedFeatures(r)).toEqual([
      { feature: "thread.messaging", reasonKey: "blocked.capability_unknown" },
      { feature: "mcp.gateway", reasonKey: "blocked.capability_unknown" },
    ]);
  });
  it("причина — у первой не доказанной поверхности правила: B15 доказана, B11 неизвестна → mcp.gateway называет B11 (capability_unknown)", () => {
    expect(blockedFeatures(rows({ B11: null }))).toEqual([
      { feature: "federation.ingress", reasonKey: "blocked.capability_unknown" },
      { feature: "mcp.gateway", reasonKey: "blocked.capability_unknown" },
    ]);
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

describe("владельцы непроверяемых зондом поверхностей (R-10, карточка P3C-05)", () => {
  it("за B10 отвечает P3C-04, за B17 — P3C-08", () => {
    expect(NOT_PROBED_OWNERS).toEqual({ B10: "P3C-04", B17: "P3C-08" });
  });
  it("T497: B10 {NULL, not_probed} и B17 {NULL, not_probed} не блокируют ничего: ни одна функция зонда их не требует", () => {
    expect(blockedFeatures(rows({ B10: null, B17: null }))).toEqual([]);
    expect(blockedFeatures(rows().filter((r) => r.surface !== "B10" && r.surface !== "B17"))).toEqual([]);
  });
  it("T497: U3 без строки → функция UI заблокирована capability_unknown; после отчёта клиента {1, client_reported} — снята", () => {
    const without = rows().filter((r) => r.surface !== "U3");
    expect(blockedFeatures(without)).toEqual([{ feature: "ui.thread_chat", reasonKey: "blocked.capability_unknown" }]);
    const reported = [...without, { nodeId: "n1", surface: "U3", available: true, detail: "client_reported" as const, probedAt: 2000, sdkVersion: null }];
    expect(blockedFeatures(reported)).toEqual([]);
  });
});
