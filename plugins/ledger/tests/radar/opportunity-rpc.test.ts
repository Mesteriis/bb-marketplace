// The search of opportunities on the fake host: a stubbed `threads.spawn` (no real agent), synthetic programmes only.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import type { SubmittedOpportunity } from "../../src/core/radar/opportunity.ts";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { projectId, radarProfile } from "./fixture.ts";
import { dogc, questionnaire, scholarship } from "./opportunity-fixture.ts";

const married = { marriedOn: "2025-05-10", spouseResident: true, spouseIncomeMinor: "2234567", children: [] };
const housing = (over: Partial<SubmittedOpportunity> = {}): SubmittedOpportunity => scholarship({
  kind: "subsidy", topic: "housing", title: "Помощь на аренду (синтетика)", summary: "Часть платы за аренду.", beneficiary: "family",
  program: "Ajut lloguer (sintètic)", period: "2026",
  conditions: [{ text: "Аренда жилья", fact: "housing", op: "eq", value: "rent", who: null, members: null, region: null, incomeYear: null }],
  window: { from: "2026-10-01", until: "2026-11-29" }, sources: [dogc("900010", "Ajuts al lloguer (sintètic).")],
  applyUrl: "https://tramits.gencat.cat/ca/tramits/sintetic", documents: ["Договор аренды"], ...over });

/** The radar with the family questionnaire, the owner's questionnaire and a chosen BB project. */
async function opportunityProfile(t: TestContext, now = "2026-10-20T10:00:00Z") {
  const radar = await radarProfile(t, now);
  await radar.call("irpf.saveFamily", married);
  // 2025 is a year Ledger does not count (the art. 93 regime): the household's income of it is the owner's word.
  await radar.call("radar.saveQuestionnaire", questionnaire({ income: { year: 2025, minor: "2234567" } }));
  await radar.configure();
  /** A whole search: the researcher submits, the verifier confirms every source and condition. */
  async function search(batch: SubmittedOpportunity[]) {
    const run = await radar.call("radar.runOpportunities");
    const researcher = radar.spawned.length - 1;
    const answer = await radar.tool("ledger_radar_opportunities", { requestId: radar.requestOf(researcher), opportunities: batch, final: true },
      radar.spawned[researcher].id);
    const verifier = radar.spawned.length - 1;
    const proposals = (await radar.call("radar.runs")).runs.find((row: any) => row.id === run.id).proposals.filter((row: any) => row.state === "proposed");
    const verdict = proposals.length ? await radar.tool("ledger_radar_opportunity_verdicts", { requestId: radar.requestOf(verifier), final: true,
      verdicts: proposals.map((row: any) => {
        const item = batch.find(entry => entry.title === row.title)!;
        return { proposalId: row.id, verdict: "confirmed", note: "Открыл bases.", sources: [{ url: item.sources[0].url, opened: true, confirms: true, note: "" }],
          conditions: item.conditions.map((_, index) => ({ index, confirms: true, note: "" })) };
      }) }, radar.spawned[verifier].id) : null;
    return { runId: run.id as string, answer, verdict, researcher };
  }
  return { ...radar, search };
}
const dataOf = (prompt: string) => JSON.parse(prompt.split("\n").at(-1)!);

