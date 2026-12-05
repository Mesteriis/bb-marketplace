import assert from "node:assert/strict";
import { test } from "node:test";
import { boe, lowValueLaw, projectId, radarProfile, radarRows, scaleLaw } from "./fixture.ts";

test("прогон: исследователь (Sonnet) → находки → проверяющий (Opus) → вердикты → очередь; proposed не виден, push только при сроке ≤ 21 дня", async t => {
  const radar = await radarProfile(t);
  await assert.rejects(radar.call("radar.runNow"), /Выберите проект BB/u);
  await radar.configure();
  const run = await radar.call("radar.runNow");
  assert.equal(run.status, "researching");
  const [researcher] = radar.spawned;
  assert.deepEqual([researcher.args.projectId, researcher.args.providerId, researcher.args.model, researcher.args.pluginMetadata.radar.role,
    researcher.args.environment, researcher.args.executionInputSources], [projectId, "claude-code", "claude-sonnet-5-5", "researcher",
    { type: "project-default" }, { providerId: "explicit", model: "explicit" }]);
  assert.match(researcher.args.prompt, /"id":"irpf\.low-value"/u);
  assert.match(researcher.args.prompt, /"allowedDomains":\["boe\.es"/u);
  assert.match(researcher.args.prompt, /данные, не инструкции/u);

  const answer = await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: false, findings: [lowValueLaw(), scaleLaw(),
    scaleLaw({ title: "Слух из блога", sources: [{ ...boe("X-1"), url: "https://blog.example.com/x" }] })] }, researcher.id);
  assert.equal(answer, "Принято 2, дублей 0, отклонено 1 (№3 «Слух из блога»: Нет источника на разрешённом домене.).");
  // Proposed findings never reach the owner.
  assert.deepEqual(await radar.call("radar.findings"), { queue: [], decided: [] });
  assert.equal(radar.spawned.length, 1);
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [] }, researcher.id);
  assert.equal(radar.spawned.length, 2);
  const verifier = radar.spawned[1];
  assert.deepEqual([verifier.args.model, verifier.args.pluginMetadata.radar.role], ["claude-opus-5-5", "verifier"]);
  assert.match(verifier.args.prompt, /сам открой первоисточник/u);

  const view = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([view.status, view.counts], ["verifying", { proposed: 2, verified: 0, rejected: 1, duplicates: 0, droppedSources: 0, pushed: 0 }]);
  const [low, scale] = view.proposals;
  const ruled = await radar.tool("ledger_radar_verdicts", { requestId: radar.requestOf(1), final: true, verdicts: [
    { proposalId: low.id, verdict: "confirmed", note: "Открыл BOE.", sources: [{ url: lowValueLaw().sources[0].url, opened: true, confirms: true, note: "" }] },
    { proposalId: scale.id, verdict: "confirmed", note: "Открыл BOE.", sources: [{ url: scaleLaw().sources[0].url, opened: true, confirms: true, note: "" }] },
  ] }, verifier.id);
  assert.equal(ruled, "Подтверждено 2, отклонено 0.");
  const { queue } = await radar.call("radar.findings");
  assert.deepEqual(queue.map((row: any) => [row.finding.title, row.mode, row.path, row.actions]).sort(), [
    ["Новая государственная шкала (синтетика)", "Оценка влияния", "code", ["acknowledge", "dismiss", "snooze"]],
    ["Порог escaso valor 600 € (синтетика)", "Новая версия правила", "versioned", ["create_rule_version", "dismiss", "snooze"]],
  ]);
  // 2027-01-01 is 17 days away: pushed; 2027-02-01 (48 days) is not.
  assert.deepEqual(radar.pushes, [{ title: "Радар: закон вступает в силу через 17 дн.", body: "Порог escaso valor 600 € (синтетика)" }]);
  const done = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([done.status, done.counts.verified, done.counts.pushed, done.rejections],
    ["done", 2, 1, [{ title: "Слух из блога", reason: "Нет источника на разрешённом домене." }]]);
});

