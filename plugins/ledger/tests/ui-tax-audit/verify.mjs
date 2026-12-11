// The UI of the second queue (tax audit) in Chromium against the real server: the year's criterion of imputation, model 130
// casillas 06 and 13.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

/** No element leaves the block at 390 and 1280 px; a screenshot of each when LEDGER_SHOTS names a folder. */
async function layout(page, block, name) {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await block.evaluate(root => [...root.querySelectorAll("*")]
      .filter(node => node.getClientRects().length && node.getBoundingClientRect().right > root.getBoundingClientRect().right + 1).length);
    assert.equal(overflow, 0, `выход за край · ${name} ${width}`);
    if (process.env.LEDGER_SHOTS) await block.screenshot({ path: `${process.env.LEDGER_SHOTS}/${name}-${width}.png` });
  }
}

async function enter(t, host, time) {
  const { page, errors } = await openLedger(t, { post: host.post, rpc: host.rpc, time }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  await sectionShown(page, "Обзор");
  const go = name => openSection(page, name);
  return { page, errors, body, go };
}

test("IRPF → «Решения года»: критерий признания — «не задано» по умолчанию, «Начисление» сохраняется", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const select = screen.getByRole("combobox", { name: "Критерий признания доходов" });
  assert.equal(await select.inputValue(), "");
  assert.equal(await select.locator("option:checked").innerText(), "Не задано — ждёт бухгалтера");
  await select.selectOption("accrual");
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  const token = await host.unlock();
  assert.equal((await host.rpc("irpf.settings", { token, year: 2026 })).incomeCriterion, "accrual");
  assert.deepEqual(errors, []);
});

test("IRPF → «Решения года»: удержания II квартала 150 € и «деятельности не было» сохраняются и читаются обратно", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-05T10:00:00Z") });
  const host = await setup(t);
  const { page, body, go, errors } = await enter(t, host, "2026-07-05T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  await form.getByRole("textbox", { name: "Удержания II квартала, €" }).fill("150");
  await form.getByRole("combobox", { name: "Доход деятельности 2025 года" }).selectOption("none");
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  if (process.env.LEDGER_SHOTS) await form.screenshot({ path: `${process.env.LEDGER_SHOTS}/decisions-130.png` });
  const token = await host.unlock();
  const saved = await host.rpc("irpf.settings", { token, year: 2026 });
  assert.deepEqual([saved.withholdingQuartersMinor, saved.previousNet], [["0", "15000", "0", "0"], { kind: "none" }]);
  assert.equal(await page.getByRole("combobox", { name: "Доход деятельности 2025 года" }).inputValue(), "none");
  assert.deepEqual(errors, []);
});

test("IRPF → «Решения года»: минимум по детям и уменьшение 20 % — «не задано» по умолчанию, выбор сохраняется", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { page, body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  const children = form.getByRole("combobox", { name: "Минимум по детям (ст. 58)" });
  const start = form.getByRole("combobox", { name: "Уменьшение 20 % при начале деятельности (ст. 32.3)" });
  assert.deepEqual([await children.inputValue(), await start.inputValue()], ["", ""]);
  await children.selectOption("yes");
  await start.selectOption("no");
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  if (process.env.LEDGER_SHOTS) await form.screenshot({ path: `${process.env.LEDGER_SHOTS}/decisions-family.png` });
  const token = await host.unlock();
  const saved = await host.rpc("irpf.settings", { token, year: 2026 });
  assert.deepEqual([saved.childrenMinimum, saved.startReduction], ["yes", "no"]);
  assert.equal(await page.getByRole("combobox", { name: "Минимум по детям (ст. 58)" }).inputValue(), "yes");
  assert.deepEqual(errors, []);
});

test("IRPF → основные средства: «Вид» — нематериальный сохраняется и показан в списке", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: /Основные средства/u }).click();
  await screen.getByRole("button", { name: "Добавить вручную" }).click();
  const form = body.getByRole("form", { name: "Новое основное средство" });
  await form.getByRole("textbox", { name: "Что это" }).fill("Лицензия (бессрочная)");
  await form.getByLabel("Дата ввода", { exact: true }).fill("01.07.2026");
  await form.getByRole("textbox", { name: "Стоимость, €" }).fill("300");
  await form.getByRole("combobox", { name: "Вид" }).selectOption("intangible");
  await form.getByRole("button", { name: "Показать эффект" }).click();
  await form.getByRole("button", { name: "Добавить в реестр" }).click();
  await screen.getByText(/нематериальный/u).first().waitFor();
  const token = await host.unlock();
  const view = await host.rpc("irpf.deductions", { token, year: 2026 });
  assert.deepEqual(view.depreciation.map(row => [row.asset.intangible, row.yearMinor]), [[true, "3932"]]);
  assert.deepEqual(errors, []);
});