test("поиск: анкета → исследователь (Sonnet) с профилем → проверяющий (Opus) по условиям → очередь → «Беру в работу» → чек-лист → «Подано»", async t => {
  const radar = await opportunityProfile(t);
  const { answer, verdict, researcher } = await radar.search([scholarship({ window: { from: "2026-09-15", until: "2026-10-30" } }), housing()]);
  const spawn = radar.spawned[researcher].args;
  assert.deepEqual([spawn.projectId, spawn.model, spawn.pluginMetadata.radar.role, spawn.executionInputSources, spawn.title, spawn.parentThreadId,
    spawn.parentNotifications, spawn.lifecycleOwnerThreadId], [projectId, "claude-sonnet-5-5", "opportunity_researcher",
    { providerId: "explicit", model: "explicit" }, "Радар · возможности · исследователь · 20.10.2026", "main-1", "off", undefined]);
  assert.equal(answer, "Принято 2, дублей 0, отклонено 0.");
  assert.deepEqual([radar.spawned[1].args.model, radar.spawned[1].args.pluginMetadata.radar.role], ["claude-opus-5-5", "opportunity_verifier"]);
  assert.match(radar.spawned[1].args.prompt, /каждое условие действительно стоит в норме/u);
  assert.equal(verdict, "Подтверждено 2, отклонено 0.");

  const lists = await radar.call("radar.opportunities");
  assert.deepEqual(lists.queue.map((row: any) => [row.opportunity.title, row.match, row.matches.map((item: any) => item.status), row.actions]), [
    ["Стипендия на обучение (синтетика)", "met", ["met", "met", "met"], ["take", "dismiss", "snooze"]],
    ["Помощь на аренду (синтетика)", "met", ["met"], ["take", "dismiss", "snooze"]],
  ]);
  assert.deepEqual([lists.inProgress, lists.missed, lists.decided], [[], [], []]);
  // Closes in 10 days: one push; 40 days: none. The hourly tick does not push again.
  assert.deepEqual(radar.pushes, [{ title: "Радар: окно подачи закрывается через 10 дн.", body: "Стипендия на обучение (синтетика)" }]);
  await radar.harness.behavior.runSchedule("radar-opportunity");
  assert.equal(radar.pushes.length, 1);

  const id = lists.queue[0].opportunity.id;
  const taken = await radar.call("radar.decideOpportunity", { id, decision: "take", until: null, reason: null, note: null });
  assert.deepEqual([taken.changed, taken.opportunity.place, taken.opportunity.actions], [true, "in_progress", ["filed", "dismiss"]]);
  assert.equal((await radar.call("radar.decideOpportunity", { id, decision: "take", until: null, reason: null, note: null })).changed, false);
  const ticked = await radar.call("radar.checkDocument", { id, index: 1, done: true });
  assert.deepEqual([ticked.changed, ticked.opportunity.opportunity.checklist], [true, [false, true]]);
  assert.equal((await radar.call("radar.checkDocument", { id, index: 1, done: true })).changed, false);
  await assert.rejects(radar.call("radar.checkDocument", { id: lists.queue[1].opportunity.id, index: 0, done: true }), /в работе/u);
  const filed = await radar.call("radar.decideOpportunity", { id, decision: "filed", until: null, reason: null, note: null });
  assert.deepEqual([filed.opportunity.place, filed.opportunity.actions], ["decided", []]);
  const runs = await radar.call("radar.runs");
  assert.deepEqual(runs.runs.map((row: any) => [row.kind, row.status, row.counts.verified, row.counts.pushed, row.proposals.map((item: any) => item.legal)]),
    [["opportunity", "done", 2, 1, [null, null]]]);
});

test("окно прошло → «упущенные» с пометкой следующего окна, не в очереди, push не отправляется", async t => {
  const radar = await opportunityProfile(t, "2026-09-01T10:00:00Z");
  await radar.search([scholarship({ nextWindow: { from: "2027-09-15", until: "2027-10-30", estimated: false } })]);
  assert.deepEqual(radar.pushes, []);
  t.mock.timers.tick(61 * 86_400_000);
  await radar.relogin();
  await radar.harness.behavior.runSchedule("radar-opportunity");
  assert.deepEqual(radar.pushes, []);
  const lists = await radar.call("radar.opportunities");
  assert.deepEqual([lists.queue.length, lists.missed.map((row: any) => [row.opportunity.title, row.place, row.actions, row.next])], [0,
    [["Стипендия на обучение (синтетика)", "missed", [], { from: "2027-09-15", until: "2027-10-30", estimated: true, opportunityId: null }]]]);
});