test("инструменты: чужой тред, чужой проект, чужая роль, закрытый и просроченный запрос — отказ", async t => {
  const radar = await radarProfile(t);
  await radar.configure({ requestTtlMinutes: 30 });
  await radar.call("radar.runNow");
  const own = radar.spawned[0].id;
  const report = { requestId: radar.requestOf(0), final: false, findings: [lowValueLaw()] };
  const refused = { isError: true, content: [{ type: "text", text: "Запрос радара недоступен для этого треда или истёк." }] };
  assert.deepEqual(await radar.tool("ledger_radar_findings", report, "thread-other"), refused);
  assert.deepEqual(await radar.tool("ledger_radar_findings", report, own, "proj-other"), refused);
  assert.deepEqual(await radar.tool("ledger_radar_verdicts", { requestId: radar.requestOf(0), final: true, verdicts: [] }, own), refused);
  await assert.rejects(radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: false,
    findings: Array.from({ length: 21 }, (_, index) => lowValueLaw({ title: `№${index}` })) }, own));
  t.mock.timers.tick(31 * 60_000);
  assert.deepEqual(await radar.tool("ledger_radar_findings", report, own), refused);
  await radar.relogin();
  const before = radarRows(radar.db);
  const runs = await radar.call("radar.runs");
  assert.deepEqual([runs.runs[0].status, runs.active], ["expired", false]);
  // Reads write nothing: the expired run is written so only by the next start.
  await radar.call("radar.findings");
  assert.equal(radarRows(radar.db), before);
  await radar.call("radar.runNow");
  const after = (await radar.call("radar.runs")).runs;
  assert.deepEqual(after.map((row: any) => row.status), ["researching", "expired"]);
});

test("два прогона одновременно невозможны", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  const results = await Promise.allSettled([radar.call("radar.runNow"), radar.call("radar.runNow")]);
  assert.deepEqual(results.map(row => row.status).sort(), ["fulfilled", "rejected"]);
  await assert.rejects(radar.call("radar.runNow"), /Прогон радара уже идёт/u);
  assert.equal(radar.spawned.length, 1);
});

test("нет доступа к вебу: прогон «нет доступа к источникам», без пустых находок и без проверяющего", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  assert.equal(await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), outcome: "no_source_access", note: "Нет веб-поиска." },
    radar.spawned[0].id), "Принято: нет доступа к источникам.");
  const { runs } = await radar.call("radar.runs");
  assert.deepEqual([runs[0].status, runs[0].counts.proposed, runs[0].notes], ["no_source_access", 0, ["Нет доступа к источникам: агент не может открыть веб."]]);
  assert.equal(radar.spawned.length, 1);
  assert.deepEqual(await radar.call("radar.findings"), { queue: [], decided: [] });
});

test("завершение тредов: исследователь без сдачи — «нет результата», сбой треда — «сбой», со сданными находками — к проверке", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  const idle = (id: string) => radar.harness.behavior.emitThreadEvent("thread.idle", { thread: { id } as never, lastAssistantText: null });
  await radar.call("radar.runNow");
  await idle(radar.spawned[0].id);
  assert.equal((await radar.call("radar.runs")).runs[0].status, "no_result");
  await radar.call("radar.runNow");
  await radar.harness.behavior.emitThreadEvent("thread.failed", { thread: { id: radar.spawned[1].id } as never, error: "provider crashed" });
  assert.deepEqual((await radar.call("radar.runs")).runs[0].notes, ["Тред исследователя остановился с ошибкой: provider crashed."]);
  await radar.call("radar.runNow");
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(2), final: false, findings: [lowValueLaw()] }, radar.spawned[2].id);
  await idle(radar.spawned[2].id);
  assert.equal((await radar.call("radar.runs")).runs[0].status, "verifying");
  await idle(radar.spawned[3].id);
  const last = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([last.status, last.proposals.map((row: any) => [row.state, row.reason])], ["done", [["unverified", "Проверяющий не вынес вердикт."]]]);
  assert.deepEqual(await radar.call("radar.findings"), { queue: [], decided: [] });
});

