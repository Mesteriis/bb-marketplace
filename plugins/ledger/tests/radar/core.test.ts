import assert from "node:assert/strict";
import { test } from "node:test";
import { actionsFor, canTransition, modeOf } from "../../src/core/radar/status.ts";
import { allowedSourceUrl, fingerprintOf, radarDomains } from "../../src/core/radar/sources.ts";
import { screenFindings, type KnownFinding } from "../../src/core/radar/intake.ts";
import { applyVerdict } from "../../src/core/radar/verify.ts";
import { daysUntil, urgentPush, watchDue } from "../../src/core/radar/schedule.ts";
import type { Finding, Proposal, SubmittedFinding } from "../../src/core/radar/model.ts";
import { ownerView } from "../../src/core/radar/view.ts";

// Synthetic norms: identifiers look like the real ones, but nothing here quotes a real publication.
const boeSource = { url: "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-00001", authority: "BOE", publicationId: "BOE-A-2027-00001",
  publishedOn: "2027-01-10", quote: "Se eleva el importe a 600 euros." };
const bocgSource = { url: "https://www.congreso.es/public_oficiales/L15/CONG/BOCG/A/BOCG-15-A-1-1.PDF", authority: "BOCG",
  publicationId: "BOCG-15-A-1-1", publishedOn: "2026-11-02", quote: "Proyecto de Ley: se eleva el importe a 600 euros." };

const submitted = (over: Partial<SubmittedFinding> = {}): SubmittedFinding => ({
  topic: "depreciation", title: "Порог escaso valor 600 €", summary: "Порог списания за единицу поднимается до 600 €.",
  sources: [boeSource], effect: { scope: "period", from: "2027-01-01", until: null },
  impact: { rules: ["irpf.low-value"], text: "Средства до 600 € списываются сразу.", minor: "6000" },
  legal: { status: "in_force", since: "2027-01-11", provisional: false }, continues: null, ...over,
});

test("действия по юридическому статусу: законопроект — к сведению без суммы, опубликован — оценка без версии, в силе — версия или правка кода, отменён — окончание версии", () => {
  assert.deepEqual(actionsFor({ status: "bill", provisional: false }, "versioned", "verified"), ["acknowledge", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "approved_unpublished", provisional: false }, "versioned", "verified"), ["acknowledge", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "published", provisional: false }, "versioned", "verified"), ["assess_impact", "acknowledge", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "published", provisional: false }, "code", "verified"), ["acknowledge", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "in_force", provisional: false }, "versioned", "verified"), ["create_rule_version", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "in_force", provisional: true }, "versioned", "verified"), ["create_rule_version", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "in_force", provisional: false }, "code", "verified"), ["needs_code_change", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "repealed_or_replaced", provisional: false }, "versioned", "verified"), ["end_rule_version", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "repealed_or_replaced", provisional: false }, "code", "verified"), ["needs_code_change", "dismiss", "snooze"]);
  // A version once created is not created again from the same finding.
  assert.deepEqual(actionsFor({ status: "in_force", provisional: false }, "versioned", "rule_created"), ["dismiss", "snooze"]);
  assert.deepEqual([modeOf({ status: "bill", provisional: false }), modeOf({ status: "approved_unpublished", provisional: false }),
    modeOf({ status: "published", provisional: false }), modeOf({ status: "in_force", provisional: true }),
    modeOf({ status: "repealed_or_replaced", provisional: false })],
  ["К сведению", "Наблюдение", "Оценка влияния", "Новая версия правила (временная)", "Прекращение версии"]);
});

test("переходы статуса: вперёд с пропусками, назад нельзя, convalidación снимает «временную»", () => {
  assert.equal(canTransition({ status: "bill", provisional: false }, { status: "in_force", provisional: false }), true);
  assert.equal(canTransition({ status: "published", provisional: false }, { status: "approved_unpublished", provisional: false }), false);
  assert.equal(canTransition({ status: "in_force", provisional: true }, { status: "in_force", provisional: false }), true);
  assert.equal(canTransition({ status: "in_force", provisional: false }, { status: "in_force", provisional: true }), false);
  assert.equal(canTransition({ status: "in_force", provisional: false }, { status: "in_force", provisional: false }), false);
  assert.equal(canTransition({ status: "in_force", provisional: true }, { status: "repealed_or_replaced", provisional: false }), true);
});

