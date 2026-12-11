// «Кешфлоу» on «Конверты» against the real server, on the native-workspace stand (variables: tests/native-workspace/README.md):
// Spain and Russia apart in their own currencies, the envelopes, the year's tax target with its review plate, the text
// scale, no horizontal scroll, beside or under one another by width, and the way to a figure's source.
// LEDGER_CASHFLOW_SHOTS saves the screenshots at 1440, 1163 and 390 px in both themes.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_CASHFLOW_SHOTS;
const nb = "\u00a0";
const scale = new Set([11, 12, 13, 15, 20, 22]);
const ruBank = { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
  inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" };

async function seed(bb, rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const { id: business } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  const { id: personal } = await call("accounts.create", { bank: "Revolut", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR", "USD"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const { id: current } = await call("accounts.create", { bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU",
    purpose: "personal", kind: "current", currencies: ["RUB"], requisites: ruBank });
  const { id: card } = await call("accounts.create", { bank: "Т-Банк Кредитка", holder: "Синтетический Держатель", country: "RU",
    purpose: "personal", kind: "credit", currencies: ["RUB"], requisites: { ...ruBank, account: "40817810400000001234" },
    credit: { contractNumber: "0000-01", limitMinor: "10000000", topUp: { account: ruBank.account, purpose: "Пополнение по договору 0000-01" } } });
  const csv = async (id, lines) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  // As the owner's: Ledger estimates the III quarter at 2 872,21 €, the filed 130 was 2 817,85 € and so was the charge.
  await csv(business, ["inc1,2026-08-10,15116.90,EUR,Synthetic Client invoice 1",
    "tax1,2026-10-20,-2817.85,EUR,Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111"]);
  await csv(personal, ["n1,2026-09-07,-9.99,EUR,NETFLIX.COM", "n2,2026-10-07,-9.99,EUR,NETFLIX.COM", "n3,2026-11-07,-9.99,EUR,NETFLIX.COM"]);
  await csv(current, ["r1,2026-09-15,-299.00,RUB,Синтетический Кинотеатр", "r2,2026-10-15,-299.00,RUB,Синтетический Кинотеатр",
    "r3,2026-11-15,-299.00,RUB,Синтетический Кинотеатр"]);
  const db = bb.storage.database();
  db.prepare(`INSERT INTO ledger_bank_payments (account, id, archive, year, number, net_minor, fee_minor, token, receipt)
    VALUES (?, 'inc1', 'synthetic', 2026, 1, '1511690', '0', ?, 'Синтетика')`).run(business, "0".repeat(64));
  const balance = db.prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)");
  balance.run(business, "EUR", "main", "2026-12-02", "300000");
  balance.run(personal, "EUR", "main", "2026-11-20", "700000");
  balance.run(personal, "USD", "main", "2026-12-02", "50000");
  balance.run(current, "RUB", "main", "2026-12-02", "9000000");
  balance.run(card, "RUB", "card", "2026-12-02", "-3000000");
}

const figures = region => region.locator(".ledger-cashflow-envelope").evaluateAll(cards => cards.map(card =>
  [card.querySelector("h3").firstChild.textContent, card.querySelector(".ledger-cashflow-figure").textContent]));