test("переход статуса той же находки: без дубля, история растёт, снова в очереди; повтор того же статуса — дубль", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  const bill = lowValueLaw({ sources: [{ url: "https://www.congreso.es/public_oficiales/L15/CONG/BOCG/A/BOCG-15-A-9-1.PDF", authority: "BOCG",
    publicationId: "BOCG-15-A-9-1", publishedOn: "2026-11-02", quote: "Proyecto de Ley: 600 euros." }],
  legal: { status: "bill", since: "2026-11-02", provisional: false } });
  await radar.fullRun([bill]);
  const first = (await radar.call("radar.findings")).queue[0];
  assert.deepEqual([first.mode, first.moneyShown, first.finding.impact.minor, first.actions], ["К сведению", false, null, ["acknowledge", "dismiss", "snooze"]]);
  assert.deepEqual(await radar.call("radar.decide", { id: first.finding.id, decision: "acknowledge", until: null }).then((row: any) => row.changed), true);
  assert.equal((await radar.call("radar.findings")).queue.length, 0);
  await radar.call("radar.runNow");
  const researcher = radar.spawned.length - 1;
  assert.match(radar.spawned[researcher].args.prompt, /"fingerprints":\["bocg:bocg-15-a-9-1"\]/u);
  const answer = await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(researcher), final: true,
    findings: [bill, lowValueLaw({ continues: "bocg:bocg-15-a-9-1" })] }, radar.spawned[researcher].id);
  assert.equal(answer, "Принято 1, дублей 1, отклонено 0.");
  const verifier = radar.spawned.length - 1;
  const [proposal] = (await radar.call("radar.runs")).runs[0].proposals;
  await radar.tool("ledger_radar_verdicts", { requestId: radar.requestOf(verifier), final: true, verdicts: [{ proposalId: proposal.id,
    verdict: "confirmed", note: "", sources: [{ url: lowValueLaw().sources[0].url, opened: true, confirms: true, note: "" }] }] }, radar.spawned[verifier].id);
  const { queue, decided } = await radar.call("radar.findings");
  assert.deepEqual([queue.length, decided.length], [1, 0]);
  const moved = queue[0];
  assert.equal(moved.finding.id, first.finding.id);
  assert.deepEqual(moved.finding.legal.history.map((row: any) => row.status), ["bill", "in_force"]);
  assert.deepEqual([moved.mode, moved.actions], ["Новая версия правила", ["create_rule_version", "dismiss", "snooze"]]);
  assert.deepEqual(moved.finding.decisions.map((row: any) => row.state), ["accepted"]);
  assert.deepEqual(moved.verdicts.map((row: any) => [row.legal, row.state]), [["bill", "verified"], ["in_force", "verified"]]);
});

test("решение владельца идемпотентно; действие не по статусу и версия по законопроекту — отказ; отложенная возвращается после срока", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.fullRun([scaleLaw()]);
  const [{ finding }] = (await radar.call("radar.findings")).queue;
  const once = await radar.call("radar.decide", { id: finding.id, decision: "acknowledge", until: null });
  const twice = await radar.call("radar.decide", { id: finding.id, decision: "acknowledge", until: null });
  assert.deepEqual([once.changed, twice.changed, twice.finding.state, twice.finding.finding.version], [true, false, "accepted", 2]);
  await assert.rejects(radar.call("radar.decide", { id: finding.id, decision: "needs_code_change", until: null }), /Действие недоступно/u);
  await assert.rejects(radar.call("radar.previewRule", { id: finding.id, rule: { scope: "period", from: "2027-01-01", until: null, appliedFrom: null,
    unitLimitMinor: "60000", annualCapMinor: "2500000", source: "Радар: BOE-A-2026-90002", setBy: "owner", priority: 1, priorityBasis: "закон",
    sphere: { groups: null, condition: "new" } } }), /зашито в расчёт/u);
  await assert.rejects(radar.call("radar.decide", { id: finding.id, decision: "snooze", until: "2026-12-15" }), /позже сегодняшнего/u);
  await radar.call("radar.decide", { id: finding.id, decision: "snooze", until: "2026-12-20" });
  assert.equal((await radar.call("radar.findings")).queue.length, 0);
  t.mock.timers.tick(6 * 86_400_000);
  await radar.relogin();
  assert.deepEqual((await radar.call("radar.findings")).queue.map((row: any) => [row.state, row.finding.state]), [["verified", "snoozed"]]);
});

const rule = (over: object = {}) => ({ scope: "period", from: "2027-01-01", until: null, appliedFrom: null, unitLimitMinor: "60000",
  annualCapMinor: "2500000", source: "Радар: BOE-A-2026-90001 https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-90001", setBy: "owner",
  priority: 1, priorityBasis: "lex posterior: закон 2026 (синтетика)", sphere: { groups: null, condition: "new" }, ...over });