test("«Не подходит» с причиной → в следующем задании обезличенная причина без заметки; та же программа и период не возвращаются", async t => {
  const radar = await opportunityProfile(t);
  await radar.search([housing()]);
  const [row] = (await radar.call("radar.opportunities")).queue;
  await assert.rejects(radar.call("radar.decideOpportunity", { id: row.opportunity.id, decision: "dismiss", until: null, reason: null, note: null }),
    /причину/u);
  const dismissed = await radar.call("radar.decideOpportunity", { id: row.opportunity.id, decision: "dismiss", until: null, reason: "already_received",
    note: "Получаю через Ayuntamiento, договор №4471" });
  assert.deepEqual([dismissed.opportunity.place, dismissed.opportunity.actions], ["decided", ["reopen"]]);

  const again = await radar.search([housing({ title: "Та же помощь другими словами", program: "AJUT LLOGUER — sintètic", sources: [dogc("900011")] })]);
  const task = radar.spawned[again.researcher].args.prompt;
  assert.deepEqual(dataOf(task).declined, [{ program: "Ajut lloguer (sintètic)", period: "2026", reason: "уже получаю", scope: "в этот раз" }]);
  assert.equal(task.includes("Ayuntamiento"), false);
  assert.equal(task.includes("4471"), false);
  assert.equal(again.answer, "Принято 0, дублей 1, отклонено 0.");
  const lists = await radar.call("radar.opportunities");
  assert.deepEqual([lists.queue.length, lists.decided.length], [0, 1]);
  // A new period of the programme is a new opportunity linked to the declined one.
  await radar.search([housing({ title: "Помощь на аренду 2027 (синтетика)", period: "2027", sources: [dogc("900012")],
    window: { from: "2027-10-01", until: "2027-11-29" } })]);
  const next = (await radar.call("radar.opportunities")).queue;
  assert.deepEqual(next.map((item: any) => [item.opportunity.title, item.opportunity.previous]), [["Помощь на аренду 2027 (синтетика)", row.opportunity.id]]);
});

test("задание исследователю: только профиль, источники, известные отпечатки и отказы — без ФИО, NIF, адреса, IBAN, клиентов и точных сумм", async t => {
  const radar = await opportunityProfile(t);
  await radar.call("registry.add", { kind: "business", id: "self", name: "Синтетика Владелец" });
  await radar.call("registry.update", { kind: "business", id: "self", name: "Синтетика Владелец", taxId: "X1234567L", address: "Carrer Sintètic 12",
    bankName: "Banco Sintético", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX", timeZone: "Europe/Madrid" });
  await radar.call("registry.add", { kind: "client", id: "acme", businessId: "self", name: "Acme Sintética" });
  await radar.call("registry.update", { kind: "client", id: "acme", businessId: "self", name: "Acme Sintética", legalName: "Acme Sintética SL",
    address: "Calle Falsa 123", country: "DE", taxId: "DE999999999", taxKind: "eu_business" });
  await radar.call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
    requisites: { scheme: "sepa", iban: "ES7620770024003102575766", bic: "BBVAESMMXXX", bankAddress: "Synthetic street 1" } });
  await radar.call("radar.runOpportunities");
  const task: string = radar.spawned[0].args.prompt;
  for (const secret of ["Синтетика Владелец", "X1234567L", "Carrer Sintètic", "ES9121000418450200051332", "ES7620770024003102575766", "Synthetic Holder",
    "Synthetic street", "Acme", "DE999999999", "Calle Falsa", "2234567", "22345", "113700", "1137", "154321", "1543", "1984", "1989", "2025-05-10"]) {
    assert.equal(task.includes(secret), false, secret);
  }
  const data = dataOf(task);
  assert.deepEqual(Object.keys(data), ["reply", "allowedDomains", "profile", "knownOpportunities", "declined", "recheck"]);
  const preview = await radar.call("radar.questionnaire");
  assert.deepEqual(data.profile, preview.profile);
  // 2025 — the art. 93 regime, 2026 — no operation yet: no figure of Ledger, the owner's word for 2025, never 0–5 000 €.
  assert.deepEqual(data.profile.income, {
    previous: { year: 2025, state: "complete", householdIncome: { from: 2_000_000, to: 2_500_000, source: "owner" }, irpfBase: null, turnover: null,
      missing: "2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет", foreign: "none", ownerFigure: null, discrepancy: false },
    current: { year: 2026, state: "estimate", householdIncome: null, irpfBase: null, turnover: null, missing: "2026: операций года в Ledger нет",
      foreign: "none", ownerFigure: null, discrepancy: false },
  });
  // No IRPF or VAT profile in «Налоговое планирование»: autónomo and VAT unknown, not «no».
  assert.deepEqual([data.profile.owner.autonomo, data.profile.owner.irpfMethod, data.profile.owner.vatRegime, data.profile.owner.previousYear,
    data.profile.jointFiling], [null, null, null, { year: 2025, autonomo: null, regime: "article93", taxResidence: "ES" },
    { year: 2026, available: true, selected: "joint" }]);
  assert.deepEqual([data.profile.income.previous.householdIncome, data.profile.household.members, data.profile.owner.age],
    [{ from: 2_000_000, to: 2_500_000, source: "owner" }, 2, { from: 40, to: 45 }]);
  assert.ok(data.allowedDomains.includes("agaur.gencat.cat"));
  // Everything but the data line is the fixed text of the task: no figure of the owner in it.
  const words = task.split("\n").slice(0, -1).join("\n");
  assert.equal(/2\s?000\s?000|2\s?500\s?000/u.test(words), false);
});

