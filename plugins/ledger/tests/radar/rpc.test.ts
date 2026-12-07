import assert from "node:assert/strict";
import { test } from "node:test";
import { boe, lowValueLaw, projectId, radarProfile, radarRows, scaleLaw } from "./fixture.ts";
import { listProjects } from "../support/bb-projects.ts";

test("прогон: исследователь (Sonnet) → находки → проверяющий (Opus) → вердикты → очередь; proposed не виден, push только при сроке ≤ 21 дня", async t => {
  const radar = await radarProfile(t);
  const run = await radar.call("radar.runNow");
  assert.equal(run.status, "researching");
  const [researcher] = radar.spawned;
  assert.deepEqual([researcher.args.projectId, researcher.args.providerId, researcher.args.model, researcher.args.pluginMetadata.radar.role,
    researcher.args.environment, researcher.args.executionInputSources], [projectId, "claude-code", "claude-sonnet-5-5", "researcher",
    { type: "host", workspace: { type: "personal" } }, { providerId: "explicit", model: "explicit" }]);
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
  assert.deepEqual(await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: false,
    findings: Array.from({ length: 21 }, (_, index) => lowValueLaw({ title: `№${index}` })) }, own),
  { isError: true, content: [{ type: "text", text: "Аргументы не приняты: findings: не больше 20 элементов. Исправьте и вызовите инструмент снова." }] });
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
  assert.equal(await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), outcome: "no_source_access", note: "Нет инструментов веб-поиска." },
    radar.spawned[0].id), "Принято: нет доступа к источникам.");
  const { runs } = await radar.call("radar.runs");
  assert.deepEqual([runs[0].status, runs[0].counts.proposed, runs[0].notes], ["no_source_access", 0,
    ["Нет доступа к источникам: агент не может открыть веб.", "Агент: Нет инструментов веб-поиска."]]);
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
  await assert.rejects(radar.saveRule(finding.id, rule({ from: "2026-01-01" })), /закрыт/u);
  await assert.rejects(radar.saveRule(finding.id, rule({ source: "Своя версия" })), /точным идентификатором/u);
  // A part of another word is not the identifier.
  await assert.rejects(radar.saveRule(finding.id, rule({ source: "Радар: XBOE-A-2026-90001" })), /точным идентификатором/u);
  assert.deepEqual((await radar.call("irpf.rules")).rows, rulesBefore.rows);

  const preview = await radar.call("radar.previewRule", { id: finding.id, rule: rule() });
  assert.deepEqual([preview.ok, preview.text], [true, "Средства в реестре не меняются; версия коснётся будущих средств. Закрытые периоды не меняются."]);
  // The preview saved nothing; saving without its confirmation, or with one the thresholds outdated, is refused.
  assert.deepEqual((await radar.call("irpf.rules")).rows, rulesBefore.rows);
  await assert.rejects(radar.call("radar.saveRule", { id: finding.id, rule: rule(), confirmation: "0".repeat(64) }), /Предпросмотр устарел/u);
  await radar.call("irpf.saveRule", rule({ source: "Своя версия порога", priority: 5, from: "2028-01-01" }));
  await assert.rejects(radar.call("radar.saveRule", { id: finding.id, rule: rule(), confirmation: preview.confirmation }), /Предпросмотр устарел/u);
  const saved = await radar.saveRule(finding.id, rule());
  assert.deepEqual([saved.changed, saved.finding.state, saved.finding.finding.versions.map((row: any) => [row.role, row.ended]), saved.finding.actions],
    [true, "rule_created", [["created", null]], ["dismiss", "snooze"]]);
  const repeat = await radar.call("radar.saveRule", { id: finding.id, rule: rule(), confirmation: preview.confirmation });
  assert.deepEqual([repeat.changed, repeat.versionId], [false, saved.versionId]);
  await assert.rejects(radar.saveRule(finding.id, rule({ unitLimitMinor: "70000" })), /уже создана/u);
  const owned = (await radar.call("irpf.rules")).rows.filter((row: any) => row.setBy === "owner" && row.source.startsWith("Радар"));
  assert.deepEqual(owned.map((row: any) => [row.id, row.unitLimitMinor, row.from]), [[saved.versionId, "60000", "2027-01-01"]]);
  // The catalog shows what the calculations apply now: the law and the owner's versions.
  const { catalog } = await radar.call("radar.runs");
  assert.match(catalog[0].value, /^закон: 300,00 € за единицу.*; версия владельца: 600,00 € за единицу, 25 000,00 € в год, налоговые периоды с 2027, приоритет 1/u);
});

