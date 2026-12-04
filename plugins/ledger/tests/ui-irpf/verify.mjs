// «IRPF» against the real server, on the native-workspace stand (variables: tests/native-workspace/README.md): the
// review plate, deductions by quarter with the IVA left in 303, a laptop from Amazon Business turned into a fixed asset
// only by the owner's button after the preview, model 100 with the advances of the AEAT archive, the year's decisions
// and «Учитывать доход из России», the text scale and no horizontal scroll at 1440, 1163 and 390 px in both themes.
// LEDGER_IRPF_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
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
  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1163, "light"], [390, "light"], [390, "dark"]]) {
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
  await annual.waitFor();
  assert.deepEqual(await metrics(annual), [
    ["Cuota", `0,00${nb}€`], ["Авансы 130", `2${nb}817,85${nb}€`], ["Итог", `2${nb}817,85${nb}€`],
  ]);
  await annual.locator(".ledger-metric").nth(2).getByText("к возврату", { exact: true }).waitFor();
  await screen.getByRole("region", { name: "Доход из России" }).getByText(/Не учитывается \(по умолчанию\)/u).waitFor();
  await widths(page, screen, "annual");

  // The year's decisions: «Учитывать доход из России» without figures asks for them; the main result stays.
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const residence = screen.getByRole("form", { name: "Резидентство 2026" });
  await residence.getByLabel(/Учитывать доход из России 2026/u).check();
  await residence.getByRole("button", { name: "Сохранить резидентство" }).click();
  await residence.getByText("Сохранено.", { exact: true }).waitFor();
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
  const foreign = screen.getByRole("region", { name: "Доход из России" });
  await foreign.getByText("Зачёт налога России (ст. 80)", { exact: true }).waitFor();
  assert.deepEqual(await metrics(screen.getByRole("region", { name: "Модель 100 · 2026" })), [
    ["Cuota", `0,00${nb}€`], ["Авансы 130", `2${nb}817,85${nb}€`], ["Итог", `2${nb}817,85${nb}€`],
  ]);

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