test("пример из задания проходит форму инструмента и не принимается как находка; схема инструментов непустая", async t => {
  const radar = await opportunityProfile(t);
  await radar.call("radar.runOpportunities");
  const lines: string[] = radar.spawned[0].args.prompt.split("\n");
  const example = JSON.parse(lines.find(line => line.startsWith("Пример вызова (форма возможности): "))!.replace("Пример вызова (форма возможности): ", ""));
  const answer = await radar.tool("ledger_radar_opportunities", example, radar.spawned[0].id);
  assert.deepEqual(answer, { isError: true, content: [{ type: "text", text:
    "Аргументы не приняты: opportunities[0]: это пример из задания — сдайте настоящие возможности или пустую пачку с final: true. Исправьте и вызовите инструмент снова." }] });
  const unmarked = { ...example, opportunities: [{ ...example.opportunities[0], title: "Настоящая программа (синтетика)" }] };
  assert.equal(await radar.tool("ledger_radar_opportunities", unmarked, radar.spawned[0].id), "Принято 1, дублей 0, отклонено 0.");
  const verifierLines: string[] = radar.spawned[1].args.prompt.split("\n");
  const verdictExample = JSON.parse(verifierLines.find(line => line.startsWith("Пример вызова: "))!.replace("Пример вызова: ", ""));
  assert.match(JSON.stringify(await radar.tool("ledger_radar_opportunity_verdicts", verdictExample, radar.spawned[1].id)), /это пример из задания/u);
  assert.deepEqual((await radar.call("radar.opportunities")).queue, []);
  // The researcher's request closed with its final batch.
  assert.deepEqual(await radar.tool("ledger_radar_opportunities", { requestId: radar.requestOf(0), opportunities: "[]", final: "true" }, radar.spawned[0].id),
    { isError: true, content: [{ type: "text", text: "Запрос радара недоступен для этого треда или истёк." }] });
});

test("расчётные RPC не меняются от анкеты, прогонов и решений; чтения радара ничего не пишут; прогоны разных видов не мешают друг другу", async t => {
  const radar = await opportunityProfile(t);
  const calculations = async () => Promise.all([radar.call("cashflow.view"), radar.call("irpf.annual", { year: 2025 }), radar.call("irpf.annual", { year: 2026 }),
    radar.call("irpf.family"), radar.call("irpf.rules"), radar.call("spainTax.quarter", { year: 2026, quarter: 3 }), radar.call("budget.month", { month: "2026-10" })]);
  const before = await calculations();
  await radar.call("radar.runNow");
  await assert.rejects(radar.call("radar.runNow"), /уже идёт/u);
  await radar.search([scholarship({ window: { from: "2026-09-15", until: "2026-10-30" } }), housing()]);
  await assert.rejects(radar.call("radar.runNow"), /уже идёт/u);
  const [first] = (await radar.call("radar.opportunities")).queue;
  await radar.call("radar.decideOpportunity", { id: first.opportunity.id, decision: "take", until: null, reason: null, note: null });
  await radar.call("radar.checkDocument", { id: first.opportunity.id, index: 0, done: true });
  await radar.call("radar.saveQuestionnaire", questionnaire({ municipality: "Altre Sintètic" }));
  assert.deepEqual(await calculations(), before);

  const tables = ["ledger_radar_opportunities", "ledger_radar_opportunity_proposals", "ledger_radar_questionnaire", "ledger_radar_runs", "ledger_radar_journal"];
  const rows = () => JSON.stringify(tables.map(table => radar.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()));
  const stored = rows();
  await radar.call("radar.opportunities");
  await radar.call("radar.opportunity", { id: first.opportunity.id });
  await radar.call("radar.questionnaire");
  await radar.call("radar.runs");
  assert.equal(rows(), stored);
  assert.equal((await radar.call("radar.saveQuestionnaire", questionnaire({ municipality: "Altre Sintètic" }))).changed, false);
});