test("IRPF → «Решения года»: оплата модели 100 — «не задано» по умолчанию, «Целиком» сохраняется", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  const payment = form.getByRole("combobox", { name: "Оплата модели 100 (ст. 62.2 RIRPF)" });
  assert.equal(await payment.inputValue(), "");
  await payment.selectOption("whole");
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  const token = await host.unlock();
  assert.equal((await host.rpc("irpf.settings", { token, year: 2026 })).annualPayment, "whole");
  assert.deepEqual(errors, []);
});

test("Налоги Испании → «Чего Ledger не считает»: семь строк со ссылками AEAT в новой вкладке, без сумм", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const { body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("Налоги Испании");
  const block = body.getByRole("region", { name: "Чего Ledger не считает" });
  await block.getByText("Чего Ledger не считает — проверить с бухгалтером").click();
  const rows = block.locator("li[data-model]");
  assert.deepEqual(await rows.evaluateAll(list => list.map(row => row.dataset.model)),
    ["111 / 190", "115 / 180", "347", "390", "036", "720 / 721", "Libros registro"]);
  const modelo720 = block.getByRole("link", { name: "Модель 720" });
  assert.equal(await modelo720.getAttribute("href"), "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GI34.shtml");
  assert.equal(await modelo720.getAttribute("target"), "_blank");
  assert.equal(await modelo720.getAttribute("rel"), "noreferrer noopener");
  assert.equal(await block.getByRole("link").count(), 10);
  assert.doesNotMatch(await block.innerText(), /€/u);
  await layout(block.page(), block, "not-counted");
  assert.deepEqual(errors, []);
});

test("Резервные копии: копия — выпуск GitHub; правило хранения по UTC; сбой очистки виден; прежняя запись с коммитом — как раньше", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  // The GitHub copy on; its CLI is the stand's missing one (tests/support/plugin-env.ts), never the real gh.
  const host = await setup(t, undefined, undefined, undefined, { LEDGER_GITHUB_BACKUP: "1" });
  const tag = "ledger-auto-20261215T030000Z-0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01";
  await host.bb.storage.kv.set("github-backup-history", [
    { id: "0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01", startedAt: "2026-12-15T03:00:00.000Z", status: "uploaded", release: { tag, sizeBytes: 8192 },
      cleanup: { code: "delete_failed", deleted: 1, failed: 2 } },
    { id: "8d3f1c2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f", startedAt: "2026-12-01T03:00:00.000Z", status: "uploaded", commit: "b".repeat(40) },
  ]);
  const { body, go, errors } = await enter(t, host, "2026-12-15T10:00:00Z");
  await go("Резервные копии");
  const table = body.getByRole("table", { name: "Копии в GitHub" });
  await table.waitFor();
  const text = locator => locator.innerText().then(value => value.replace(/\s+/gu, " ").trim());
  const rows = table.locator("tbody tr");
  assert.match(await text(rows.nth(0)), /Отправлена в GitHub — очистка: удалено 1, не удалось удалить 2 — следующий запуск повторит Открыть выпуск/u);
  assert.equal(await rows.nth(0).getByRole("link", { name: "Открыть выпуск" }).getAttribute("href"),
    `https://github.com/Mesteriis/ledger-backups/releases/tag/${tag}`);
  assert.equal(await rows.nth(1).getByRole("link", { name: "Открыть коммит bbbbbbb" }).getAttribute("href"),
    `https://github.com/Mesteriis/ledger-backups/commit/${"b".repeat(40)}`);
  const retention = body.locator('[aria-label="Где лежат копии и что удаляется"]');
  const words = await text(retention);
  assert.match(words, /Каждая копия — отдельный выпуск \(Releases\) приватного хранилища Mesteriis\/ledger-backups/u);
  assert.match(words, /Последняя копия каждого дня за последние 30 дней и последняя успешная копия каждого месяца — бессрочно\. Дни и месяцы считаются по UTC\./u);
  assert.match(words, /Прежние копии в истории git \(snapshots\/automatic\/\), ручные копии и другие выпуски не удаляются никогда\./u);
  await layout(retention.page(), body.locator("#ledger-github-backup-title").locator("xpath=ancestor::section[1]"), "github-backups");
  assert.deepEqual(errors, []);
});

test("Расходы → «Изменить» у счёта поданной 303 (срез А): без пометки о составе; подсказка — дата получения только сведение", { timeout: 120_000 }, async t => {
  // The quarter has ended: a 303 of a period still running is refused at upload (K3d-6b), so the clock stands in October.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-06T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  const expense = { projectId: "_general", id: "inv-9", supplier: "Synthtools SL", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "inv-9", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-9" });
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-06",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("expenses.update", { projectId: "_general", expenseId: "inv-9", expense: { ...expense, vat: { ...expense.vat, receivedOn: "2026-10-05" } } });
  const { page, body, go, errors } = await enter(t, host, "2026-10-06T10:00:00Z");
  await go("Расходы и компенсации");
  // The expense is of September: the bar's month goes one back.
  await body.getByRole("button", { name: "Предыдущий месяц" }).click();
  const row = body.locator("tbody tr").filter({ hasText: "Synthtools SL" }).first();
  await row.getByRole("button", { name: "Изменить", exact: true }).click();
  const form = page.getByRole("form", { name: "Изменить расход Synthtools SL" });
  // Tax audit item 6 (art. 99.Cuatro LIVA): the deduction follows the day the invoice was received; empty — the invoice's date.
  await form.getByText("Вычет IVA — с квартала получения счёта (ст. 99.Tres–Cuatro LIVA); пусто — не задано, вычет по дате счёта", { exact: true }).waitFor();
  assert.equal(await form.getByText("Счёт в составе 303", { exact: false }).count(), 0);
  assert.equal(await form.getByText("остаток", { exact: false }).count(), 0);
  await layout(page, form, "expense-filed");
  assert.deepEqual(errors, []);
});

