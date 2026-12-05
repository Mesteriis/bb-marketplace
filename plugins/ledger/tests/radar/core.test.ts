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
  assert.deepEqual(actionsFor({ status: "repealed_or_replaced", provisional: false }, "code", "verified"), ["needs_code_change", "dismiss", "snooze"]);
  // The versions made from the finding: one version, a final one after convalidación, the end after a repeal.
  assert.deepEqual(actionsFor({ status: "in_force", provisional: false }, "versioned", "rule_created", ["created"]), ["dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "in_force", provisional: true }, "versioned", "rule_created", ["provisional"]), ["dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "in_force", provisional: false }, "versioned", "verified", ["provisional"]),
    ["finalize_rule_version", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "in_force", provisional: false }, "versioned", "rule_created", ["provisional", "final"]), ["dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "repealed_or_replaced", provisional: false }, "versioned", "verified", ["created"]),
    ["end_rule_version", "dismiss", "snooze"]);
  assert.deepEqual(actionsFor({ status: "repealed_or_replaced", provisional: false }, "versioned", "verified"), ["needs_code_change", "dismiss", "snooze"]);
  // A rule not coded in the calculations: the radar only informs.
  assert.deepEqual(actionsFor({ status: "in_force", provisional: false }, "info", "verified"), ["acknowledge", "dismiss", "snooze"]);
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
  assert.equal(allowedSourceUrl("https://www.boe.es:8443/x", radarDomains), false);
  assert.equal(allowedSourceUrl("https://www.boe.es:443/x", radarDomains), true);
  assert.equal(fingerprintOf({ url: "https://www.boe.es/diario_boe/txt.php?id=boe-a-2027-00001" }), "boe:boe-a-2027-00001");
  assert.equal(fingerprintOf({ url: "https://www.congreso.es/public_oficiales/L15/CONG/BOCG/A/BOCG-15-A-1-1.PDF" }), "bocg:bocg-15-a-1-1");
  assert.equal(fingerprintOf({ url: "https://portaldogc.gencat.cat/utilsEADOP/PDF/9000/1.pdf?documentId=1023456" }), "dogc:dogc-1023456");
  assert.equal(fingerprintOf({ url: "https://eur-lex.europa.eu/legal-content/ES/TXT/?uri=CELEX:32006L0112" }), "celex:celex:32006l0112");
  assert.equal(fingerprintOf({ url: "https://SEDE.agenciatributaria.gob.es:443/Sede/x.html?utm_source=a#top" }),
    "url:https://sede.agenciatributaria.gob.es/Sede/x.html");
});

test("одна ссылка BOE с тремя вариантами слов агента — одна находка; corrección de errores со своим идентификатором — связанная публикация", () => {
  const variants = [
    submitted({ sources: [boeSource] }),
    submitted({ title: "То же другими словами", sources: [{ ...boeSource, authority: "Boletín Oficial del Estado" }] }),
    submitted({ title: "С суффиксом", sources: [{ ...boeSource, publicationId: "BOE-A-2027-00001-corr" }] }),
  ];
  const once = screenFindings(variants, [], [], radarDomains);
  assert.deepEqual([once.accepted.length, once.duplicates], [1, [1, 2]]);
  const against = screenFindings(variants.slice(1), [known({ fingerprints: ["boe:boe-a-2027-00001"], legal: { status: "in_force", provisional: false } })],
    [], radarDomains);
  assert.deepEqual([against.accepted.length, against.duplicates], [0, [0, 1]]);
  const correction = { ...boeSource, url: "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-00077", publicationId: "BOE-A-2027-00077",
    quote: "Corrección de errores: donde dice 600 debe decir 650." };
  const related = screenFindings([submitted({ title: "Corrección de errores", sources: [correction], continues: "boe:boe-a-2027-00001" })],
    [known({ fingerprints: ["boe:boe-a-2027-00001"], legal: { status: "in_force", provisional: false } })], [], radarDomains);
  assert.deepEqual(related.accepted.map(row => [row.findingId, row.relation, row.fingerprints]), [["f1", "related", ["boe:boe-a-2027-00077"]]]);
});

const known = (over: Partial<KnownFinding> = {}): KnownFinding => ({ id: "f1", fingerprints: ["bocg:bocg-15-a-1-1"],
  legal: { status: "bill", provisional: false }, ...over });