test("взятое в работу можно отметить «Подано» после окна: с датой подачи, предупреждение, не отказ; дата в будущем — отказ", async t => {
  const radar = await opportunityProfile(t);
  await radar.search([scholarship({ window: { from: "2026-09-15", until: "2026-10-30" } })]);
  const [row] = (await radar.call("radar.opportunities")).queue;
  await radar.call("radar.decideOpportunity", { id: row.opportunity.id, decision: "take", until: null, reason: null, note: null });
  t.mock.timers.tick(14 * 86_400_000);
  await radar.relogin();
  const missed = (await radar.call("radar.opportunities")).missed;
  assert.deepEqual(missed.map((item: any) => [item.place, item.actions]), [["missed", ["filed"]]]);
  await assert.rejects(radar.call("radar.decideOpportunity", { id: row.opportunity.id, decision: "filed", until: null, reason: null, note: null,
    filedOn: "2026-11-20" }), /позже сегодняшней/u);
  const filed = await radar.call("radar.decideOpportunity", { id: row.opportunity.id, decision: "filed", until: null, reason: null, note: null,
    filedOn: "2026-11-02" });
  assert.deepEqual([filed.changed, filed.warning, filed.opportunity.place, filed.opportunity.opportunity.filedOn], [true,
    "Подано 02.11.2026, позже окна подачи (до 30.10.2026): проверьте, примут ли заявку.", "decided", "2026-11-02"]);
});

test("отказ «в принципе»: новый период программы не возвращается в очередь, в задании — метка", async t => {
  const radar = await opportunityProfile(t);
  await radar.search([housing()]);
  const [row] = (await radar.call("radar.opportunities")).queue;
  await radar.call("radar.decideOpportunity", { id: row.opportunity.id, decision: "dismiss", until: null, reason: "not_eligible", note: null, scope: "forever" });
  const next = await radar.search([housing({ title: "Помощь на аренду 2027 (синтетика)", period: "2027", sources: [dogc("900012")],
    window: { from: "2027-10-01", until: "2027-11-29" } })]);
  assert.deepEqual(dataOf(radar.spawned[next.researcher].args.prompt).declined, [{ program: "Ajut lloguer (sintètic)", period: "2026",
    reason: "не подхожу по условиям", scope: "в принципе" }]);
  assert.equal(next.answer, "Принято 0, дублей 1, отклонено 0.");
  assert.deepEqual((await radar.call("radar.opportunities")).queue, []);
});