const repeal = (over: object = {}) => lowValueLaw({ title: "Отмена порога 600 € (синтетика)", sources: [boe("BOE-A-2027-90010", "Queda derogado el importe.")],
  effect: { scope: "period", from: "2028-01-01", until: null }, legal: { status: "repealed_or_replaced", since: "2027-06-01", provisional: false },
  continues: "boe:boe-a-2026-90001", ...over });

test("жизнь версии по одной находке: в силе → версия → отменён → окончание версии; повтор каждого шага ничего не создаёт", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.fullRun([lowValueLaw()]);
  const [{ finding }] = (await radar.call("radar.findings")).queue;
  const saved = await radar.saveRule(finding.id, rule());
  await radar.fullRun([repeal()]);
  const back = (await radar.call("radar.findings")).queue;
  assert.deepEqual(back.map((row: any) => [row.finding.id, row.mode, row.actions]), [[finding.id, "Прекращение версии", ["end_rule_version", "dismiss", "snooze"]]]);
  // A new version from a repealed norm is not the way: its versions end.
  await assert.rejects(radar.saveRule(finding.id, rule({ unitLimitMinor: "50000" })), /по статусу «отменён или заменён»/u);
  const end = await radar.call("radar.previewEnd", { id: finding.id, until: "2027-12-31" });
  assert.deepEqual([end.ok, end.versions, end.text], [true, [saved.versionId],
    "Средства в реестре не меняются; окончание коснётся будущих средств. Закрытые периоды не меняются."]);
  assert.equal((await radar.call("irpf.rules")).rows.find((row: any) => row.id === saved.versionId).until, null);
  await assert.rejects(radar.call("radar.endRule", { id: finding.id, until: "2027-12-31", confirmation: "0".repeat(64) }), /Предпросмотр устарел/u);
  const ended = await radar.call("radar.endRule", { id: finding.id, until: "2027-12-31", confirmation: end.confirmation });
  assert.deepEqual([ended.changed, ended.finding.finding.versions.map((row: any) => [row.versionId, row.role, row.ended?.until]), ended.finding.actions],
    [true, [[saved.versionId, "created", "2027-12-31"]], ["needs_code_change", "dismiss", "snooze"]]);
  const version = (await radar.call("irpf.rules")).rows.find((row: any) => row.id === saved.versionId);
  assert.deepEqual([version.until, version.unitLimitMinor, (await radar.call("irpf.rules")).rows.filter((row: any) => row.setBy === "owner").length],
    ["2027-12-31", "60000", 1]);
  const again = await radar.call("radar.endRule", { id: finding.id, until: "2027-12-31", confirmation: end.confirmation });
  assert.equal(again.changed, false);
  await assert.rejects(radar.endRule(finding.id, "2027-06-30"), /нет действующих версий/u);
});

