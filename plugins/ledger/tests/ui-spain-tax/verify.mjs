// «Налоги Испании» against the real server, on the native-workspace stand (variables: tests/native-workspace/README.md):
// the review plate, 303 by casillas with its sources, 349, the owner classifying a supplier and confirming an invoice's
// regime, the filed 303 result entered and carried into the next quarter, the envelope of «Обзор», the text scale and
// no horizontal scroll at 1440, 1163 and 390 px in both themes. LEDGER_SPAIN_TAX_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_SPAIN_TAX_SHOTS;
const nb = " ";
const scale = new Set([11, 12, 13, 15, 20, 22]);

async function seed(rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const { id } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  const content = ["id,date,amount,currency,description",
    "s1,2026-10-05,-200.00,EUR,SYNTHCLOUD INC · Tarjeta •• 1111",
    "m1,2026-11-05,-121.00,EUR,SYNTHMIND IRELAND LTD",
    "c1,2026-11-12,-3.50,EUR,Café Síntesis"].join("\n") + "\n";
  const preview = await call("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: [{ account: id, id: "s1" }, { account: id, id: "m1" }], sphere: "business" });
  await call("personal.label", { operations: [{ account: id, id: "c1" }], sphere: "personal" });
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "inv-m1", supplier: "SYNTHMIND IRELAND LTD",
    category: "ai_subscription", date: "2026-11-05", minor: "12100", currency: "EUR", basis: "Suscripción noviembre",
    vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } } });
  await call("expenses.linkSpent", { projectId: "_general", expenseId: "inv-m1", spent: { account: id, operationId: "m1" } });
  const pdf = data => Buffer.from(data).toString("base64");
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf",
    issuedOn: "2026-10-20", contentBase64: pdf("%PDF-303") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303",
    formVersion: "2026", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
}

const metrics = region => region.locator(".ledger-metric").evaluateAll(items => items.map(item =>
  [item.querySelector("dt").textContent, item.querySelector("dd").textContent]));