test("ядовитый профиль: ФИО, NIE и улица в каждом текстовом поле — ни в задании, ни в шапке, ни в заголовках субтредов, ни в push, ни в журнале", async t => {
  const radar = await opportunityProfile(t);
  const poison = ["Ivan Petrov", "X1234567L", "Calle Mayor 5"];
  // The form refuses it; a value that got past it (a copy, a direct write) is never sent.
  await assert.rejects(radar.call("radar.saveQuestionnaire", questionnaire({ municipality: "Ivan Petrov X1234567L Calle Mayor 5" })), /не прошли проверку/u);
  radar.db.exec(`UPDATE ledger_radar_questionnaire SET body=json_set(body, '$.municipality', 'Ivan Petrov X1234567L Calle Mayor 5',
    '$.shareMunicipality', json('true'))`);
  await radar.search([housing()]);
  const [row] = (await radar.call("radar.opportunities")).queue;
  await radar.call("radar.decideOpportunity", { id: row.opportunity.id, decision: "dismiss", until: null, reason: "other",
    note: "Ivan Petrov X1234567L Calle Mayor 5", scope: "this_time" });
  await radar.search([scholarship({ window: { from: "2026-09-15", until: "2026-10-30" } })]);
  const preview = await radar.call("radar.questionnaire");
  const header = await radar.call("radar.header", { threadId: radar.mains[0].id });
  const journal = JSON.stringify(radar.db.prepare("SELECT action, detail FROM ledger_radar_journal").all());
  const places = { tasks: radar.spawned.map(item => item.args.prompt).join("\n"), titles: radar.spawned.map(item => item.args.title).join("\n"),
    main: radar.mains.map(item => item.args.prompt).join("\n"), records: radar.sent.map(item => item.text).join("\n"), pushes: JSON.stringify(radar.pushes),
    header: JSON.stringify(header), preview: preview.task + JSON.stringify(preview.profile), journal };
  for (const [place, text] of Object.entries(places)) for (const word of poison) assert.equal(text.includes(word), false, `${place}: ${word}`);
  // A stored answer that fails the questionnaire's check is not read at all.
  assert.deepEqual([preview.profile.municipality, preview.profile.municipalitySet, preview.stored], [null, false, false]);
  // The preview shows the whole task: the known programmes and the labels of the declines.
  assert.deepEqual(dataOf(preview.task).knownOpportunities.map((item: any) => [item.program, item.period]).sort(),
    [["Ajut lloguer (sintètic)", "2026"], ["Beca Equitat (sintètica)", "2026/2027"]]);
  assert.match(preview.task, /"declined":\[\{"program":"Ajut lloguer \(sintètic\)","period":"2026","reason":"другое","scope":"в этот раз"\}\]/u);
});

test("аренда — только из существующего регулярного платежа; копия старого вида с цифрами в муниципалитете восстанавливается без передачи агенту", async t => {
  const radar = await opportunityProfile(t);
  await assert.rejects(radar.call("radar.saveQuestionnaire", questionnaire({ housing: { tenure: "rent", contractYear: 2021, monthlyMinor: null,
    subscriptionId: "subscription-of-nobody" } })), /Регулярный платёж для аренды не найден/u);
  await assert.rejects(radar.call("radar.saveQuestionnaire", questionnaire({ municipality: "Carrer de Mallorca" })), /не прошли проверку/u);

  // A copy of the earlier form (before the province and the sharing switch): a name with digits, sharing on.
  const snapshot = decode(capture(radar.db, "2026-10-20T12:00:00.000Z", 10_000_000));
  const old = { ...questionnaire({ municipality: "Sant Adrià 2" }), shareMunicipality: true } as Record<string, unknown>;
  delete old.province;
  // Rows of a copy are cells in column order: id, body, at.
  const rows = snapshot.tables.ledger_radar_questionnaire as unknown as unknown[][];
  rows[0] = [rows[0][0], JSON.stringify(old), rows[0][2]];
  const target = await radarProfile(t, null);
  await restore(target.db, snapshot);
  const restored = await target.call("radar.questionnaire");
  assert.deepEqual([restored.stored, restored.questionnaire.municipality, restored.questionnaire.shareMunicipality, restored.profile.municipality,
    restored.profile.municipalitySet], [true, "Sant Adrià 2", false, null, true]);
});

