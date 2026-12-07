// «Фискальный радар» R2 against the real server, on the native-workspace stand (variables: tests/native-workspace/README.md),
// with stubbed agents: the owner fills the questionnaire and sees what the agent will see, starts the search of
// opportunities, the researcher submits a synthetic scholarship through its tool, the verifier confirms the source and
// every condition, the owner sees the card with the conditions met, takes it in work and ticks the checklist; the runs
// screen opens the main chat and the run's subthread. The text scale and no horizontal scroll at 1440, 1163 and 390 px
// in both themes. LEDGER_RADAR_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { checkSpawn, listProjects, personalProjectId } from "../support/bb-projects.ts";

const shots = process.env.LEDGER_RADAR_SHOTS;
const nb = " ";
const scale = new Set([11, 12, 13, 15, 20, 22]);
const scholarship = {
  kind: "scholarship", topic: "education", title: "Стипендия на обучение (синтетика)", summary: "Компенсация платы за учёбу в государственном вузе.",
  beneficiary: "spouse", program: "Beca Equitat (sintètica)", period: "2026/2027",
  conditions: [
    { text: "Доход семьи из 2 человек ≤ 25 293 €", fact: "household_income", op: "lte", value: "2529300", who: null, members: 2, region: null, incomeYear: 2025 },
    { text: "Государственный вуз Каталонии", fact: "study_institution", op: "eq", value: "public", who: "spouse", members: null, region: "CT", incomeYear: null },
    { text: "Резидентство подтверждено", fact: "legal_residence", op: "eq", value: "yes", who: "spouse", members: null, region: null, incomeYear: null },
  ],
  benefit: { minor: "120000", text: "До 1 200 € — плата за год по профилю (синтетика)." },
  window: { from: "2026-12-01", until: "2026-12-30" }, nextWindow: null,
  documents: ["Справка о зачислении", "Справка о доходах семьи"],
  applyUrl: "https://agaur.gencat.cat/ca/beques-i-ajuts/sintetic",
  sources: [{ url: "https://dogc.gencat.cat/ca/document-del-dogc/?documentId=900001", authority: "DOGC", publicationId: "DOGC-900001",
    publishedOn: "2026-07-01", quote: "Llindar de renda familiar per a 2 membres: 25.293 euros (sintètic)." }], continues: null,
};