test("временная норма: временная версия → convalidación → окончательная версия; повтор ничего не создаёт; по опубликованной — только предпросмотр", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.fullRun([lowValueLaw({ legal: { status: "in_force", since: "2026-12-11", provisional: true } }),
    lowValueLaw({ title: "Опубликован, не действует", sources: [boe("BOE-A-2026-90003")], legal: { status: "published", since: "2026-12-11", provisional: false } })]);
  const { queue } = await radar.call("radar.findings");
  const provisional = queue.find((row: any) => row.finding.legal.provisional);
  const published = queue.find((row: any) => row.finding.legal.status === "published");
  assert.deepEqual([provisional.mode, provisional.legalText], ["Новая версия правила (временная)", "вступил в силу (временно)"]);
  await assert.rejects(radar.saveRule(provisional.finding.id, rule()), /начинается с «Временная»/u);
  const marked = rule({ source: "Временная (до convalidación): Радар BOE-A-2026-90001" });
  const temporary = await radar.saveRule(provisional.finding.id, marked);
  assert.deepEqual(temporary.finding.finding.versions.map((row: any) => row.role), ["provisional"]);
  assert.equal((await radar.saveRule(provisional.finding.id, marked)).changed, false);

  // Convalidación: the same finding, no longer provisional — a final version replaces the temporary one.
  await radar.fullRun([lowValueLaw({ title: "Convalidación (синтетика)", sources: [boe("BOE-A-2027-90020", "Se convalida el Real Decreto-ley.")],
    legal: { status: "in_force", since: "2027-01-20", provisional: false }, continues: "boe:boe-a-2026-90001" })]);
  const confirmed = (await radar.call("radar.findings")).queue.find((row: any) => row.finding.id === provisional.finding.id);
  assert.deepEqual([confirmed.mode, confirmed.actions], ["Новая версия правила", ["finalize_rule_version", "dismiss", "snooze"]]);
  await assert.rejects(radar.saveRule(provisional.finding.id, rule({ source: "Радар: BOE-A-2027-90020" })), /приоритет больше 1/u);
  await assert.rejects(radar.saveRule(provisional.finding.id, rule({ source: "Временная: BOE-A-2027-90020", priority: 2 })), /без пометки/u);
  const final = rule({ source: "Радар: BOE-A-2027-90020 (convalidación)", priority: 2, priorityBasis: "convalidación: заменяет временную версию" });
  const done = await radar.saveRule(provisional.finding.id, final);
  assert.deepEqual([done.changed, done.finding.finding.versions.map((row: any) => row.role), done.finding.actions],
    [true, ["provisional", "final"], ["dismiss", "snooze"]]);
  assert.equal((await radar.saveRule(provisional.finding.id, final)).changed, false);
  assert.deepEqual((await radar.call("irpf.rules")).rows.filter((row: any) => row.setBy === "owner").map((row: any) => [row.priority, row.source])
    .sort((a: any, b: any) => a[0] - b[0]),
    [[1, "Временная (до convalidación): Радар BOE-A-2026-90001"], [2, "Радар: BOE-A-2027-90020 (convalidación)"]]);

  assert.deepEqual(published.actions, ["assess_impact", "acknowledge", "dismiss", "snooze"]);
  const impact = await radar.call("radar.previewRule", { id: published.finding.id, rule: rule({ source: "Радар: BOE-A-2026-90003", priority: 3 }) });
  assert.equal(impact.ok, true);
  await assert.rejects(radar.call("radar.saveRule", { id: published.finding.id, rule: rule({ source: "Радар: BOE-A-2026-90003", priority: 3 }),
    confirmation: impact.confirmation }), /«опубликован, ещё не действует» создать нельзя/u);
});

test("зависший запуск треда: через 60 с прогон «сбой» с причиной, радар свободен без перезагрузки", async t => {
  const radar = await radarProfile(t, "2026-12-15T10:00:00Z", ["Date", "setTimeout"]);
  await radar.configure();
  let answer: (value: unknown) => void = () => undefined;
  // BB opens the main chat at once; the researcher's start hangs.
  radar.harness.inspection.sdk.stub("threads.spawn", ((args: any) => args.pluginMetadata?.radar?.role === "main" ? { id: "main-1", projectId }
    : new Promise(resolve => { answer = resolve; })) as never);
  const started = radar.call("radar.runNow");
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(radar.call("radar.runNow"), /Прогон радара уже идёт/u);
  t.mock.timers.tick(60_000);
  const run = await started;
  assert.deepEqual([run.status, run.notes], ["failed", ["BB не ответил на запуск треда исследователя за 60 с."]]);
  // The late thread is stopped; the next start and the schedule work at once.
  answer({ id: "late-thread", projectId });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(radar.harness.inspection.sdk.callsTo("threads.stop"), [[{ threadId: "late-thread" }]]);
  radar.harness.inspection.sdk.stub("threads.spawn", ((args: any) => ({ id: "thread-ok", projectId: args.projectId })) as never);
  const next = await radar.call("radar.runNow");
  assert.deepEqual([next.status, next.researcher.threadId], ["researching", "thread-ok"]);
});