test("разрешённые источники: только https и домены списка или их поддомены", () => {
  assert.equal(allowedSourceUrl("https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-00001", radarDomains), true);
  assert.equal(allowedSourceUrl("https://sede.agenciatributaria.gob.es/Sede/x.html", radarDomains), true);
  assert.equal(allowedSourceUrl("http://www.boe.es/x", radarDomains), false);
  assert.equal(allowedSourceUrl("https://boe.es.example.com/x", radarDomains), false);
  assert.equal(allowedSourceUrl("https://notboe.es/x", radarDomains), false);
  assert.equal(allowedSourceUrl("not a url", radarDomains), false);
  assert.equal(fingerprintOf({ authority: " BOE ", publicationId: "boe-a-2027-00001" }), "boe:boe-a-2027-00001");
});

const known = (over: Partial<KnownFinding> = {}): KnownFinding => ({ id: "f1", fingerprints: ["bocg:bocg-15-a-1-1"],
  legal: { status: "bill", provisional: false }, ...over });

test("приём находок: без разрешённого источника — отказ, чужие источники отбрасываются, дубль по отпечатку не сохраняется, переход идёт в ту же находку", () => {
  const result = screenFindings([
    submitted({ title: "Без источника", sources: [{ ...boeSource, url: "https://example.com/news", publicationId: "X-1" }] }),
    submitted({ sources: [boeSource, { ...bocgSource, url: "https://blog.example.org/a" }], continues: "bocg:bocg-15-a-1-1" }),
    submitted({ title: "Тот же законопроект снова", sources: [bocgSource], legal: { status: "bill", since: "2026-11-02", provisional: false } }),
    submitted({ title: "Повтор в пачке", sources: [boeSource], continues: "bocg:bocg-15-a-1-1" }),
    submitted({ title: "Назад", sources: [{ ...bocgSource, publicationId: "BOCG-15-A-1-2" }], continues: "bocg:bocg-15-a-1-1",
      legal: { status: "bill", since: "2026-11-03", provisional: false } }),
  ], [known()], [], radarDomains);
  assert.deepEqual(result.accepted.map(row => [row.findingId, row.finding.sources.map(source => source.publicationId), row.fingerprints]),
    [["f1", ["BOE-A-2027-00001"], ["boe:boe-a-2027-00001"]]]);
  assert.deepEqual(result.rejected, [
    { index: 0, title: "Без источника", reason: "Нет источника на разрешённом домене." },
    { index: 4, title: "Назад", reason: "Недопустимый переход статуса: законопроект → законопроект." },
  ]);
  assert.deepEqual(result.duplicates, [2, 3]);
  assert.deepEqual(result.droppedSources, 1);
});

test("законопроект не несёт суммы влияния", () => {
  const result = screenFindings([submitted({ sources: [bocgSource], legal: { status: "bill", since: "2026-11-02", provisional: false } })],
    [], [], radarDomains);
  assert.equal(result.accepted[0].finding.impact.minor, null);
});

const proposal = (over: Partial<Proposal> = {}): Proposal => ({ id: "p1", runId: "r1", findingId: null, state: "proposed",
  fingerprints: ["boe:boe-a-2027-00001"], finding: submitted(), verdict: null, reason: null, at: "2027-01-12T08:00:00.000Z", ...over });
const confirmed = { proposalId: "p1", verdict: "confirmed" as const, note: "Открыл BOE.",
  sources: [{ url: boeSource.url, opened: true, confirms: true, note: "Текст совпадает." }] };

test("вердикт: подтверждение создаёт находку в очереди; без открытого подтверждающего источника — отклонение", () => {
  const created = applyVerdict(null, proposal(), confirmed, radarDomains, "2027-01-12T09:00:00.000Z", "f-new");
  assert.equal(created.proposal.state, "verified");
  assert.deepEqual([created.finding?.id, created.finding?.state, created.finding?.legal.status, created.finding?.legal.history.length],
    ["f-new", "verified", "in_force", 1]);
  const weak = applyVerdict(null, proposal(), { ...confirmed, sources: [{ url: boeSource.url, opened: false, confirms: true, note: "" }] },
    radarDomains, "2027-01-12T09:00:00.000Z", "f-new");
  assert.deepEqual([weak.proposal.state, weak.finding], ["rejected_by_verifier", null]);
  const rejected = applyVerdict(null, proposal(), { ...confirmed, verdict: "rejected", note: "Нет такой нормы." }, radarDomains, "2027-01-12T09:00:00.000Z", "f-new");
  assert.deepEqual([rejected.proposal.state, rejected.finding], ["rejected_by_verifier", null]);
});

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: "f1", kind: "law_change", topic: "depreciation", title: "Порог escaso valor 600 €", summary: "Законопроект поднимает порог.",
  sources: [bocgSource], effect: { scope: "period", from: "2027-01-01", until: null },
  impact: { rules: ["irpf.low-value"], text: "Средства до 600 € списываются сразу.", minor: null },
  fingerprints: ["bocg:bocg-15-a-1-1"],
  legal: { status: "bill", since: "2026-11-02", provisional: false, source: bocgSource.url,
    history: [{ status: "bill", provisional: false, since: "2026-11-02", source: bocgSource.url, at: "2026-11-03T08:00:00.000Z" }] },
  state: "accepted", snoozedUntil: null, ruleRef: null,
  decisions: [{ state: "accepted", at: "2026-11-04T08:00:00.000Z", until: null, ruleRef: null }],
  version: 2, createdAt: "2026-11-03T08:00:00.000Z", updatedAt: "2026-11-04T08:00:00.000Z", ...over,
});