test("налоги Испании: 303 по casillas, классификация, режим счёта, поданный результат, ширины", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath + "/cashflow");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");

  // «Обзор»: the envelope says how many suppliers wait for their place.
  const taxes = body.locator('[data-envelope="taxes"]');
  await taxes.getByText("IVA: не классифицировано — 1 поставщик, 1 счёт", { exact: true }).waitFor();

  await openSection(page, "Налоги Испании");
  const screen = body.getByRole("region", { name: "Налоги Испании" });
  await screen.getByRole("status", { name: "Оценка, ждёт бухгалтера" }).waitFor();
  await screen.getByRole("group", { name: "Квартал" }).getByText("4 квартал 2026", { exact: true }).waitFor();
  const summary = screen.getByRole("region", { name: "Модель 303 · 4 квартал 2026" });
  await summary.waitFor();
  assert.deepEqual(await metrics(summary), [
    ["Начислено (27)", `0,00${nb}€`], ["К вычету (45)", `21,00${nb}€`], ["Результат (71)", `−21,00${nb}€`], ["Данные квартала", "неполные"],
  ]);
  // The wide dashboard, W8: another tab of «Налоги» carries the same quarter beside it — the result as this screen says
  // it, the two sums behind it, the state of its data and the deadline — and «Открыть» leads back here.
  await page.setViewportSize({ width: 2560, height: 1200 });
  await openSection(page, "Книги");
  const beside = body.getByRole("complementary", { name: "Соседние разделы" }).getByRole("region", { name: "Рядом: Налоги Испании" });
  await beside.locator(".ledger-near-value").waitFor();
  assert.deepEqual({ note: await beside.locator(".ledger-near-note").first().textContent(), value: await beside.locator(".ledger-near-value").textContent(),
    rows: await beside.locator(".ledger-near-rows > div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent])) },
  { note: "Результат 303 · 4 квартал 2026 · a compensar", value: `−21,00${nb}€`,
    rows: [["Начислено (27)", `0,00${nb}€`], ["К вычету (45)", `21,00${nb}€`], ["Данные квартала", "неполные"], ["Срок", "01.02.2027"]] });
  await beside.getByRole("button", { name: "Открыть: Налоги Испании" }).click();
  await screen.getByRole("region", { name: "Модель 303 · 4 квартал 2026" }).waitFor();
  await page.setViewportSize({ width: 1440, height: 1000 });
  // K2b, stage 2: where 303 comes from — one quiet line (an open quarter reads the books; the hinted invoice stays the calculation's).
  await screen.locator('p[data-source="books"]').getByText("Источник: книги учёта; прежним расчётом — режим по подсказке: 1", { exact: true }).waitFor();
  const issues = screen.getByRole("status", { name: "Что мешает точной оценке" });
  await issues.getByText("Не классифицированы поставщики: 1.", { exact: true }).waitFor();
  await issues.getByText("Режим IVA счёта не подтверждён: 1.", { exact: true }).waitFor();

  // The owner says where the cloud supplier is.
  const suppliers = screen.getByRole("region", { name: "Поставщики без счёта" });
  await suppliers.getByRole("button", { name: "Указать место: SYNTHCLOUD INC" }).click();
  const supplierForm = suppliers.getByRole("form", { name: "Место поставщика: SYNTHCLOUD INC" });
  await supplierForm.getByLabel("Где поставщик").selectOption("non_eu");
  await supplierForm.getByLabel("Страна").fill("us");
  await supplierForm.getByRole("button", { name: "Сохранить" }).click();
  await suppliers.getByText("Третья страна · US", { exact: true }).waitFor();
  await issues.getByText("Без счёта, по классификации поставщика: 1 — право на вычет без счёта — вопрос бухгалтеру.", { exact: true }).waitFor();

  // The invoice decides: the Irish supplier charged Spanish IVA without the owner's NIF-IVA — not deductible.
  const invoices = screen.getByRole("region", { name: "Счета поставщиков" });
  await invoices.getByText("1 · Испанский IVA в счёте — проверьте", { exact: true }).waitFor();
  await invoices.getByRole("button", { name: "Подтвердить режим: SYNTHMIND IRELAND LTD" }).click();
  const invoiceForm = invoices.getByRole("form", { name: "Режим IVA счёта: SYNTHMIND IRELAND LTD" });
  await invoiceForm.getByLabel("Режим IVA счёта").selectOption("eu_charged");
  await invoiceForm.getByLabel("Страна").fill("IE");
  await invoiceForm.getByLabel("Счёт или оригинал").fill("SM-2026-11");
  await invoiceForm.getByRole("button", { name: "Сохранить режим" }).click();
  // The row's text, not the same words of the form's <option> still on screen while it closes.
  await invoices.getByText("3 · ЕС начислил IVA без NIF-IVA", { exact: true }).and(invoices.locator(":not(option)")).waitFor();
  await summary.locator(".ledger-metric").nth(1).getByText(`42,00${nb}€`, { exact: true }).waitFor();
  assert.deepEqual(await metrics(summary), [
    ["Начислено (27)", `42,00${nb}€`], ["К вычету (45)", `42,00${nb}€`], ["Результат (71)", `0,00${nb}€`], ["Данные квартала", "неполные"],
  ]);

  // Sources and 349.
  await screen.locator("summary", { hasText: "Операции и счета квартала: 2" }).click();
  const sources = screen.getByRole("table", { name: "Операции и счета квартала" });
  await sources.getByText("IVA начислен поставщиком ЕС, не вычитается", { exact: true }).waitFor();
  await sources.getByText("Не установлен в Испании, inversión del sujeto pasivo", { exact: true }).waitFor();
  await screen.getByRole("region", { name: "Модель 349" }).getByText("Контрагентов из ЕС в квартале нет: 349 не нужна.", { exact: true }).waitFor();

  // The filed 303 of the III quarter: −14,11 a compensar, entered by the owner and carried into the IV quarter.
  const reconcile = screen.getByRole("region", { name: "Сверка с поданным" });
  await reconcile.getByText("Декларация в архиве, результат не внесён: внесите casilla 71", { exact: true }).waitFor();
  await reconcile.getByRole("button", { name: "Результат поданной 303 за III квартал" }).click();
  const filedForm = reconcile.getByRole("form", { name: "Результат поданной 303" });
  await filedForm.getByLabel("Результат, casilla 71").fill("−14,11");
  // Review 1 of the second queue, finding 7: no refund outside the IV quarter; the kind against the sign is a warning.
  const kind = filedForm.getByLabel("Вид результата");
  assert.deepEqual(await kind.locator("option").allInnerTexts(), ["Не задано — ждёт бухгалтера", "К уплате", "A compensar", "Ноль"]);
  await kind.selectOption("pay");
  await filedForm.getByText("«К уплате» при результате −14,11 €: к уплате бывает только положительный результат — проверьте поданную форму.").waitFor();
  await kind.selectOption("");
  assert.equal(await filedForm.getByText("проверьте поданную форму", { exact: false }).count(), 0);
  await filedForm.getByRole("button", { name: "Сохранить результат" }).click();
  await reconcile.getByText("Результат поданной декларации (casilla 71), внесён владельцем", { exact: true }).waitFor();
  await screen.getByText("Из поданной 303 за III квартал 2026: −14,11 € a compensar.", { exact: false }).waitFor();
  assert.deepEqual(await metrics(summary), [
    ["Начислено (27)", `42,00${nb}€`], ["К вычету (45)", `42,00${nb}€`], ["Результат (71)", `0,00${nb}€`], ["Данные квартала", "неполные"],
  ]);

  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1163, "light"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    const layout = await screen.evaluate(root => {
      const sizes = [...root.querySelectorAll("*")].filter(node => [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())
        && node.getClientRects().length).map(node => parseFloat(getComputedStyle(node).fontSize));
      const overflow = [...root.querySelectorAll("*")].filter(node => node.getBoundingClientRect().right > root.getBoundingClientRect().right + 1).length;
      return { sizes: [...new Set(sizes)], overflow };
    });
    assert.ok(layout.sizes.every(size => scale.has(size)), `шкала текста ${layout.sizes} · ${width} ${theme}`);
    assert.equal(layout.overflow, 0, `выход за край экрана · ${width} ${theme}`);
    // The 303 stays a line per casilla: 24 lines take well under 1 200 px even at 390.
    const boxes = await screen.getByRole("region", { name: "Модель 303", exact: true }).evaluate(node => node.getBoundingClientRect().height);
    assert.ok(boxes < 1200, `высота 303 ${Math.round(boxes)} px · ${width}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `spain-tax-${width}-${theme}.png`) });
    console.log(`PASS ${width} ${theme}: кегли ${layout.sizes.sort((a, b) => a - b).join("/")}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W4). At 2560 px the screen is the pane less
  // its gutters and the four parts of the 303 stand side by side, 28 px apart: a casilla's sum is read 550 px from its
  // code, not 2 283 px. On the border pane of 1500 px (a window of 1721 px) they stand two in a row, 708 px each. At
  // 1440 px they stand one under another, as before.
  const parts = () => page.evaluate(() => {
    const boxes = [...document.querySelectorAll(".ledger-spain-tax .ledger-spain-tax-boxes")].map(node => node.getBoundingClientRect());
    return { screen: Math.round(document.querySelector(".ledger-spain-tax").getBoundingClientRect().width), count: boxes.length,
      row: boxes.every(box => box.top === boxes[0].top), pair: boxes[1].top === boxes[0].top && boxes[2].top > boxes[0].top,
      width: Math.round(boxes[0].width), gap: Math.round(boxes[1].left - boxes[0].right),
      scroll: document.documentElement.scrollWidth <= innerWidth };
  });
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.waitForTimeout(150);
  assert.deepEqual(await parts(), { screen: 2283, count: 4, row: true, pair: false, width: 550, gap: 28, scroll: true });
  // Review of W4: a warning is read as a paragraph, not as one line across the pane — its plate is at most 140 characters
  // wide on a wide pane (under 1 300 px at 13 px), and the page's whole width below, as before.
  const plates = () => page.evaluate(() => [...document.querySelectorAll(".ledger-spain-tax .ledger-notice")].map(node => Math.round(node.getBoundingClientRect().width)));
  assert.ok((await plates()).length > 0 && (await plates()).every(width => width > 700 && width < 1300), `плашки ${await plates()}`);
  if (shots) await page.screenshot({ path: resolve(shots, "spain-tax-2560-light.png") });
  await page.setViewportSize({ width: 1721, height: 1000 });
  await page.waitForTimeout(150);
  assert.deepEqual(await parts(), { screen: 1444, count: 4, row: false, pair: true, width: 708, gap: 28, scroll: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(150);
  assert.deepEqual(await parts(), { screen: 1163, count: 4, row: false, pair: false, width: 1163, gap: -1163, scroll: true });
  assert.ok((await plates()).every(width => width === 1163), `плашки на 1440: ${await plates()}`);

  // The quarter switcher: the III quarter shows its own boxes.
  await screen.getByRole("button", { name: "Предыдущий квартал" }).click();
  await screen.getByRole("region", { name: "Модель 303 · 3 квартал 2026" }).waitFor();
  // The filing of the III quarter's 303 (review 3 of the K1 audit): the day on the form, its composition, then the record.
  // The declaration in the archive without a recorded filing: a provisional list holds the quarter (review 4), the screen asks.
  await screen.getByText("303 за III квартал 2026: в архиве AEAT есть декларация, подача не записана — подтвердите состав в «Подаче декларации».", { exact: true }).waitFor();
  const filing = screen.getByRole("region", { name: "Подача декларации" });
  await filing.locator('[aria-label="В архиве есть декларация, подача не записана"]').waitFor();
  await filing.getByLabel("Дата подачи (на форме)", { exact: true }).fill("20.10.2026");
  await filing.getByRole("button", { name: "Показать состав", exact: true }).click();
  await filing.getByRole("region", { name: "Вошло", exact: true }).waitFor();
  await filing.getByRole("button", { name: "Записать подачу 303", exact: true }).click();
  await filing.getByText("Подача 303 записана.", { exact: true }).waitFor();
  const after = screen.getByText(/^Подача записана \d{2}\.\d{2}\.\d{4}: состав декларации — список документов, подтверждённый при записи\./u);
  await after.waitFor();
  assert.equal(await after.textContent(), "Подача записана 03.12.2026: состав декларации — список документов, подтверждённый при записи. "
    + "Внесённый результат подачи −14,11 €, по зафиксированному составу 0,00 € — расхождение 14,11 €: сверьте с поданной формой. "
    + "После подачи ничего не изменилось.");
  assert.equal(await screen.getByText(/^303 за III квартал 2026 есть в архиве AEAT/u).count(), 0);
  assert.deepEqual(errors, []);
});

test("налоги Испании: пустой профиль — пустые состояния, без ошибок, ширины", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc } = await setup(t);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath + "/cashflow");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.locator("#body").locator('[data-envelope="taxes"]').getByText("IVA не считается: нет данных", { exact: true }).waitFor();
  await openSection(page, "Налоги Испании");
  const screen = page.locator("#body").getByRole("region", { name: "Налоги Испании" });
  await screen.getByText("В квартале нет счетов клиентам и деловых списаний.", { exact: true }).waitFor();
  await screen.getByText("За год нет расходов Ledger со счетами поставщиков.", { exact: true }).waitFor();
  await screen.getByText("Все деловые списания года подкреплены счетами.", { exact: true }).waitFor();
  await screen.getByRole("region", { name: "Модель 349" }).getByText("Контрагентов из ЕС в квартале нет: 349 не нужна.", { exact: true }).waitFor();
  const reconcile = screen.getByRole("region", { name: "Сверка с поданным" });
  await reconcile.getByText("Срок подачи 01.02.2027", { exact: true }).first().waitFor();
  assert.deepEqual(await metrics(screen.getByRole("region", { name: "Модель 303 · 4 квартал 2026" })), [
    ["Начислено (27)", `0,00${nb}€`], ["К вычету (45)", `0,00${nb}€`], ["Результат (71)", `0,00${nb}€`], ["Данные квартала", "неполные"],
  ]);
  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [390, "light"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `spain-tax-empty-${width}-${theme}.png`) });
  }
  assert.deepEqual(errors, []);
});
