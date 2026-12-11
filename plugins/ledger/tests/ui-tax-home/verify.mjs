// «Сводка» of the area «Налоги» against the real server, on the native-workspace stand (variables:
// tests/native-workspace/README.md). The seed and the clock are those of tests/ui-cashflow/verify.mjs, whose literals the
// tax target was proven on: Ledger estimates the III quarter at 2 872,21 €, a tax payment of 2 817,85 € cannot be put
// against it for sure. LEDGER_TAXHOME_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_TAXHOME_SHOTS;
const nb = " ";
const scale = new Set([11, 12, 13, 15, 20, 22, 27]);

async function seed(bb, rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const { id: business } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  const content = ["id,date,amount,currency,description", "inc1,2026-08-10,15116.90,EUR,Synthetic Client invoice 1",
    "tax1,2026-10-20,-2817.85,EUR,Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111"].join("\n") + "\n";
  const preview = await call("accounts.previewImport", { id: business, format: "csv", content });
  await call("accounts.applyImport", { id: business, format: "csv", content, confirmation: preview.token });
  const db = bb.storage.database();
  db.prepare(`INSERT INTO ledger_bank_payments (account, id, archive, year, number, net_minor, fee_minor, token, receipt)
    VALUES (?, 'inc1', 'synthetic', 2026, 1, '1511690', '0', ?, 'Синтетика')`).run(business, "0".repeat(64));
  db.prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)").run(business, "EUR", "main", "2026-12-02", "300000");
}