test("переход статуса той же находки: не дубль, история растёт, находка снова в очереди, решения сохраняются", () => {
  const moved = applyVerdict(finding(), proposal({ findingId: "f1" }), confirmed, radarDomains, "2027-01-12T09:00:00.000Z", "ignored");
  assert.equal(moved.finding?.id, "f1");
  assert.equal(moved.finding?.state, "verified");
  assert.deepEqual(moved.finding?.legal.history.map(row => row.status), ["bill", "in_force"]);
  assert.deepEqual(moved.finding?.fingerprints, ["bocg:bocg-15-a-1-1", "boe:boe-a-2027-00001"]);
  assert.deepEqual(moved.finding?.sources.map(row => row.publicationId), ["BOCG-15-A-1-1", "BOE-A-2027-00001"]);
  assert.equal(moved.finding?.impact.minor, "6000");
  assert.equal(moved.finding?.version, 3);
  assert.deepEqual(moved.finding?.decisions.map(row => row.state), ["accepted"]);
});

test("владелец видит только подтверждённые находки; отложенная возвращается в очередь после срока — без записи", () => {
  const snoozed = finding({ state: "snoozed", snoozedUntil: "2027-02-01" });
  assert.equal(ownerView(snoozed, "versioned", "2027-01-31").queued, false);
  assert.equal(ownerView(snoozed, "versioned", "2027-02-01").queued, true);
  assert.equal(snoozed.state, "snoozed");
  assert.equal(ownerView(finding({ state: "verified" }), "versioned", "2027-01-31").queued, true);
  assert.equal(ownerView(finding(), "versioned", "2027-01-31").moneyShown, false);
});

test("срочность: вступает в силу через 0…21 день — push; 22 дня или уже в силе — нет", () => {
  assert.equal(daysUntil("2027-01-12", "2027-02-02"), 21);
  const law = (status: "published" | "in_force" | "bill", from: string) => finding({ legal: { ...finding().legal, status },
    effect: { scope: "date", from, until: null } });
  assert.equal(urgentPush(law("published", "2027-02-02"), "2027-01-12", 21), true);
  assert.equal(urgentPush(law("published", "2027-02-03"), "2027-01-12", 21), false);
  assert.equal(urgentPush(law("in_force", "2027-01-12"), "2027-01-12", 21), true);
  assert.equal(urgentPush(law("in_force", "2027-01-11"), "2027-01-12", 21), false);
  assert.equal(urgentPush(law("bill", "2027-01-20"), "2027-01-12", 21), false);
});

test("расписание: день недели и час в Europe/Madrid, один прогон за час", () => {
  const settings = { weekday: 1, hour: 7 };
  // 2027-01-11 is a Monday; 06:00 UTC is 07:00 in Madrid (CET).
  assert.equal(watchDue(settings, new Date("2027-01-11T06:00:00Z"), null), true);
  assert.equal(watchDue(settings, new Date("2027-01-11T06:59:00Z"), "2027-01-11T06:00:30.000Z"), false);
  assert.equal(watchDue(settings, new Date("2027-01-11T07:00:00Z"), null), false);
  assert.equal(watchDue(settings, new Date("2027-01-12T06:00:00Z"), null), false);
  // Summer time: 07:00 in Madrid is 05:00 UTC.
  assert.equal(watchDue(settings, new Date("2027-07-05T05:10:00Z"), "2027-06-28T05:00:00.000Z"), true);
});