test("расписание, когда BB не назвал личный проект, пишет в журнал «не настроено»; push — один на находку и дату вступления", async t => {
  // 2026-12-14 is a Monday; 06:30 UTC is 07:30 in Madrid.
  const radar = await radarProfile(t, "2026-12-14T06:30:00Z");
  // BB lists no personal project: the agents' threads have nowhere to open.
  radar.harness.inspection.sdk.stub("projects.list", (() => listProjects().filter(row => row.kind !== "personal")) as never);
  await radar.harness.behavior.runSchedule("radar-watch");
  await radar.harness.behavior.runSchedule("radar-watch");
  const { runs } = await radar.call("radar.runs");
  assert.deepEqual(runs.map((row: any) => [row.trigger, row.status, row.notes]),
    [["schedule", "not_configured", ["BB не назвал личный проект: треды агентов Ledger открываются только в нём, без рабочей копии репозитория. Прогон по расписанию не запущен."]]]);
  assert.equal(radar.spawned.length, 0);
  radar.harness.inspection.sdk.stub("projects.list", listProjects as never);
  const published = lowValueLaw({ legal: { status: "published", since: "2026-12-11", provisional: false } });
  await radar.fullRun([published]);
  await radar.fullRun([lowValueLaw({ title: "В силе временно", sources: [boe("BOE-A-2026-90031")], continues: "boe:boe-a-2026-90001",
    legal: { status: "in_force", since: "2026-12-20", provisional: true } })]);
  await radar.fullRun([lowValueLaw({ title: "В силе окончательно", sources: [boe("BOE-A-2026-90032")], continues: "boe:boe-a-2026-90001",
    legal: { status: "in_force", since: "2026-12-28", provisional: false } })]);
  // Published, then in force: two; convalidación with the same day of effect: none.
  assert.deepEqual(radar.pushes.map(row => row.body), ["Порог escaso valor 600 € (синтетика)", "В силе временно"]);
});

test("расписание: понедельник 07:00 по Мадриду из настроек, один прогон за час", async t => {
  // 2026-12-14 is a Monday; 06:30 UTC is 07:30 in Madrid.
  const radar = await radarProfile(t, "2026-12-14T06:30:00Z");
  await radar.configure();
  await radar.harness.behavior.runSchedule("radar-watch");
  assert.equal(radar.spawned.length, 1);
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [] }, radar.spawned[0].id);
  await radar.harness.behavior.runSchedule("radar-watch");
  assert.equal(radar.spawned.length, 1);
  assert.deepEqual((await radar.call("radar.runs")).runs.map((row: any) => [row.trigger, row.status]), [["schedule", "done"]]);
});

const lis = { url: "https://www.boe.es/buscar/act.php?id=BOE-A-2014-12328", authority: "BOE", publicationId: "BOE-A-2014-12328",
  publishedOn: "2014-11-28", quote: "Ley 27/2014 (texto consolidado)." };

test("изменения A, B, C одного закона с общей ссылкой на консолидированный текст — три находки; окончание чужих версий не предлагается", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.fullRun([lowValueLaw({ title: "Изменение A", sources: [boe("BOE-A-2026-90001"), lis] })]);
  const [a] = (await radar.call("radar.findings")).queue;
  await radar.saveRule(a.finding.id, rule());
  await radar.fullRun([lowValueLaw({ title: "Изменение B", sources: [boe("BOE-A-2027-90051"), lis],
    legal: { status: "repealed_or_replaced", since: "2027-06-01", provisional: false } }),
  lowValueLaw({ title: "Изменение C", sources: [boe("BOE-A-2027-90052"), lis], legal: { status: "in_force", since: "2027-03-01", provisional: false } })]);
  const { queue, decided } = await radar.call("radar.findings");
  const all = [...queue, ...decided];
  assert.deepEqual(all.map((row: any) => [row.finding.title, row.finding.legal.history.length, row.actions]).sort(), [
    ["Изменение A", 1, ["dismiss", "snooze"]],
    ["Изменение B", 1, ["needs_code_change", "dismiss", "snooze"]],
    ["Изменение C", 1, ["create_rule_version", "dismiss", "snooze"]]]);
  await assert.rejects(radar.call("radar.previewEnd", { id: all.find((row: any) => row.finding.title === "Изменение B").finding.id, until: "2027-12-31" }),
    /нет действующих версий/u);
});

