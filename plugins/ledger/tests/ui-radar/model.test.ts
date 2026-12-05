import assert from "node:assert/strict";
import { test } from "node:test";
import type { Finding } from "../../src/core/radar/model.ts";
import { effectText, radarSummaryLine, ruleDraft, runLine, unbroken } from "../../src/ui/radar/model.ts";

const source = { url: "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-90001", authority: "BOE", publicationId: "BOE-A-2026-90001",
  publishedOn: "2026-12-10", quote: "600 euros." };
const finding = (over: Partial<Finding> = {}): Finding => ({
  id: "f1", kind: "law_change", topic: "depreciation", title: "Порог 600 €", summary: "Порог поднимается.", sources: [source],
  effect: { scope: "period", from: "2027-01-01", until: null }, impact: { rules: ["irpf.low-value"], text: "—", minor: "6000" },
  fingerprints: ["boe:boe-a-2026-90001"],
  legal: { status: "in_force", since: "2026-12-11", provisional: false, source: source.url,
    history: [{ status: "in_force", provisional: false, since: "2026-12-11", source: source.url, at: "2026-12-15T10:00:00.000Z" }] },
  state: "verified", snoozedUntil: null, versions: [], pushed: null, decisions: [], version: 1, createdAt: "2026-12-15T10:00:00.000Z",
  updatedAt: "2026-12-15T10:00:00.000Z", ...over,
});

test("форма версии из находки: период и основание из находки, временная норма помечена, отмена предлагает дату окончания", () => {
  assert.deepEqual(ruleDraft(finding()), { scope: "period", from: null, until: null, fromYear: "2027", untilYear: "",
    source: "Радар: BOE-A-2026-90001 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-90001", basis: "lex posterior: BOE-A-2026-90001" });
  assert.equal(ruleDraft(finding({ legal: { ...finding().legal, provisional: true } })).source,
    "Временная (до convalidación): Радар: BOE-A-2026-90001 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-90001");
  assert.deepEqual(ruleDraft(finding({ effect: { scope: "date", from: "2027-03-01", until: null },
    legal: { ...finding().legal, status: "repealed_or_replaced", since: "2027-03-01" } })), { scope: "date", from: null, until: "2027-02-28",
    fromYear: "", untilYear: "", source: "Радар: BOE-A-2026-90001 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-90001",
    basis: "lex posterior: BOE-A-2026-90001" });
  assert.deepEqual(ruleDraft(finding({ effect: { scope: "period", from: "2028-01-01", until: null },
    legal: { ...finding().legal, status: "repealed_or_replaced", since: "2027-12-20" } })).untilYear, "2027");
});

test("тексты: действие нормы и строка прогона", () => {
  assert.equal(effectText({ scope: "period", from: "2027-01-01", until: null }), "с налогового периода 2027");
  assert.equal(effectText({ scope: "period", from: "2027-01-01", until: "2027-12-31" }), "налоговый период 2027");
  assert.equal(effectText({ scope: "date", from: "2027-02-01", until: "2027-06-30" }), "с 01.02.2027 по 30.06.2027");
  assert.equal(runLine({ startedAt: "2026-12-14T06:00:00.000Z", trigger: "schedule", status: "done",
    counts: { proposed: 3, verified: 2, rejected: 1, duplicates: 0, droppedSources: 0, pushed: 1 } }),
  "14.12.2026 07:00 · по расписанию · готово · предложено 3, подтверждено 2, отклонено 1");
});

test("суммы не переносятся внутри числа", () => {
  assert.equal(unbroken("60 000 € — 22,5 %; 300 000 € — 24,5 %"), "60\u00a0000\u00a0€ — 22,5\u00a0%; 300\u00a0000\u00a0€ — 24,5\u00a0%");
});

test("окончательная версия: суммы временной, приоритет на единицу выше, источник — публикация convalidación", async () => {
  const { finalDraft } = await import("../../src/ui/radar/model.ts");
  const convalidation = { ...source, url: "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-90020", publicationId: "BOE-A-2027-90020" };
  const confirmed = finding({ sources: [source, convalidation], legal: { ...finding().legal, source: convalidation.url } });
  assert.deepEqual(finalDraft(confirmed, { unitLimitMinor: "60000", annualCapMinor: "2500000", priority: 3 }), { scope: "period", from: null,
    until: null, fromYear: "2027", untilYear: "", source: "Радар: BOE-A-2027-90020 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-90020",
    basis: "convalidación: заменяет временную версию; BOE-A-2027-90020", priority: "4", unit: "600,00", cap: "25000,00" });
});

test("черновики версии ссылаются на публикацию изменения, а не на консолидированный текст", async () => {
  const { finalDraft: draftFinal, ruleDraft: draft } = await import("../../src/ui/radar/model.ts");
  const lis = { ...source, url: "https://www.boe.es/buscar/act.php?id=BOE-A-2014-12328", publicationId: "BOE-A-2014-12328" };
  const convalidation = { ...source, url: "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-90020", publicationId: "BOE-A-2027-90020" };
  const confirmed = finding({ sources: [lis, convalidation], legal: { ...finding().legal, source: convalidation.url } });
  assert.equal(draft(confirmed).source, "Радар: BOE-A-2027-90020 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-90020");
  assert.equal(draft(confirmed).basis, "lex posterior: BOE-A-2027-90020");
  assert.equal(draftFinal(confirmed, { unitLimitMinor: "60000", annualCapMinor: "2500000", priority: 1 }).source,
    "Радар: BOE-A-2027-90020 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-90020");
});

test("сводка радара одной строкой — для экрана радара и карточки «Обзора»", () => {
  const header = { runs: [], laws: [{ id: "f1", title: "Закон", legal: "вступил в силу", from: "2027-01-01" }], provisional: [], missed: [],
    opportunities: [{ id: "o1", title: "Стипендия", place: "queue", window: { from: null, until: "2026-10-30" }, match: "met" },
      { id: "o2", title: "Аренда", place: "in_progress", window: { from: null, until: null }, match: "unknown" }],
    deadlines: [{ id: "o1", title: "Стипендия", on: "2026-10-30", what: "filing" }] } as never;
  assert.equal(radarSummaryLine(header), "законы в очереди 1 · возможности в очереди 1, в работе 1 · ближайший срок 30.10.2026");
});