async function widths(page, screen, name) {
  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1163, "light"], [1163, "dark"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${name} ${width}`);
    const layout = await screen.evaluate(root => {
      const sizes = [...root.querySelectorAll("*")].filter(node => [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())
        && node.getClientRects().length).map(node => parseFloat(getComputedStyle(node).fontSize));
      const overflow = [...root.querySelectorAll("*")].filter(node => node.getBoundingClientRect().right > root.getBoundingClientRect().right + 1).length;
      return { sizes: [...new Set(sizes)], overflow };
    });
    assert.ok(layout.sizes.every(size => scale.has(size)), `шкала текста ${layout.sizes} · ${name} ${width} ${theme}`);
    assert.equal(layout.overflow, 0, `выход за край экрана · ${name} ${width} ${theme}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `radar-opportunity-${name}-${width}-${theme}.png`) });
    console.log(`PASS ${name} ${width} ${theme}: кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("возможности: анкета → запуск → находка → вердикт → «Беру в работу» → чек-лист, основной чат и субтреды, ширины", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const { harness, post, rpc, unlock } = await setup(t);
  const spawned = [];
  const mains = [];
  const opened = [];
  const pushes = [];
  harness.inspection.sdk.stub("threads.spawn", args => {
    checkSpawn(args);
    if (args.pluginMetadata?.radar?.role === "main") {
      mains.push(args);
      return { id: `main-${mains.length}`, projectId: args.projectId };
    }
    const id = `thread-${spawned.length + 1}`;
    spawned.push({ id, args });
    return { id, projectId: args.projectId };
  });
  harness.inspection.sdk.stub("threads.get", args => ({ id: args.threadId, archivedAt: null, deletedAt: null }));
  harness.inspection.sdk.stub("threads.clearContext", () => ({ ok: true }));
  harness.inspection.sdk.stub("threads.send", () => ({ ok: true, delivery: "sent", messageSequence: 1 }));
  harness.inspection.sdk.stub("threads.open", args => { opened.push(args.threadId); return { ok: true }; });
  harness.inspection.sdk.stub("projects.list", listProjects);
  harness.inspection.sdk.stub("plugins.callRpc", args => {
    if (args.pluginId !== "push-notifications") throw new Error(`unexpected ${args.pluginId}`);
    pushes.push(args.input);
    return { ok: true, channels: ["web"] };
  });
  const token = await unlock();
  const { settings } = await rpc("radar.runs", { token });
  await rpc("radar.saveSettings", { token, ...settings });
  await rpc("irpf.saveFamily", { token, marriedOn: "2025-05-10", spouseResident: true, spouseIncomeMinor: "2234567", children: [] });
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-15T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await nav.getByRole("button", { name: "Фискальный радар", exact: true }).click();
  const screen = page.locator("#body").getByRole("region", { name: "Фискальный радар", exact: true });

  // The questionnaire: the spouse's fields appear because the family questionnaire says married.
  await screen.getByRole("tab", { name: "Профиль" }).click();
  const form = screen.getByRole("form", { name: "Анкета владельца" });
  await form.getByText("Хранится только в Ledger. Брак, доход супруга(и) и дети — из анкеты семьи в «IRPF»: в браке, детей: 0.", { exact: true }).waitFor();
  // Before anything is filled: 2025 is the art. 93 year — no figure of Ledger, the gaps said beside the preview.
  const preview = screen.getByRole("region", { name: "Что увидит агент" });
  await preview.getByText("Не хватает: доход семьи за 2025 год, гражданство, вид резидентства. Условия по ним будут «нет данных» — заполните анкету до поиска.",
    { exact: true }).waitFor();
  const line = label => preview.locator(".ledger-radar-lines > div").filter({ has: page.getByText(label, { exact: true }) });
  assert.deepEqual(await line("Доход за 2025").locator("dd > span").allTextContents(),
    ["нет данных — особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет", "Источник: нет данных"]);
  assert.equal(await line("Доход за 2025").getAttribute("data-source"), "none");
  await widths(page, screen, "profile-empty");
  await form.getByLabel("Автономное сообщество").selectOption("CT");
  await form.getByLabel("Провинция").selectOption("08");
  await form.getByLabel("Муниципалитет", { exact: true }).fill("Sintètic de Mar");
  assert.equal(await form.getByRole("checkbox", { name: "Передавать название муниципалитета агенту (для муниципальных программ)" }).isChecked(), false);
  await form.getByLabel("Владелец: год рождения").fill("1984");
  await form.getByLabel("Владелец: гражданство").selectOption("non_eu");
  await form.getByLabel("Владелец: резидентство").selectOption("long_term");
  await form.getByLabel("Супруг(а): год рождения").fill("1989");
  await form.getByLabel("Супруг(а): гражданство").selectOption("eu");
  await form.getByLabel("Супруг(а): резидентство").selectOption("eu_registration");
  await form.getByLabel("Жильё: аренда или собственность").selectOption("rent");
  await form.getByLabel("Год договора аренды").fill("2021");
  await form.getByLabel("Платёж за аренду в месяц, €").fill("1137");
  await form.getByRole("button", { name: "Добавить учёбу" }).click();
  const study = form.getByRole("group", { name: "Учёба №1" });
  await study.getByLabel("Кто учится").selectOption("spouse");
  await study.getByLabel("Уровень").selectOption("master");
  await study.getByLabel("С учебного года (первый год)").fill("2025");
  await study.getByLabel("Плата в год, €").fill("1543,21");
  await form.getByRole("checkbox", { name: "Учёба", exact: true }).check();
  await form.getByRole("button", { name: "Сохранить анкету" }).click();
  await form.getByText("Анкета сохранена.", { exact: true }).waitFor();
  await preview.getByText(`аренда, договор 2020–2024, 1${nb}000–1${nb}250${nb}€ в месяц`, { exact: true }).waitFor();
  await preview.getByText(`супруг(а): государственный вуз, Каталония, магистратура, с 2025/2026, 1${nb}000–2${nb}000${nb}€ в год`, { exact: true }).waitFor();
  assert.equal(await preview.getByText("1137", { exact: false }).count(), 0);
  await preview.getByText("Каталония, провинция Barcelona, муниципалитет задан (название не передаётся)", { exact: true }).waitFor();
  await preview.getByText("Задание агенту целиком", { exact: true }).click();
  const task = await preview.locator("pre").textContent();
  assert.ok(task.includes("\"municipalitySet\":true") && !task.includes("Sintètic de Mar"), "задание без названия муниципалитета");
  // The income of 2025 is still missing: said before the search is started.
  await screen.getByRole("tab", { name: /^Возможности/u }).click();
  const gap = "Не хватает: доход семьи за 2025 год. Условия по ним будут «нет данных» — заполните анкету до поиска.";
  await screen.getByText(gap, { exact: true }).waitFor();
  // The owner's word for 2025: a 5 000 € range, the source «анкета», no gap left.
  await screen.getByRole("tab", { name: "Профиль" }).click();
  await form.getByLabel("Доход семьи: год").fill("2025");
  await form.getByLabel("Доход семьи за год, €").fill("22345,67");
  await form.getByRole("button", { name: "Сохранить анкету" }).click();
  await form.getByText("Анкета сохранена.", { exact: true }).waitFor();
  await preview.getByText(`семья 20${nb}000–25${nb}000${nb}€ (со слов владельца), расчёта Ledger нет — особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет`,
    { exact: true }).waitFor();
  assert.equal(await line("Доход за 2025").locator(".ledger-radar-source").textContent(), "Источник: анкета");
  assert.equal(await preview.getByText("Не хватает:", { exact: false }).count(), 0);
  await widths(page, screen, "profile");

  // The search: started by hand, the researcher in a subthread of the main chat.
  await screen.getByRole("tab", { name: /^Возможности/u }).click();
  await screen.getByText("Новых подтверждённых возможностей нет.", { exact: true }).waitFor();
  assert.equal(await screen.getByText(gap, { exact: true }).count(), 0);
  await screen.getByRole("status", { name: "Ledger ничего не подаёт" }).waitFor();
  await screen.getByRole("button", { name: "Запустить поиск сейчас" }).click();
  await screen.getByText("Поиск запущен.", { exact: true }).waitFor();
  assert.deepEqual([mains.length, spawned.length, spawned[0].args.title, spawned[0].args.parentThreadId], [1, 1, "Радар · возможности · исследователь · 15.12.2026",
    "main-1"]);
  const data = JSON.parse(spawned[0].args.prompt.split("\n").at(-1));
  assert.deepEqual(Object.keys(data), ["reply", "allowedDomains", "profile", "knownOpportunities", "declined", "recheck"]);
  const requestOf = index => spawned[index].args.pluginMetadata.radar.requestId;
  const call = (name, input, index) => harness.behavior.callAgentTool(name, input, { threadId: spawned[index].id, projectId: personalProjectId });
  assert.equal(await call("ledger_radar_opportunities", { requestId: requestOf(0), opportunities: [scholarship], final: true }, 0), "Принято 1, дублей 0, отклонено 0.");
  const runs = await rpc("radar.runs", { token: await unlock() });
  const [proposal] = runs.runs[0].proposals;
  assert.equal(await call("ledger_radar_opportunity_verdicts", { requestId: requestOf(1), final: true, verdicts: [{ proposalId: proposal.id,
    verdict: "confirmed", note: "Открыл bases.", sources: [{ url: scholarship.sources[0].url, opened: true, confirms: true, note: "Совпадает." }],
    conditions: [0, 1, 2].map(index => ({ index, confirms: true, note: index === 0 ? "Порог для 2 членов семьи." : "" })) }] }, 1), "Подтверждено 1, отклонено 0.");
  assert.deepEqual(pushes, [{ title: "Радар: окно подачи закрывается через 15 дн.", body: scholarship.title }]);

  await nav.getByRole("button", { name: "Налоги Испании", exact: true }).click();
  await nav.getByRole("button", { name: "Фискальный радар", exact: true }).click();
  const reloaded = page.locator("#body").getByRole("region", { name: "Фискальный радар", exact: true });
  await reloaded.getByRole("tab", { name: /^Возможности/u }).click();
  const queue = reloaded.getByRole("region", { name: "Очередь возможностей" });
  const card = queue.getByRole("article", { name: scholarship.title });
  await card.getByText("стипендия · супруге(у) · Beca Equitat (sintètica), 2026/2027", { exact: true }).waitFor();
  await card.getByText("с 01.12.2026 по 30.12.2026", { exact: true }).waitFor();
  await card.getByText("Все условия выполнены по профилю", { exact: true }).waitFor();
  const conditions = card.getByRole("list", { name: "Условия" });
  assert.deepEqual((await conditions.getByRole("listitem").allTextContents()).map(text => text.replace(/\s+/gu, " ").trim()), [
    "✓Доход семьи из 2 человек ≤ 25 293 € — выполнено · проверяющий: Порог для 2 членов семьи.",
    "✓Государственный вуз Каталонии — выполнено", "✓Резидентство подтверждено — выполнено"]);
  await card.getByText(`1${nb}200,00${nb}€`, { exact: true }).waitFor();
  await card.getByText("Источники и проверка: 1", { exact: true }).click();
  await card.getByText("Проверяющий: открыл, подтверждает — Совпадает.", { exact: true }).waitFor();
  assert.deepEqual(await card.getByRole("button").allTextContents(), ["Беру в работу", "Не подходит", "Отложить"]);
  await widths(page, reloaded, "queue");

  // In work: the checklist of documents.
  await card.getByRole("button", { name: "Беру в работу" }).click();
  const working = reloaded.getByRole("region", { name: "В работе" }).getByRole("article", { name: scholarship.title });
  const checklist = working.getByRole("group", { name: "Документы" });
  await checklist.getByLabel("Справка о доходах семьи").click();
  await page.waitForFunction(() => document.querySelectorAll("input[type=checkbox]:checked").length === 1);
  const stored = await rpc("radar.opportunity", { token: await unlock(), id: (await rpc("radar.opportunities", { token: await unlock() })).inProgress[0].opportunity.id });
  assert.deepEqual([stored.place, stored.opportunity.checklist], ["in_progress", [false, true]]);
  assert.deepEqual(await working.getByRole("button").allTextContents(), ["Подано", "Не подходит"]);
  await widths(page, reloaded, "in-progress");

  // The runs: the main chat and the run's subthreads open in BB.
  await reloaded.getByRole("tab", { name: "Запуски и источники" }).click();
  await reloaded.getByRole("button", { name: "Основной чат" }).click();
  await reloaded.getByText(/^15\.12\.2026 11:00 · вручную · готово · предложено 1, подтверждено 1, отклонено 0$/u).click();
  await reloaded.getByRole("button", { name: /^Субтред: исследователь/u }).click();
  await page.waitForFunction(() => true);
  assert.deepEqual(opened.slice(0, 2), ["main-1", "thread-1"]);
  await widths(page, reloaded, "runs");

  // R3: a missed window with the expected next one, a deduction whose conditions the verifier found incomplete, and the
  // deduction beside the estimate of model 100 (shown, never applied).
  const deduction = { ...scholarship, kind: "deduction_regional", topic: "deduction", title: "Вычет за аренду (синтетика)", beneficiary: "family",
    summary: "Автономный вычет за аренду жилья.", program: "Deducció lloguer (sintètica)", period: "2026",
    conditions: [{ text: "Аренда жилья", fact: "housing", op: "eq", value: "rent", who: null, members: null, region: null, incomeYear: null }],
    benefit: { minor: "30000", text: "До 300 € (синтетика)." }, window: { from: "2026-04-01", until: "2027-06-30" }, documents: ["Договор аренды"],
    sources: [{ ...scholarship.sources[0], url: "https://dogc.gencat.cat/ca/document-del-dogc/?documentId=900030", publicationId: "DOGC-900030" }] };
  const missed = { ...scholarship, title: "Стипендия магистратуры (синтетика)", program: "Beca Màster (sintètica)",
    window: { from: "2026-09-15", until: "2026-10-30" }, nextWindow: { from: "2027-09-01", until: "2027-10-31", estimated: true },
    sources: [{ ...scholarship.sources[0], url: "https://dogc.gencat.cat/ca/document-del-dogc/?documentId=900031", publicationId: "DOGC-900031" }] };
  await rpc("radar.runOpportunities", { token: await unlock() });
  const researcher = spawned.length - 1;
  assert.equal(await call("ledger_radar_opportunities", { requestId: requestOf(researcher), opportunities: [deduction, missed], final: true }, researcher),
    "Принято 2, дублей 0, отклонено 0.");
  const verifier = spawned.length - 1;
  const second = (await rpc("radar.runs", { token: await unlock() })).runs[0].proposals;
  const ruling = item => ({ proposalId: second.find(row => row.title === item.title).id, verdict: "confirmed", note: "Открыл bases.",
    sources: [{ url: item.sources[0].url, opened: true, confirms: true, note: "" }], conditions: item.conditions.map((_, index) => ({ index, confirms: true, note: "" })) });
  assert.equal(await call("ledger_radar_opportunity_verdicts", { requestId: requestOf(verifier), final: true, verdicts: [
    { ...ruling(deduction), conditionsComplete: false, missingConditions: ["Залог по договору внесён в INCASÒL (синтетика)"] },
    { ...ruling(missed), conditionsComplete: true, missingConditions: [] }] }, verifier), "Подтверждено 2, отклонено 0.");
  await nav.getByRole("button", { name: "Налоги Испании", exact: true }).click();
  await nav.getByRole("button", { name: "Фискальный радар", exact: true }).click();
  const again = page.locator("#body").getByRole("region", { name: "Фискальный радар", exact: true });
  await again.getByRole("tab", { name: /^Возможности/u }).click();
  const incomplete = again.getByRole("region", { name: "Очередь возможностей" }).getByRole("article", { name: deduction.title });
  await incomplete.getByRole("status", { name: "Условия перечислены не полностью" })
    .getByText(/^Условия перечислены не полностью: Залог по договору внесён в INCASÒL \(синтетика\)\./u).waitFor();
  await incomplete.getByText("Не хватает данных для части условий", { exact: true }).waitFor();
  await again.getByText("Упущенные: 1", { exact: true }).click();
  await again.getByRole("article", { name: missed.title }).getByText("Следующее окно: обычно сентябрь–октябрь 2027 (по прошлому году)", { exact: true }).waitFor();
  await widths(page, again, "r3-missed");

  await nav.getByRole("button", { name: "IRPF", exact: true }).click();
  const irpf = page.locator("#body").getByRole("region", { name: "IRPF", exact: true });
  await irpf.getByRole("tab", { name: "Модель 100" }).click();
  const radarLine = irpf.getByRole("region", { name: "Радар: возможные вычеты, не учтённые в оценке" });
  await radarLine.getByText(deduction.title, { exact: true }).waitFor();
  await radarLine.getByText("ожидает решения · период 2026 · условия перечислены не полностью", { exact: true }).waitFor();
  await radarLine.getByText(`300,00${nb}€ — оценка агента, Ledger не проверял`, { exact: true }).waitFor();
  assert.equal(await radarLine.getByText(scholarship.title, { exact: true }).count(), 0);
  await widths(page, irpf, "r3-irpf");
  assert.deepEqual(errors, []);
});