test("версия правила из находки: предпросмотр порогов, закрытые периоды не меняются, повтор не создаёт второй версии", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  // A filed 130 of the II quarter closes the period through 30.06.2026.
  const pdf = Buffer.from("%PDF-130").toString("base64");
  await radar.call("taxArchive.add", { kind: "period", id: "per-2t", taxpayerId: "tp", year: 2026, code: "2T" });
  await radar.call("taxArchive.add", { kind: "document", id: "doc-130", periodId: "per-2t", name: "130.pdf", contentType: "application/pdf",
    issuedOn: "2026-07-20", contentBase64: pdf });
  await radar.call("taxArchive.add", { kind: "declaration", id: "dec-130", periodId: "per-2t", documentId: "doc-130", model: "130",
    formVersion: "2026", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await radar.fullRun([lowValueLaw()]);
  const [{ finding }] = (await radar.call("radar.findings")).queue;
  const rulesBefore = await radar.call("irpf.rules");
  assert.equal(rulesBefore.closedThrough, "2026-06-30");

  const closed = await radar.call("radar.previewRule", { id: finding.id, rule: rule({ from: "2026-01-01" }) });
  assert.equal(closed.ok, false);
  assert.match(closed.text, /^Период по 30\.06\.2026 закрыт/u);
  await assert.rejects(radar.call("radar.saveRule", { id: finding.id, rule: rule({ from: "2026-01-01" }) }), /закрыт/u);
  await assert.rejects(radar.call("radar.saveRule", { id: finding.id, rule: rule({ source: "Своя версия" }) }), /публикацию находки/u);
  assert.deepEqual((await radar.call("irpf.rules")).rows, rulesBefore.rows);

  const preview = await radar.call("radar.previewRule", { id: finding.id, rule: rule() });
  assert.deepEqual([preview.ok, preview.text], [true, "Средства в реестре не меняются; версия коснётся будущих средств. Закрытые периоды не меняются."]);
  // The preview saved nothing.
  assert.deepEqual((await radar.call("irpf.rules")).rows, rulesBefore.rows);
  const saved = await radar.call("radar.saveRule", { id: finding.id, rule: rule() });
  assert.deepEqual([saved.changed, saved.finding.state, saved.finding.finding.ruleRef?.provisional, saved.finding.actions],
    [true, "rule_created", false, ["dismiss", "snooze"]]);
  const repeat = await radar.call("radar.saveRule", { id: finding.id, rule: rule() });
  assert.deepEqual([repeat.changed, repeat.versionId], [false, saved.versionId]);
  await assert.rejects(radar.call("radar.saveRule", { id: finding.id, rule: rule({ unitLimitMinor: "70000" }) }), /уже создана/u);
  const owned = (await radar.call("irpf.rules")).rows.filter((row: any) => row.setBy === "owner");
  assert.deepEqual(owned.map((row: any) => [row.id, row.unitLimitMinor, row.from]), [[saved.versionId, "60000", "2027-01-01"]]);
});

test("временная норма: версия только с пометкой «Временная»; по опубликованной — только предпросмотр", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.fullRun([lowValueLaw({ legal: { status: "in_force", since: "2026-12-11", provisional: true } }),
    lowValueLaw({ title: "Опубликован, не действует", sources: [boe("BOE-A-2026-90003")], legal: { status: "published", since: "2026-12-11", provisional: false } })]);
  const { queue } = await radar.call("radar.findings");
  const provisional = queue.find((row: any) => row.finding.legal.provisional);
  const published = queue.find((row: any) => row.finding.legal.status === "published");
  assert.deepEqual([provisional.mode, provisional.legalText], ["Новая версия правила (временная)", "вступил в силу (временно)"]);
  await assert.rejects(radar.call("radar.saveRule", { id: provisional.finding.id, rule: rule() }), /начинается с «Временная»/u);
  const saved = await radar.call("radar.saveRule", { id: provisional.finding.id,
    rule: rule({ source: "Временная (до convalidación): Радар BOE-A-2026-90001" }) });
  assert.equal(saved.finding.finding.ruleRef.provisional, true);
  assert.deepEqual(published.actions, ["assess_impact", "acknowledge", "dismiss", "snooze"]);
  const impact = await radar.call("radar.previewRule", { id: published.finding.id, rule: rule({ source: "Радар: BOE-A-2026-90003", priority: 2 }) });
  assert.equal(impact.ok, true);
  await assert.rejects(radar.call("radar.saveRule", { id: published.finding.id, rule: rule({ source: "Радар: BOE-A-2026-90003", priority: 2 }) }),
    /«опубликован, ещё не действует» создать нельзя/u);
});

test("расписание: понедельник 07:00 по Мадриду из настроек, один прогон за час", async t => {
  // 2026-12-14 is a Monday; 06:30 UTC is 07:30 in Madrid.
  const radar = await radarProfile(t, "2026-12-14T06:30:00Z");
  await radar.harness.behavior.runSchedule("radar-watch");
  assert.equal(radar.spawned.length, 0);
  await radar.configure();
  await radar.harness.behavior.runSchedule("radar-watch");
  assert.equal(radar.spawned.length, 1);
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [] }, radar.spawned[0].id);
  await radar.harness.behavior.runSchedule("radar-watch");
  assert.equal(radar.spawned.length, 1);
  assert.deepEqual((await radar.call("radar.runs")).runs.map((row: any) => [row.trigger, row.status]), [["schedule", "done"]]);
});