test("приём находок: без разрешённого источника — отказ, чужие источники отбрасываются, дубль по отпечатку не сохраняется, переход идёт в ту же находку", () => {
  const result = screenFindings([
    submitted({ title: "Без источника", sources: [{ ...boeSource, url: "https://example.com/news", publicationId: "X-1" }] }),
    submitted({ sources: [boeSource, { ...bocgSource, url: "https://blog.example.org/a" }], continues: "bocg:bocg-15-a-1-1" }),
    submitted({ title: "Тот же законопроект снова", sources: [bocgSource], legal: { status: "bill", since: "2026-11-02", provisional: false } }),
    submitted({ title: "Повтор в пачке", sources: [boeSource], continues: "bocg:bocg-15-a-1-1" }),
    submitted({ title: "Назад", sources: [{ ...boeSource, url: "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-00002" }],
      legal: { status: "bill", since: "2026-11-03", provisional: false } }),
  ], [known(), known({ id: "f2", fingerprints: ["boe:boe-a-2027-00002"], legal: { status: "published", provisional: false } })], [], radarDomains);
  assert.deepEqual(result.accepted.map(row => [row.findingId, row.relation, row.finding.sources.map(source => source.publicationId), row.fingerprints]),
    [["f1", "transition", ["BOE-A-2027-00001"], ["boe:boe-a-2027-00001"]]]);
  assert.deepEqual(result.rejected, [
    { index: 0, title: "Без источника", reason: "Нет источника на разрешённом домене." },
    { index: 4, title: "Назад", reason: "Недопустимый переход статуса: опубликован, ещё не действует → законопроект." },
  ]);
  assert.deepEqual(result.duplicates, [2, 3]);
  assert.deepEqual(result.droppedSources, 1);
});

test("законопроект не несёт суммы влияния", () => {
  const result = screenFindings([submitted({ sources: [bocgSource], legal: { status: "bill", since: "2026-11-02", provisional: false } })],
    [], [], radarDomains);
  assert.equal(result.accepted[0].finding.impact.minor, null);
});

const proposal = (over: Partial<Proposal> = {}): Proposal => ({ id: "p1", runId: "r1", findingId: null, relation: "new", state: "proposed",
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
  // Another official page that is not the finding's publication does not confirm it.
  const elsewhere = applyVerdict(null, proposal(), { ...confirmed, sources: [{ url: "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-00999",
    opened: true, confirms: true, note: "" }] }, radarDomains, "2027-01-12T09:00:00.000Z", "f-new");
  assert.deepEqual([elsewhere.proposal.state, elsewhere.proposal.reason, elsewhere.finding], ["rejected_by_verifier",
    "Проверяющий не открыл первоисточник этой находки на разрешённом домене, который её подтверждает.", null]);
  // The same publication under another link of the publisher confirms it.
  const sameId = applyVerdict(null, proposal(), { ...confirmed, sources: [{ url: "https://www.boe.es/buscar/doc.php?id=BOE-A-2027-00001",
    opened: true, confirms: true, note: "" }] }, radarDomains, "2027-01-12T09:00:00.000Z", "f-new");
  assert.equal(sameId.proposal.state, "verified");
});

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: "f1", kind: "law_change", topic: "depreciation", title: "Порог escaso valor 600 €", summary: "Законопроект поднимает порог.",
  sources: [bocgSource], effect: { scope: "period", from: "2027-01-01", until: null },
  impact: { rules: ["irpf.low-value"], text: "Средства до 600 € списываются сразу.", minor: null },
  fingerprints: ["bocg:bocg-15-a-1-1"],
  legal: { status: "bill", since: "2026-11-02", provisional: false, source: bocgSource.url,
    history: [{ status: "bill", provisional: false, since: "2026-11-02", source: bocgSource.url, at: "2026-11-03T08:00:00.000Z" }] },
  state: "accepted", snoozedUntil: null, versions: [], pushed: null,
  decisions: [{ state: "accepted", at: "2026-11-04T08:00:00.000Z", until: null, versionId: null }],
  version: 2, createdAt: "2026-11-03T08:00:00.000Z", updatedAt: "2026-11-04T08:00:00.000Z", ...over,
});