test("кешфлоу: регионы порознь, конверты, налоговая цель с плашкой, ширины и переход к источнику", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(bb, rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath + "/cashflow");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const spain = body.getByRole("region", { name: "Испания · EUR" });
  const russia = body.getByRole("region", { name: "Россия · RUB" });
  await spain.waitFor();

  // Spain: EUR only, USD apart and not converted; the stale balance shows its date. Review 2 of the installed fixes: the lone
  // charge of 2 817,85 € against the 2 872,21 € estimate is no longer «вероятно, аванс» — the III quarter «требует сверки», its
  // sum kept in «Налоги» until the owner says which payment it was.
  assert.deepEqual(await figures(spain), [
    ["На счетах", `10${nb}000,00${nb}€`], ["Налоги", `2${nb}872,21${nb}€`], ["Соцстрах", "нет данных"], ["Подписки", `9,99${nb}€`],
    ["К возмещению", `0,00${nb}€`], ["Свободно", `7${nb}117,80${nb}€`],
  ]);
  await spain.getByText(`Отдельно, не пересчитано: 500,00${nb}$`, { exact: true }).waitFor();
  await spain.getByText("устарел: на 20.11.2026", { exact: true }).waitFor();
  await spain.getByText("Откладывать не нужно: к 01.02.2027 на счёте autónomo хватает", { exact: false }).waitFor();
  // Russia: the card is a minus inside «На счетах» and is not taken twice from «Свободно».
  assert.deepEqual(await figures(russia), [
    ["На счетах", `60${nb}000,00${nb}₽`], ["Подписки", `299,00${nb}₽`], ["Кредитка", `−30${nb}000,00${nb}₽`], ["Свободно", `59${nb}701,00${nb}₽`],
  ]);
  await russia.getByText("Налогов нет: НДФЛ удерживает работодатель.", { exact: true }).waitFor();

  // The tax target: an estimate waiting for the accountant. The charge differs from Ledger's estimate: the III quarter «требует сверки»
  // (review 2 of the installed fixes), kept to pay, never «не внесено».
  const goal = body.getByRole("region", { name: "Налоговая цель года" });
  await goal.getByText("Оценка, ждёт бухгалтера", { exact: true }).waitFor();
  // K2b, check 1, finding 3: where the target comes from — one quiet line.
  await goal.getByText("Источник: книги учёта", { exact: true }).waitFor();
  assert.deepEqual(await goal.locator(".ledger-metric").evaluateAll(items => items.map(item =>
    [item.querySelector("dt").textContent, item.querySelector("dd").textContent])), [
    ["Чистый доход с начала года", `15${nb}116,90${nb}€`], ["Аванс 130 за год (20 %)", `2${nb}872,21${nb}€`],
    ["Внесено", "нет данных об уплате"], ["К уплате до конца года", `2${nb}872,21${nb}€`],
  ]);
  await goal.getByText("Годовая декларация 2026: по решению владельца от 06.12.2026 доход из России в испанских расчётах не учитывается.", { exact: true }).waitFor();
  await goal.getByText("Аванс 130 за III квартал требует сверки: есть налоговые списания, которые нельзя однозначно отнести к этому сроку — выберите платёж в «Бюджете» или внесите декларацию в архив AEAT.", { exact: true }).waitFor();
  assert.equal(await spain.locator('[data-envelope="taxes"]').getByText("Не внесено", { exact: false }).count(), 0, "III квартал не просрочен");
  await goal.locator("summary", { hasText: "Кварталы модели 130" }).click();
  const thirdQuarter = goal.getByRole("list", { name: "Кварталы модели 130" }).locator("li", { hasText: "III квартал 2026" });
  await thirdQuarter.getByText("Требует сверки — выберите платёж в «Бюджете» или внесите декларацию в архив AEAT", { exact: true }).waitFor();
  await goal.getByText("IV квартал · Modelo 130 · срок 01.02.2027 (нормативный)", { exact: true }).waitFor();
  await goal.locator("summary", { hasText: "Источники: оплаты 1, расходы 0, платежи 1" }).click();
  await goal.getByRole("list", { name: "Оплаты клиентов" }).getByText("Поступление · Synthetic Client invoice 1 · счёт № 2026/1", { exact: true }).waitFor();
  await goal.getByRole("list", { name: "Налоговые платежи" })
    .getByText("20.10.2026 · выписка, не отнесён к 130", { exact: true }).waitFor();
  // The III quarter kept to pay is a need: its progress shows (review 2).
  assert.equal(await goal.locator("progress").count(), 1, "потребность есть — прогресс показан");
  await goal.locator("summary", { hasText: "Допущения расчёта" }).click();

  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1163, "light"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    const layout = await body.locator(".ledger-cashflow-regions").evaluate(root => {
      const [es, ru] = [...root.children].map(node => node.getBoundingClientRect());
      const sizes = [...root.querySelectorAll("*")].filter(node => node.childNodes.length && [...node.childNodes].some(child =>
        child.nodeType === 3 && child.textContent.trim()) && node.getClientRects().length).map(node => parseFloat(getComputedStyle(node).fontSize));
      const clipped = [...root.querySelectorAll(".ledger-cashflow-figure")].filter(node => node.scrollWidth > node.clientWidth + 1).length;
      return { beside: ru.left >= es.right - 1, sameTop: Math.abs(ru.top - es.top) < 1, sizes: [...new Set(sizes)], clipped };
    });
    if (width >= 1163) assert.deepEqual([layout.beside, layout.sameTop], [true, true], `рядом · ${width}`);
    if (width === 390) assert.equal(layout.beside, false, "друг под другом · 390");
    assert.ok(layout.sizes.every(size => scale.has(size)), `шкала текста ${layout.sizes} · ${width} ${theme}`);
    assert.equal(layout.clipped, 0, `обрезанные суммы · ${width}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `cashflow-${width}-${theme}.png`) });
    console.log(`PASS ${width} ${theme}: рядом ${layout.beside}, кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W2b): «Бюджет месяца» stands under the regions
  // at 1440 and beside them, in a 460 px column 14 px away and on their level, from 1500 px of the pane.
  await body.getByRole("complementary", { name: "Соседние разделы" }).getByRole("region", { name: "Бюджет месяца" }).waitFor();
  const place = () => body.locator(".ledger-wide").evaluate(root => {
    const [centre, context] = [".ledger-wide-centre", ".ledger-wide-context"].map(selector => root.querySelector(selector).getBoundingClientRect());
    const [es, ru] = [...root.querySelector(".ledger-cashflow-regions").children].map(node => node.getBoundingClientRect());
    return { under: context.top >= centre.bottom, side: Math.round(context.width), gap: Math.round(context.left - centre.right),
      level: Math.round(context.top - centre.top), regions: ru.left >= es.right - 1 };
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(150);
  assert.equal((await place()).under, true, "1440: бюджет месяца под регионами");
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "горизонтальная прокрутка · 2560");
  assert.deepEqual(await place(), { under: false, side: 460, gap: 14, level: 0, regions: true });
  if (shots) await page.screenshot({ path: resolve(shots, "cashflow-wide-2560.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });

  // A figure leads to its source: «Подписки» of Spain opens the subscriptions.
  await spain.getByRole("button", { name: "К подпискам: Подписки" }).click();
  await sectionShown(page, "Подписки");
  assert.deepEqual(errors, []);
});

// Review of small slice 7, the owner's request: the open quarter's 130 counts a cost of the filed III quarter entered after
// its filing, the list of sources keeps the filed composition — one quiet line says the difference, nothing else.
test("цель: расход III, внесённый после подачи 130 III, — одна тихая строка у цели", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await call("taxArchive.add", record);
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-09-15", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-9" });
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath + "/cashflow");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const goal = page.locator("#body").getByRole("region", { name: "Налоговая цель года" });
  const line = goal.getByText(`Оценка учитывает расходы, внесённые после подачи 130 за III квартал: 200,00${nb}€`, { exact: true });
  await line.waitFor();
  assert.deepEqual(await line.evaluate(node => [node.tagName, node.className]), ["P", "ledger-overview-muted"]);
  assert.equal(await goal.locator("[data-after-filing]").count(), 1);
  assert.deepEqual(errors, []);
});