test("неразбираемая ссылка не роняет вызов: остальные находки и вердикты принимаются, прогон не висит в проверке", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  const bad = "https://www.boe.es/x%E0%A4%A";
  const answer = await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [
    lowValueLaw({ title: "Кривая", sources: [{ ...boe("X"), url: bad }] }), lowValueLaw(), scaleLaw()] }, radar.spawned[0].id);
  assert.equal(answer, "Принято 2, дублей 0, отклонено 1 (№1 «Кривая»: Нет источника на разрешённом домене.).");
  const [low, scale] = (await radar.call("radar.runs")).runs[0].proposals;
  const ruled = await radar.tool("ledger_radar_verdicts", { requestId: radar.requestOf(1), final: true, verdicts: [
    { proposalId: low.id, verdict: "confirmed", note: "", sources: [{ url: bad, opened: true, confirms: true, note: "" }] },
    { proposalId: scale.id, verdict: "confirmed", note: "", sources: [{ url: scaleLaw().sources[0].url, opened: true, confirms: true, note: "" }] },
  ] }, radar.spawned[1].id);
  assert.equal(ruled, "Подтверждено 1, отклонено 1.");
  const run = (await radar.call("radar.runs")).runs[0];
  assert.deepEqual([run.status, run.proposals.map((row: any) => row.state)], ["done", ["rejected_by_verifier", "verified"]]);
});

test("версия, убранная владельцем в экране порогов: находка показывает «убрана», снова позволяет создать версию, окончание — без «не найдена»", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.fullRun([lowValueLaw()]);
  const [{ finding }] = (await radar.call("radar.findings")).queue;
  const first = await radar.saveRule(finding.id, rule());
  assert.deepEqual(await radar.call("irpf.removeRule", { id: first.versionId }), { removed: true });
  const seen = await radar.call("radar.finding", { id: finding.id });
  assert.deepEqual([seen.versions.map((row: any) => [row.role, row.state]), seen.actions],
    [[["created", "removed"]], ["create_rule_version", "dismiss", "snooze"]]);
  const second = await radar.saveRule(finding.id, rule({ unitLimitMinor: "55000" }));
  assert.deepEqual(second.finding.versions.map((row: any) => [row.role, row.state]), [["created", "removed"], ["created", "active"]]);
  await radar.call("irpf.removeRule", { id: second.versionId });
  await radar.fullRun([repeal()]);
  const repealed = await radar.call("radar.finding", { id: finding.id });
  assert.deepEqual(repealed.actions, ["needs_code_change", "dismiss", "snooze"]);
  await assert.rejects(radar.call("radar.previewEnd", { id: finding.id, until: "2027-12-31" }), /нет действующих версий правила/u);
  await assert.rejects(radar.call("radar.endRule", { id: finding.id, until: "2027-12-31", confirmation: "0".repeat(64) }), /нет действующих версий правила/u);
});

test("расписание, уступившее ручному запуску, пишет «пропущено: прогон уже идёт»", async t => {
  const radar = await radarProfile(t, "2026-12-14T06:30:00Z");
  await radar.configure();
  await radar.call("radar.runNow");
  await radar.harness.behavior.runSchedule("radar-watch");
  assert.deepEqual((await radar.call("radar.runs")).runs.map((row: any) => [row.trigger, row.status, row.notes]),
    [["schedule", "skipped", ["Пропущено: прогон уже идёт."]], ["manual", "researching", []]]);
});

test("версия, основанием которой указан консолидированный текст, отклоняется; основание — публикация изменения", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.fullRun([lowValueLaw({ sources: [lis, boe("BOE-A-2026-90001")] })]);
  const [{ finding }] = (await radar.call("radar.findings")).queue;
  assert.equal(finding.legal.source, "https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-90001");
  await assert.rejects(radar.saveRule(finding.id, rule({ source: "Радар: BOE-A-2014-12328 (texto consolidado)" })), /точным идентификатором/u);
  assert.equal((await radar.saveRule(finding.id, rule())).changed, true);
});

test("задание проверяющему: подтверждать по публикации изменения, консолидированный текст — только дополнительная ссылка", async t => {
  const radar = await radarProfile(t);
  await radar.configure();
  await radar.call("radar.runNow");
  await radar.tool("ledger_radar_findings", { requestId: radar.requestOf(0), final: true, findings: [lowValueLaw()] }, radar.spawned[0].id);
  assert.match(radar.spawned[1].args.prompt, /Подтверждать нужно по публикации самого изменения/u);
  assert.match(radar.spawned[1].args.prompt, /Консолидированный текст закона \(buscar\/act\.php\) — только дополнительная ссылка: по нему находку не подтверждай\./u);
});