test("переход статуса той же находки: не дубль, история растёт, находка снова в очереди, решения сохраняются", () => {
  const moved = applyVerdict(finding(), proposal({ findingId: "f1", relation: "transition" }), confirmed, radarDomains, "2027-01-12T09:00:00.000Z", "ignored");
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

const lisConsolidated = { url: "https://www.boe.es/buscar/act.php?id=BOE-A-2014-12328", authority: "BOE", publicationId: "BOE-A-2014-12328",
  publishedOn: "2014-11-28", quote: "Ley 27/2014, del Impuesto sobre Sociedades (texto consolidado)." };
const change = (id: string, title: string, legal: SubmittedFinding["legal"]) => submitted({ title,
  sources: [{ ...boeSource, url: `https://www.boe.es/diario_boe/txt.php?id=${id}`, publicationId: id }, lisConsolidated], legal });

test("консолидированный текст закона — не публикация изменения: три изменения LIS с общей ссылкой act.php — три находки", () => {
  assert.equal(fingerprintOf({ url: lisConsolidated.url }), null);
  assert.equal(fingerprintOf({ url: "https://www.boe.es/boe/dias/2026/12/24/pdfs/BOE-A-2026-24701.pdf" }), "boe:boe-a-2026-24701");
  assert.equal(fingerprintOf({ url: "https://www.boe.es/buscar/doc.php?id=BOE-A-2026-24701" }), "boe:boe-a-2026-24701");
  const result = screenFindings([
    change("BOE-A-2027-00011", "Изменение A", { status: "in_force", since: "2027-01-01", provisional: false }),
    change("BOE-A-2027-00012", "Изменение B", { status: "repealed_or_replaced", since: "2027-02-01", provisional: false }),
    change("BOE-A-2027-00013", "Изменение C", { status: "in_force", since: "2027-03-01", provisional: false }),
  ], [known({ id: "fa", fingerprints: ["boe:boe-a-2027-00011"], legal: { status: "in_force", provisional: false } })], [], radarDomains);
  // A is the known one (a duplicate); B and C are their own changes, the shared consolidated link joins nothing.
  assert.deepEqual(result.duplicates, [0]);
  assert.deepEqual(result.accepted.map(row => [row.finding.title, row.findingId, row.relation, row.fingerprints, row.finding.sources.length]), [
    ["Изменение B", null, "new", ["boe:boe-a-2027-00012"], 2], ["Изменение C", null, "new", ["boe:boe-a-2027-00013"], 2]]);
  // Only the consolidated text: no publication of the change.
  const only = screenFindings([submitted({ title: "Только act.php", sources: [lisConsolidated] }),
    submitted({ title: "Законопроект по act.php", sources: [lisConsolidated], legal: { status: "bill", since: "2026-11-02", provisional: false } })],
  [], [], radarDomains);
  assert.deepEqual(only.rejected, [
    { index: 0, title: "Только act.php", reason: "Нужна публикация изменения, а не консолидированный текст закона." },
    { index: 1, title: "Законопроект по act.php", reason: "Нужна публикация изменения, а не консолидированный текст закона." }]);
  // A bill rests on the parliament's document.
  assert.deepEqual(screenFindings([submitted({ sources: [bocgSource, lisConsolidated], legal: { status: "bill", since: "2026-11-02", provisional: false } })],
    [], [], radarDomains).accepted[0].fingerprints, ["bocg:bocg-15-a-1-1"]);
});

test("неразбираемая ссылка — отклонённый источник, а не сбой: остальные находки пачки принимаются", () => {
  assert.equal(allowedSourceUrl("https://www.boe.es/x%E0%A4%A", radarDomains), false);
  assert.equal(fingerprintOf({ url: "https://www.boe.es/x%E0%A4%A" }), null);
  const result = screenFindings([submitted({ title: "Кривая", sources: [{ ...boeSource, url: "https://www.boe.es/x%E0%A4%A" }] }), submitted()],
    [], [], radarDomains);
  assert.deepEqual([result.rejected.map(row => row.title), result.accepted.map(row => row.finding.title)], [["Кривая"], ["Порог escaso valor 600 €"]]);
  const ruled = applyVerdict(null, proposal(), { ...confirmed, sources: [{ url: "https://www.boe.es/x%E0%A4%A", opened: true, confirms: true, note: "" }] },
    radarDomains, "2027-01-12T09:00:00.000Z", "f-new");
  assert.equal(ruled.proposal.state, "rejected_by_verifier");
});

test("страница без идентификатора: один отпечаток для www и без, завершающего / и порядка параметров", () => {
  const prints = ["https://www.agenciatributaria.gob.es/AEAT/irpf.html?b=2&a=1", "https://agenciatributaria.gob.es/AEAT/irpf.html/?a=1&b=2#x",
    "https://WWW.AgenciaTributaria.gob.es/AEAT/irpf.html?utm_source=x&a=1&b=2"].map(url => fingerprintOf({ url }));
  assert.deepEqual(prints, Array(3).fill("url:https://agenciatributaria.gob.es/AEAT/irpf.html?a=1&b=2"));
});

test("версия, убранная владельцем, не держит находку: снова «Создать версию», окончание — только по действующим", () => {
  const removed = [{ rule: "irpf.low-value", versionId: "v-1", role: "created" as const, at: "2027-01-12T09:00:00.000Z", ended: null }];
  const inForce = finding({ legal: { ...finding().legal, status: "in_force" }, state: "rule_created", versions: removed });
  assert.deepEqual(ownerView(inForce, "versioned", "2027-01-31", []).actions, ["create_rule_version", "dismiss", "snooze"]);
  const repealed = finding({ legal: { ...finding().legal, status: "repealed_or_replaced" }, versions: removed });
  assert.deepEqual(ownerView(repealed, "versioned", "2027-01-31", []).actions, ["needs_code_change", "dismiss", "snooze"]);
  assert.deepEqual(ownerView(repealed, "versioned", "2027-01-31").actions, ["end_rule_version", "dismiss", "snooze"]);
});

test("источник юридического статуса — первая публикация изменения, не консолидированный текст", () => {
  const convalidation = { ...boeSource, url: "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2027-90020", publicationId: "BOE-A-2027-90020" };
  const created = applyVerdict(null, proposal({ fingerprints: ["boe:boe-a-2027-90020"], finding: submitted({ sources: [lisConsolidated, convalidation] }) }),
    { ...confirmed, sources: [{ url: convalidation.url, opened: true, confirms: true, note: "" }] }, radarDomains, "2027-01-12T09:00:00.000Z", "f-new");
  assert.deepEqual([created.finding?.legal.source, created.finding?.legal.history[0].source], [convalidation.url, convalidation.url]);
});
