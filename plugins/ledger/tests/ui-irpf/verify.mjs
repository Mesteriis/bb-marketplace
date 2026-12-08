// «IRPF» against the real server, on the native-workspace stand (variables: tests/native-workspace/README.md): the
// review plate, deductions by quarter with the IVA left in 303, a laptop from Amazon Business turned into a fixed asset
// only by the owner's button after the preview, model 100 with the advances of the AEAT archive, the year's decisions
// the switch «Учитывать в расчётах» on «Россия и резидентство», НДФЛ and ЭКОС by synthetic payslips, the text scale and no horizontal scroll at 1440, 1280, 1163 and 390 px in both themes.
// LEDGER_IRPF_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { cbrXml } from "../russia-tax/cbr-bank.ts";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_IRPF_SHOTS;
const nb = "\u00a0";
const scale = new Set([11, 12, 13, 15, 20, 22]);

async function seed(rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const { id } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  const content = ["id,date,amount,currency,description",
    "lap,2026-07-01,-1815.00,EUR,AMAZON BUSINESS EU SARL",
    "s1,2026-10-05,-200.00,EUR,SYNTHCLOUD INC · Tarjeta •• 1111"].join("\n") + "\n";
  const preview = await call("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: [{ account: id, id: "lap" }, { account: id, id: "s1" }], sphere: "business" });
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "inv-lap", supplier: "AMAZON BUSINESS EU SARL",
    category: "equipment", date: "2026-07-01", minor: "181500", currency: "EUR", basis: "Portátil (sintético)",
    vat: { baseMinor: "150000", rate: "21", vatMinor: "31500" } } });
  await call("expenses.linkSpent", { projectId: "_general", expenseId: "inv-lap", spent: { account: id, operationId: "lap" } });
  const pdf = data => Buffer.from(data).toString("base64");
  // The 130 of the II quarter is filed: the period through 30.06.2026 is closed.
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "2T" });
  await call("taxArchive.add", { kind: "document", id: "doc-130", periodId: "per-3t", name: "130.pdf", contentType: "application/pdf",
    issuedOn: "2026-10-20", contentBase64: pdf("%PDF-130") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-130", periodId: "per-3t", documentId: "doc-130", model: "130",
    formVersion: "2026", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("taxArchive.add", { kind: "payment", id: "pay-130", periodId: "per-3t", documentId: "doc-130", declarationId: "dec-130",
    paidOn: "2026-10-20", minor: "281785", reference: "NRC-SYNTH" });
}

const metrics = region => region.locator(".ledger-metric").evaluateAll(items => items.map(item =>
  [item.querySelector("dt").textContent, item.querySelector("dd").textContent]));

async function widths(page, screen, name) {
  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1280, "light"], [1163, "light"], [390, "light"], [390, "dark"]]) {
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
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `irpf-${name}-${width}-${theme}.png`) });
    console.log(`PASS ${name} ${width} ${theme}: кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

test("IRPF: вычеты по кварталам, основное средство по кнопке с предпросмотром, модель 100, решения года, ширины", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-04T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  await body.locator('[data-envelope="taxes"]').waitFor();

  await page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name: "IRPF", exact: true }).click();
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("status", { name: "Оценка, ждёт PBA" }).waitFor();
  const summary = screen.getByRole("region", { name: "Вычеты IRPF 2026" });
  await summary.waitFor();
  assert.deepEqual(await metrics(summary), [
    ["Расходы", `1${nb}700,00${nb}€`], ["Амортизация", `0,00${nb}€`], ["Всего вычетов", `1${nb}700,00${nb}€`],
  ]);
  const table = screen.getByRole("table", { name: "Вычеты по кварталам" });
  await table.getByText(`III квартал · расходы 1${nb}500,00${nb}€ · амортизация 0,00${nb}€`, { exact: true }).waitFor();
  await table.getByText("Похоже на оборудование от 300 € — проверьте: амортизировать как основное средство?", { exact: true }).waitFor();
  await screen.getByRole("status", { name: "Что проверить" }).getByText("Похоже на оборудование: 1 расход — проверьте, не амортизировать ли.",
    { exact: true }).waitFor();
  await widths(page, screen, "deductions");

  // The owner turns the laptop into a fixed asset: preview first, nothing saved until the button.
  await screen.getByRole("tab", { name: /Основные средства/u }).click();
  await screen.getByText("Основных средств пока нет: расходы вычитаются целиком.", { exact: true }).waitFor();
  const candidates = screen.getByRole("region", { name: "Кандидаты в основные средства" });
  await candidates.getByRole("button", { name: "Амортизировать: AMAZON BUSINESS EU SARL" }).click();
  const form = candidates.getByRole("form", { name: "Основное средство из расхода: AMAZON BUSINESS EU SARL" });
  await form.getByLabel("Что это").fill("Ноутбук (синтетика)");
  await form.getByRole("button", { name: "Показать эффект" }).click();
  const effect = await form.getByRole("status", { name: "Эффект" }).textContent();
  assert.match(effect, /амортизация 2026 \+196,60/u);
  await widths(page, screen, "assets-preview");
  await form.getByRole("button", { name: "Это оборудование — амортизировать" }).click();
  const register = screen.getByRole("table", { name: "Реестр основных средств" });
  await register.getByText("Ноутбук (синтетика)", { exact: true }).waitFor();
  await register.getByText(`196,60${nb}€`, { exact: true }).waitFor();
  await screen.getByText("Кандидатов нет.", { exact: true }).waitFor();
  await widths(page, screen, "assets");

  await screen.getByRole("tab", { name: "Вычеты" }).click();
  assert.deepEqual(await metrics(screen.getByRole("region", { name: "Вычеты IRPF 2026" })), [
    ["Расходы", `200,00${nb}€`], ["Амортизация", `196,60${nb}€`], ["Всего вычетов", `396,60${nb}€`],
  ]);

  // Model 100: no income in this profile — the filed 130 comes back.
  await screen.getByRole("tab", { name: "Модель 100" }).click();
  const annual = screen.getByRole("region", { name: "Модель 100 · 2026" });
  // K2b, check 1, finding 3: where model 100 comes from — one quiet line under its figures.
  await screen.locator('p[data-source]').getByText("Источник: книги учёта", { exact: true }).waitFor();
  await annual.waitFor();
  assert.deepEqual(await metrics(annual), [
    ["Cuota", `0,00${nb}€`], ["Авансы 130", `2${nb}817,85${nb}€`], ["Итог", `2${nb}817,85${nb}€`],
  ]);
  await annual.locator(".ledger-metric").nth(2).getByText("к возврату", { exact: true }).waitFor();
  // The owner's decision of 06.12.2026: income from Russia is not counted; the main screen says so, nothing else.
  await screen.getByRole("region", { name: "Доход из России" }).getByText("По решению владельца от 06.12.2026 доход из России в испанских расчётах не учитывается. Справочно — во вкладке «Россия и резидентство».", { exact: true }).waitFor();
  await widths(page, screen, "annual");

  // The year's figures of Russia (no payslips in this profile): a reference line, the main result stays.
  await screen.getByRole("tab", { name: "Решения года" }).click();
  await screen.getByRole("form", { name: "Резидентство 2026" }).waitFor();
  const decisions = screen.getByRole("form", { name: "Решения 2026 года" });
  await decisions.getByLabel("Доход из России за год, €").fill("20 000");
  await decisions.getByRole("button", { name: "Сохранить решения" }).click();
  await decisions.getByText("Доход из России: укажите доход и налог в EUR.", { exact: true }).waitFor();
  await decisions.getByLabel("Налог, уплаченный в России, €").fill("2 600");
  await decisions.getByLabel("Источник сумм России").fill("Синтетика: справка");
  await decisions.getByRole("button", { name: "Сохранить решения" }).click();
  await decisions.getByText("Сохранено.", { exact: true }).waitFor();
  await widths(page, screen, "settings");
  await screen.getByRole("tab", { name: "Модель 100" }).click();
  // The reference totals with Russia are no longer on the main screen of the estimate.
  const foreign = screen.getByRole("region", { name: "Доход из России" });
  await foreign.getByText(/^По решению владельца от 06\.12\.2026/u).waitFor();
  assert.equal(await screen.getByRole("region", { name: "Модель 100 · 2026" }).getByText(/ст\. 80|Итог с Россией/u).count(), 0);
  const unchanged = [["Cuota", `0,00${nb}€`], ["Авансы 130", `2${nb}817,85${nb}€`], ["Итог", `2${nb}817,85${nb}€`]];
  assert.deepEqual(await metrics(screen.getByRole("region", { name: "Модель 100 · 2026" })), unchanged);

  // «Учитывать в расчётах» on the tab «Россия и резидентство»: a warning first, then the journal; only model 100 changes.
  await screen.getByRole("tab", { name: "Россия и резидентство" }).click();
  const russia = screen.getByRole("region", { name: "Доход из России в модели 100" });
  await screen.getByText("За 2026 год расчётных листков нет: НДФЛ не считается.", { exact: true }).waitFor();
  await russia.getByLabel("Учитывать в расчётах 2026 года").click();
  const dialog = page.getByRole("dialog", { name: "Учитывать Россию в расчётах?" });
  await dialog.getByText(/это противоречит решению от 06\.12\.2026.*Цель 130, конверты и кешфлоу не меняются/u).waitFor();
  // No variant of the credit is chosen in advance: «Включить» waits for one.
  assert.equal(await dialog.getByRole("button", { name: "Включить" }).isDisabled(), true);
  await dialog.getByLabel("Без зачёта", { exact: true }).check();
  await dialog.getByRole("button", { name: "Включить" }).click();
  await russia.getByText("Включено: без зачёта.", { exact: true }).waitFor();
  // On: nothing is turned off silently — the warning names the decision.
  await russia.getByText("Включён учёт дохода из России за 2026 — противоречит решению от 06.12.2026. Решение за владельцем: выключить — во вкладке «Россия и резидентство».", { exact: true }).waitFor();
  assert.equal(await russia.getByLabel("Учитывать в расчётах 2026 года").isChecked(), true);
  // The reference totals and the lawyers' question: folded, on this tab only.
  await russia.getByText("Справочно: если бы доход из России учитывался", { exact: true }).click();
  await russia.getByText(/^Вопрос юристам:/u).waitFor();
  await russia.getByText("Журнал выключателя", { exact: true }).click();
  await russia.getByText(/^04\.12\.2026 10:00 UTC — включено, без зачёта$/u).waitFor();
  const withRussia = await russia.locator('[data-line="result"][data-variant="none"] dd').textContent();
  assert.notEqual(withRussia, await russia.locator('[data-line="result"][data-variant="art80"] dd').textContent());
  await widths(page, screen, "russia");
  await screen.getByRole("tab", { name: "Модель 100" }).click();
  const after = await metrics(screen.getByRole("region", { name: "Модель 100 · 2026" }));
  assert.deepEqual(after.slice(0, 2), unchanged.slice(0, 2));
  assert.notEqual(after[2][1], unchanged[2][1]);
  // The main result of model 100 is the one with Russia shown on its tab.
  assert.equal(after[2][1], withRussia.replace("−", ""));
  const credit = screen.getByRole("region", { name: "Расчёт модели 100" }).locator('[data-line="credit"]');
  await credit.getByText("Deducción por doble imposición internacional (art. 80 LIRPF)", { exact: true }).waitFor();
  assert.equal(await credit.locator("dd").textContent(), `0,00${nb}€`);
  await screen.getByRole("region", { name: "Доход из России" }).getByRole("status", { name: "Учёт дохода из России включён" })
    .getByText(/противоречит решению от 06\.12\.2026/u).waitFor();

  // 2027: the advance rate waits for PBA.
  await screen.getByRole("button", { name: "Следующий год" }).click();
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const next = screen.getByRole("form", { name: "Решения 2027 года" });
  assert.equal(await next.getByLabel("Ставка аванса 130").inputValue(), "");
  await next.getByText(/зависит от оборота за\s+2025 год/u).waitFor();
  assert.deepEqual(errors, []);
});

test("IRPF: пустой профиль — пустые состояния, без ошибок", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const { post, rpc } = await setup(t);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-04T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name: "IRPF", exact: true }).click();
  const screen = page.locator("#body").getByRole("region", { name: "IRPF", exact: true });
  await screen.getByText("За год нет деловых расходов autónomo.", { exact: true }).waitFor();
  await screen.getByRole("tab", { name: /Основные средства/u }).click();
  await screen.getByText("Основных средств пока нет: расходы вычитаются целиком.", { exact: true }).waitFor();
  await screen.getByRole("tab", { name: "Модель 100" }).click();
  await screen.getByRole("region", { name: "Модель 100 · 2026" }).waitFor();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
  }
  assert.deepEqual(errors, []);
});

test("IRPF: порог escaso valor — закон, закрытый период, версия владельца с «применить с даты», ширины", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-04T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name: "IRPF", exact: true }).click();
  const screen = page.locator("#body").getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: /Основные средства/u }).click();
  const block = screen.getByRole("region", { name: "Порог escaso valor" });
  const table = block.getByRole("table", { name: "Версии порога escaso valor" });
  await table.getByText("LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", { exact: true }).waitFor();
  await table.getByText(`300,00${nb}€`, { exact: true }).waitFor();
  await block.getByText(/Закрыто по 30\.06\.2026/u).waitFor();

  await block.getByRole("button", { name: "Добавить версию порога" }).click();
  const form = block.getByRole("form", { name: "Новая версия порога" });
  await form.getByLabel("Действует с").fill("01.06.2026");
  await form.getByLabel("Порог за единицу, €").fill("600");
  await form.getByLabel("Основание приоритета").fill("Синтетика: письмо gestoría");
  await form.getByLabel("Источник").fill("Синтетика: решение владельца");
  await form.getByRole("button", { name: "Показать эффект" }).click();
  const effect = form.getByRole("status", { name: "Что изменит версия" });
  await effect.getByText(/не раньше 01\.07\.2026/u).waitFor();
  assert.equal(await form.getByRole("button", { name: "Показать эффект" }).isDisabled(), true);
  await widths(page, screen, "rules-refused");
  await form.getByLabel("Применить с даты").fill("01.07.2026");
  await form.getByRole("button", { name: "Показать эффект" }).click();
  await form.getByRole("status", { name: "Что изменит версия" }).getByText(/Закрытые периоды не меняются\./u).waitFor();
  await form.getByRole("button", { name: "Добавить версию" }).click();
  await table.getByText("владелец", { exact: true }).waitFor();
  await table.getByText(`600,00${nb}€`, { exact: true }).waitFor();
  await table.getByText("по дате ввода с 01.07.2026", { exact: true }).waitFor();
  await table.getByText("применяется с 01.07.2026", { exact: true }).waitFor();
  await table.getByText("по налоговому периоду 2015 и далее", { exact: true }).waitFor();
  await widths(page, screen, "rules");
  assert.deepEqual(errors, []);
});

// The Bank of Russia's daily rates of 30.10.2026 (synthetic copy of billing-fx): EUR 89,8167 ₽, served for every day.
const monthNames = ["ЯНВАРЬ", "ФЕВРАЛЬ", "МАРТ", "АПРЕЛЬ", "МАЙ", "ИЮНЬ", "ИЮЛЬ", "АВГУСТ", "СЕНТЯБРЬ", "ОКТЯБРЬ", "НОЯБРЬ", "ДЕКАБРЬ"];
const monthShort = ["янв.", "февр.", "март", "апр.", "май", "июнь", "июль", "авг.", "сент.", "окт.", "нояб.", "дек."];
/** A synthetic 1C payslip of 2026: 300 000 ₽ accrued, НДФЛ 41 000 ₽ (29 000 ₽ in November), paid on the 5th of the next month. */
const payslip = month => {
  const ndfl = month === 11 ? `29${nb}000,00` : `41${nb}000,00`;
  const next = `05.${String(month + 1).padStart(2, "0")}.26`;
  return [`РАСЧЕТНЫЙ ЛИСТОК ЗА ${monthNames[month - 1]} 2026`, `Начислено: 300${nb}000,00 Удержано: ${ndfl}`,
    `Оплата по окладу ${monthShort[month - 1]} 2026 300 000,00 НДФЛ ${monthShort[month - 1]} 2026 ${ndfl}`,
    `К выплате: 259${nb}000,00 Выплачено: 259${nb}000,00`,
    `Зарплата за месяц (Банк, вед. № ${month} от ${next}) ${monthShort[month - 1]} 2026 259 000,00`];
};

test("IRPF: Россия и резидентство — НДФЛ по листкам с недоудержанием, ЭКОС в рублях и евро по курсу ЦБ, ширины", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const original = globalThis.fetch;
  // The bank answers a day with that day's rates, never a later date (review 1 of small slice 10).
  t.mock.method(globalThis, "fetch", async (url, init) => String(url).startsWith("https://www.cbr.ru/")
    ? new Response(cbrXml(/date_req=(\d{2})\/(\d{2})\/(\d{4})/u.exec(String(url)).slice(1).join(".")), { status: 200 }) : original(url, init));
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный работодатель" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "employment-account" });
  // January–November; the November payslip shows 12 000 ₽ less НДФЛ. 4.12.2026: November is closed, its payslip is in.
  for (let month = 1; month <= 11; month++) await call("registry.employment.upload", { clientId: "client", contractId: "employment",
    id: `slip-${month}`, type: "payslip", year: 2026, month, name: "synthetic.pdf", contentType: "application/pdf",
    contentBase64: Buffer.from(payslipPdf(payslip(month))).toString("base64") });
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-04T10:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name: "IRPF", exact: true }).click();
  const screen = page.locator("#body").getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Россия и резидентство" }).click();
  // The first read parses the payslips (seconds on a cold profile): the tab shows its loading state meanwhile.
  await screen.getByRole("status", { name: "Справочно" }).waitFor({ timeout: 30_000 });
  const ndfl = screen.getByRole("region", { name: "НДФЛ 2026", exact: true });
  await ndfl.getByRole("table", { name: "НДФЛ по месяцам" }).waitFor();
  // 3 300 000 ₽ by the scale of art. 224 p. 3.1: 2 400 000 × 13 % + 900 000 × 15 % = 447 000 ₽; withheld 439 000 ₽.
  assert.deepEqual(await metrics(ndfl), [
    ["База", `3${nb}300${nb}000,00${nb}₽`], ["Удержано", `439${nb}000,00${nb}₽`], ["По правилу", `447${nb}000,00${nb}₽`],
    ["Разница", `8${nb}000,00${nb}₽`],
  ]);
  await ndfl.getByText(/шкала ст\. 224 п\. 3\.1 НК РФ/u).first().waitFor();
  // Small slice 10: the rates are stored by their own step. None yet here (the payslips came after the start): the line
  // says so, «Обновить курсы ЦБ» fills the eleven days, and the euros below read them.
  const cbrRates = screen.getByRole("region", { name: "Курсы ЦБ РФ" });
  await cbrRates.getByText("Курсы евро ЦБ РФ в Ledger: пока нет. Их запрашивает фоновый шаг при старте и раз в час.", { exact: true }).waitFor();
  await cbrRates.getByRole("button", { name: "Обновить курсы ЦБ", exact: true }).click();
  // November's salary is paid on 05.12.2026, after today (04.12): its day is not asked yet (review 1 of small slice 10) —
  // ten days, and the year incomplete until the 5th.
  await cbrRates.getByText("Курсы евро ЦБ РФ в Ledger: 10 дн. Последний запуск 04.12.2026: получено 10, осталось 0.", { exact: true }).waitFor();
  const spain = screen.getByRole("region", { name: "Доход из России в модели 100" });
  await spain.getByText("Справочно: если бы доход из России учитывался", { exact: true }).click();
  const rates = spain.getByRole("table", { name: "Пересчёт в евро по месяцам" });
  await rates.getByText("ЦБ РФ на 05.02.2026", { exact: true }).first().waitFor();
  // 300 000 ₽ / 89,8167 = 3 340,14 €: rubles and euros in separate columns, never one sum.
  await rates.getByText(`3${nb}340,14${nb}€`, { exact: true }).first().waitFor();
  const income = await metrics(spain);
  // Ten months in euros: 10 × 3 340,14 = 33 401,40 € (November's day has not come).
  assert.deepEqual(income.slice(0, 2), [["Доход, ₽", `3${nb}300${nb}000,00${nb}₽`], ["Доход, €", `33${nb}401,40${nb}€`]]);
  await widths(page, screen, "russia-payslips");
  assert.deepEqual(errors, []);
});