test("профиль на сегодня: autónomo с 02.06.2026 и общий режим IVA из «Налогового планирования» — «с 2026», без дня; в 2025 — не autónomo, ст. 93", async t => {
  const radar = await opportunityProfile(t, "2026-12-05T10:00:00Z");
  await radar.call("taxPlanning.saveProfile", { id: "irpf", taxpayerId: "biz", startsOn: "2026-06-02", endsBefore: null,
    regime: { territory: "common", rule: "irpf-direct", method: "simplified", activity: "professional" }, verification: null });
  await radar.call("taxPlanning.saveProfile", { id: "vat", taxpayerId: "biz", startsOn: "2026-06-02", endsBefore: null,
    regime: { territory: "common", rule: "vat-general", cadence: "quarterly" }, verification: null });
  const { profile } = await radar.call("radar.questionnaire");
  assert.deepEqual([profile.owner.autonomo, profile.owner.autonomoSince, profile.owner.irpfMethod, profile.owner.vatRegime, profile.owner.previousYear],
    [true, 2026, "simplified", "general", { year: 2025, autonomo: false, regime: "article93", taxResidence: "ES" }]);
  assert.equal(JSON.stringify(profile).includes("2026-06-02"), false);
});

test("R3: окно 15.09–30.10.2026 прошло, следующее «сентябрь–октябрь 2027 (по прошлому году)» → сейчас упущенные; 16.08.2027 — очередь и перепроверка в задании; push один", async t => {
  const radar = await opportunityProfile(t, "2026-12-05T10:00:00Z");
  const nextWindow = { from: "2027-09-01", until: "2027-10-31", estimated: true };
  const { answer } = await radar.search([scholarship({ window: { from: "2026-09-15", until: "2026-10-30" }, nextWindow })]);
  assert.equal(answer, "Принято 1, дублей 0, отклонено 0.");
  const now = await radar.call("radar.opportunities");
  assert.deepEqual([now.queue.length, now.missed.map((row: any) => [row.place, row.recheck, row.next])], [0,
    [["missed", false, { ...nextWindow, opportunityId: null }]]]);
  assert.deepEqual(radar.pushes, []);

  t.mock.timers.tick(254 * 86_400_000); // 16.08.2027
  await radar.relogin();
  await radar.harness.behavior.runSchedule("radar-opportunity");
  assert.deepEqual(radar.pushes, []);
  const back = await radar.call("radar.opportunities");
  assert.deepEqual([back.missed.length, back.queue.map((row: any) => [row.opportunity.title, row.place, row.recheck, row.actions])], [0,
    [["Стипендия на обучение (синтетика)", "queue", true, ["take", "dismiss", "snooze"]]]]);

  t.mock.timers.tick(9 * 86_400_000); // 25.08.2027: opens in 7 days
  await radar.relogin();
  await radar.harness.behavior.runSchedule("radar-opportunity");
  t.mock.timers.tick(86_400_000);
  await radar.relogin();
  await radar.harness.behavior.runSchedule("radar-opportunity");
  assert.deepEqual(radar.pushes, [{ title: "Радар: окно подачи открывается через 7 дн. (по прошлому году)",
    body: "Стипендия на обучение (синтетика) — окно скоро откроется: перепроверить условия" }]);

  await radar.call("radar.runOpportunities");
  const data = dataOf(radar.spawned.at(-1)!.args.prompt);
  assert.deepEqual(data.recheck, [{ program: "Beca Equitat (sintètica)", period: "2026/2027", fingerprints: ["dogc:dogc-900001"], nextWindow }]);
});

test("R3: проверяющий отметил неполный перечень условий — находка в очереди с пометкой, итог не «подходит»; задания требуют все условия", async t => {
  const radar = await opportunityProfile(t);
  await radar.call("radar.runOpportunities");
  const researcherPrompt: string = radar.spawned[0].args.prompt;
  assert.match(researcherPrompt, /Перечисляй ВСЕ условия нормы, включая формальные: документы, регистрацию \(padrón, реестры\), залог, пороги, сроки, несовместимость с другими льготами/u);
  assert.match(researcherPrompt, /когда окно текущего периода уже закрыто/u);
  const item = scholarship({ window: { from: "2026-09-15", until: "2026-10-30" } });
  await radar.tool("ledger_radar_opportunities", { requestId: radar.requestOf(0), opportunities: [item], final: true }, radar.spawned[0].id);
  assert.match(radar.spawned[1].args.prompt, /Обязательно укажи conditionsComplete: true \| false; при false — missingConditions/u);
  const [proposal] = (await radar.call("radar.runs")).runs[0].proposals;
  const verdict = await radar.tool("ledger_radar_opportunity_verdicts", { requestId: radar.requestOf(1), final: true, verdicts: [{ proposalId: proposal.id,
    verdict: "confirmed", note: "Открыл bases.", sources: [{ url: item.sources[0].url, opened: true, confirms: true, note: "" }],
    conditions: item.conditions.map((_, index) => ({ index, confirms: true, note: "" })), conditionsComplete: false,
    missingConditions: ["Не получать другую стипендию на ту же цель"] }] }, radar.spawned[1].id);
  assert.equal(verdict, "Подтверждено 1, отклонено 0.");
  const [row] = (await radar.call("radar.opportunities")).queue;
  assert.deepEqual([row.opportunity.missingConditions, row.matches.map((item: any) => item.status), row.match],
    [["Не получать другую стипендию на ту же цель"], ["met", "met", "met"], "unknown"]);
});