test("сводка налогов: три цифры, календарь, покрытие резерва, пути в разделы", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(bb, rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath + "/taxHome");
  await page.setViewportSize({ width: 1440, height: 1150 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Сводка");
  const body = page.locator("#body");
  const home = body.getByRole("region", { name: "Сводка налогов" });
  await home.locator(".ledger-taxhome-value").first().waitFor();
  // The area opens on the digest; no context bar above it.
  assert.deepEqual(await body.getByRole("navigation", { name: "Подразделы" }).locator('[aria-current="page"]').allTextContents(), ["Сводка"]);
  assert.equal(await page.getByRole("region", { name: "Контекст расчётов" }).count(), 0);

  // The year's advance of model 130 is 2 872,21 €; the account holds 3 000,00 €, so all of it is set aside. No 130
  // payment is known for sure; the tax charge of 2 817,85 € stands apart.
  assert.deepEqual(await home.locator(".ledger-taxhome-figure").evaluateAll(cards => cards.map(card =>
    [card.querySelector(".ledger-taxhome-label").textContent, card.querySelector(".ledger-taxhome-value").textContent])), [
    ["Зарезервировано", `2${nb}872,21${nb}€`], ["Прогноз к уплате", `2${nb}872,21${nb}€`], ["Уплачено за год", "нет данных об уплате"]]);
  await home.getByText(`Другие налоговые платежи, не отнесены к 130: 2${nb}817,85${nb}€`, { exact: true }).waitFor();
  await home.getByText("Оценка, ждёт бухгалтера", { exact: true }).waitFor();
  await home.getByText("Россия: Налогов нет: НДФЛ удерживает работодатель.", { exact: true }).waitFor();

  // The calendar: the III quarter «требует сверки», the IV accrues, IVA has no data.
  const calendar = home.getByRole("region", { name: "Календарь обязательств" });
  assert.deepEqual(await calendar.locator("li").evaluateAll(rows => rows.map(row =>
    [row.querySelector(".ledger-taxhome-row-text").textContent, row.querySelector(".ledger-taxhome-row-value").textContent, row.dataset.tone])), [
    ["Требует сверки: III квартал 2026, срок 20.10.2026", `2${nb}872,21${nb}€`, "warning"],
    ["Начислено за IV квартал на сегодня, срок 01.02.2027", `0,00${nb}€`, "neutral"],
    ["IVA не считается: нет данных", "нет данных", "neutral"]]);
  // The coverage: everything owed is on the account.
  const coverage = home.getByRole("region", { name: "Покрытие резерва" });
  assert.equal(await coverage.getByRole("progressbar", { name: "Покрытие резерва" }).getAttribute("aria-valuenow"), "100");
  assert.deepEqual(await coverage.locator("dl > div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent])),
    [["Отложено", `2${nb}872,21${nb}€`], ["Нужно к сроку", `2${nb}872,21${nb}€`], ["Откладывать в месяц", `0,00${nb}€`]]);
  await coverage.getByText("Откладывать не нужно: к 01.02.2027 на счёте autónomo хватает", { exact: true }).waitFor();

  // The prototype's row at 1440: the calendar 1.9 of the coverage; three figures in a row.
  const ratio = Math.round((await calendar.boundingBox()).width / (await coverage.boundingBox()).width * 100) / 100;
  assert.equal(ratio, 1.9);
  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1163, "light"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    const facts = await home.evaluate(root => {
      const cards = [...root.querySelectorAll(".ledger-taxhome-figure")].map(node => node.getBoundingClientRect());
      const sizes = [...root.querySelectorAll("*")].filter(node => [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())
        && node.getClientRects().length).map(node => parseFloat(getComputedStyle(node).fontSize));
      const controls = [...root.querySelectorAll("button")].map(node => node.getBoundingClientRect().height);
      return { row: cards.every(card => Math.abs(card.top - cards[0].top) < 1), sizes: [...new Set(sizes)], tallest: Math.max(...controls), lowest: Math.min(...controls) };
    });
    if (width >= 1163) assert.equal(facts.row, true, `три цифры в ряд · ${width}`);
    if (width === 390) assert.equal(facts.row, false, "цифры друг под другом · 390");
    assert.ok(facts.sizes.every(size => scale.has(size)), `шкала текста ${facts.sizes} · ${width} ${theme}`);
    if (width >= 1163) assert.ok(facts.tallest <= 30, `элементы управления не выше 30 px: ${facts.tallest}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `taxhome-${width}-${theme}.png`) });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W4). At 2560 px the page is the pane less
  // its gutters (2283 px); the area's sections stand in a 460 px column 14 px from the centre and on the figures' level,
  // the calendar and the reserve under the figures in the centre of 1809 px. At 1440 px the list is under them, as before.
  const place = () => page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const [figures, grid, list] = [".ledger-taxhome-figures", ".ledger-taxhome-grid", ".ledger-taxhome > .ledger-taxhome-card:last-child"].map(box);
    return { list: Math.round(list.width), centre: Math.round(figures.width), gap: Math.round(list.left - figures.right), level: Math.round(list.top - figures.top),
      gridUnderFigures: grid.top >= figures.bottom, listUnderGrid: list.top >= grid.bottom, scroll: document.documentElement.scrollWidth <= innerWidth };
  });
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.waitForTimeout(150);
  assert.deepEqual(await place(), { list: 460, centre: 1809, gap: 14, level: 0, gridUnderFigures: true, listUnderGrid: false, scroll: true });
  if (shots) await page.screenshot({ path: resolve(shots, "taxhome-2560-light.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(150);
  assert.deepEqual(await place(), { list: 1163, centre: 1163, gap: -1163, level: await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    return Math.round(box(".ledger-taxhome > .ledger-taxhome-card:last-child").top - box(".ledger-taxhome-figures").top);
  }), gridUnderFigures: true, listUnderGrid: true, scroll: true });

  // «Детали» of a quarter opens the tax target in «Конверты»; of IVA — «Налоги Испании»; «Открыть» — its section.
  await calendar.getByRole("button", { name: "Детали: Требует сверки: III квартал 2026, срок 20.10.2026" }).click();
  await sectionShown(page, "Конверты");
  await body.getByRole("region", { name: "Налоговая цель года" }).waitFor();
  await page.goBack();
  await sectionShown(page, "Сводка");
  await body.getByRole("button", { name: "Детали: IVA не считается: нет данных" }).click();
  await sectionShown(page, "Налоги Испании");
  await page.goBack();
  await body.getByRole("button", { name: "Открыть: Периоды" }).click();
  await sectionShown(page, "Периоды");
  assert.deepEqual(errors, []);
});

// Review Focus: a new Ledger — no account, nothing accrued.
test("сводка налогов без данных: «нет данных» вместо нулей, ошибок нет", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc } = await setup(t);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath + "/taxHome");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const home = page.locator("#body").getByRole("region", { name: "Сводка налогов" });
  await home.locator(".ledger-taxhome-value").first().waitFor();
  assert.equal(await home.locator('[data-figure="paid"] .ledger-taxhome-value').textContent(), "нет данных об уплате");
  assert.equal(await home.getByRole("region", { name: "Отчётность и бухгалтерия" }).getByRole("button").count(), 8);
  assert.deepEqual(errors, []);
});