test("Бюджет: слово владельца как платёж архива без связи — видимая строка «проверьте» у обоих сроков 303", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const db = host.bb.storage.database();
  for (const [number, month] of [[1, "2026-06"], [2, "2026-09"]]) {
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', '100000', x'00', 'h', x'00', 'p')").run(number, month);
  }
  const { id: es } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = "id,date,amount,currency,description\nt1,2026-10-18,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111\n";
  const preview = await call("accounts.previewImport", { id: es, format: "csv", content });
  await call("accounts.applyImport", { id: es, format: "csv", content, confirmation: preview.token });
  await call("budget.taxLink", { obligation: "303:2026:2", debits: [{ account: es, id: "t1" }] });
  const pdf = Buffer.from("%PDF-1").toString("base64");
  await call("taxArchive.add", { kind: "period", id: "per-q3", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-q3", periodId: "per-q3", name: "q3.pdf", contentType: "application/pdf", issuedOn: "2026-10-20", contentBase64: pdf });
  await call("taxArchive.add", { kind: "declaration", id: "dec-q3", periodId: "per-q3", documentId: "doc-q3", model: "303", formVersion: "2026",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("taxArchive.add", { kind: "payment", id: "pay-q3", periodId: "per-q3", declarationId: "dec-q3", documentId: "doc-q3", paidOn: "2026-10-20", minor: "21000", reference: "Recibo" });
  const { page, body, go, errors } = await enter(t, host, "2026-12-03T10:00:00Z");
  await go("Бюджет");
  const switcher = body.getByRole("group", { name: "Месяц бюджета" });
  // December → October (two months back), then → July (three more).
  for (const [back, text] of [[2, "Платёж архива AEAT без связи с выпиской той же суммы и даты, что и списание, выбранное вами для 303:2026:2, — проверьте, что он оплатил этот срок."],
    [3, "Выбранное вами списание той же суммы и даты, что и платёж архива AEAT за 303:2026:3 без связи с выпиской, — проверьте, что это не он."]]) {
    for (let step = 0; step < back; step++) {
      const previous = switcher.getByRole("button", { name: "Предыдущий месяц" });
      await previous.click();
      await page.waitForFunction(element => !element.disabled, await previous.elementHandle());
    }
    const line = body.getByRole("note").filter({ hasText: text });
    await line.waitFor();
    assert.equal(await line.getAttribute("data-tone"), "warning");
  }
  await layout(page, body.locator(".ledger-budget-rows").first(), "budget-alike");
  assert.deepEqual(errors, []);
});

// Old tails of the tax audit, item 7 (report A: «поле доли в „Решениях года“ не проверено в браузере»). Art. 109.1 RIRPF:
// the share of last year's income with a withholding — 75,5 % saved as 7 550 bp and read back; above 100 % refused.
test("IRPF → «Решения года»: доля дохода 2025 с удержанием 75,5 % сохраняется и читается обратно; 120 % — отказ", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-05T10:00:00Z") });
  const host = await setup(t);
  const { page, body, go, errors } = await enter(t, host, "2026-07-05T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const form = screen.getByRole("form", { name: "Решения 2026 года" });
  const share = form.getByRole("textbox", { name: "Доход 2025 с удержанием IRPF, %" });
  assert.equal(await share.inputValue(), "");
  await share.fill("120");
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Доля дохода с удержанием: введите процент от 0 до 100, например 75,5.").waitFor();
  await share.fill("75,5");
  await form.getByRole("button", { name: "Сохранить решения" }).click();
  await form.getByText("Сохранено.").waitFor();
  const token = await host.unlock();
  assert.equal((await host.rpc("irpf.settings", { token, year: 2026 })).previousWithholdingShareBps, 7550);
  await screen.getByRole("tab", { name: "Модель 100" }).click();
  await screen.getByRole("tab", { name: "Решения года" }).click();
  assert.equal(await screen.getByRole("textbox", { name: "Доход 2025 с удержанием IRPF, %" }).inputValue(), "75,50");
  await layout(page, screen.getByRole("form", { name: "Решения 2026 года" }), "decisions-share");
  assert.deepEqual(errors, []);
});