test("R3: вычеты радара в очереди и в работе не меняют расчётные RPC IRPF побайтно; список для карточки модели 100 — из radar.opportunities", async t => {
  const radar = await opportunityProfile(t);
  const irpf = async () => JSON.stringify(await Promise.all([radar.call("irpf.annual", { year: 2026 }), radar.call("irpf.deductions", { year: 2026 }),
    radar.call("irpf.annual", { year: 2025 }), radar.call("irpf.settings", { year: 2026 }), radar.call("irpf.rules")]));
  const before = await irpf();
  const deduction = (title: string, program: string, id: string) => housing({ kind: "deduction_regional", topic: "deduction", title, program,
    sources: [dogc(id, "Deducció per lloguer (sintètica).")], benefit: { minor: "30000", text: "До 300 € (синтетика)." } });
  await radar.search([deduction("Вычет за аренду (синтетика)", "Deducció lloguer (sintètica)", "900020"),
    deduction("Вычет за учёбу (синтетика)", "Deducció estudis (sintètica)", "900021")]);
  const lists = await radar.call("radar.opportunities");
  await radar.call("radar.decideOpportunity", { id: lists.queue[1].opportunity.id, decision: "take", until: null, reason: null, note: null });
  const after = await radar.call("radar.opportunities");
  assert.deepEqual([after.queue.map((row: any) => row.opportunity.kind), after.inProgress.map((row: any) => row.opportunity.kind)],
    [["deduction_regional"], ["deduction_regional"]]);
  assert.equal(await irpf(), before);
});

test("R3: «Подано» во время перепроверки — на ожидаемое окно и период, предупреждение сравнивает с ним; разовая упущенная принимается", async t => {
  const radar = await opportunityProfile(t, "2026-12-05T10:00:00Z");
  const nextWindow = { from: "2027-09-01", until: "2027-10-31", estimated: true };
  await radar.search([scholarship({ window: { from: "2026-09-15", until: "2026-10-30" }, nextWindow }),
    housing({ title: "Разовая помощь (синтетика)", program: "Ajut únic (sintètic)", window: { from: "2026-03-01", until: "2026-04-30" }, nextWindow: null })]);
  const missed = (await radar.call("radar.opportunities")).missed;
  assert.deepEqual(missed.map((row: any) => [row.opportunity.title, row.next]), [["Разовая помощь (синтетика)", null],
    ["Стипендия на обучение (синтетика)", { ...nextWindow, opportunityId: null }]]);
  t.mock.timers.tick(279 * 86_400_000); // 10.09.2027, inside the expected window
  await radar.relogin();
  const id = missed[1].opportunity.id;
  await radar.call("radar.decideOpportunity", { id, decision: "take", until: null, reason: null, note: null });
  const filed = await radar.call("radar.decideOpportunity", { id, decision: "filed", until: null, reason: null, note: null, filedOn: "2027-09-10" });
  assert.deepEqual([filed.warning, filed.opportunity.place, filed.opportunity.opportunity.filedOn, filed.opportunity.opportunity.filedFor],
    [null, "decided", "2027-09-10", { period: "2027/2028", window: { from: "2027-09-01", until: "2027-10-31" } }]);
});
