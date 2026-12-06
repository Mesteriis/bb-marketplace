// The UI of the first queue's fixes in Chromium against the real server (review 1, finding 8): the mandatory payment in another
// currency apart, «Открыть год заново» with its preview, «После подачи» of a filed 303, the reason of a failed nightly copy.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const nb = " ";
async function enter(t, host, time) {
  const { page, errors } = await openLedger(t, { post: host.post, rpc: host.rpc, time }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  await body.getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();
  const go = async name => page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" }).getByRole("button", { name, exact: true }).click();
  return { page, errors, body, go };
}
const text = locator => locator.innerText().then(value => value.replace(/\s+/gu, " ").trim());

test("бюджет: обязательная подписка в RUB в регионе ES — отдельной строкой, в итог EUR не входит", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-21T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  for (const [id, currency, minor] of [["0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01", "EUR", "10000"], ["0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a02", "RUB", "500000"]]) {
    await call("subscriptions.create", { id, title: `Тест ${currency}`, minor, currency, region: "ES", period: "month", nextDate: "2026-12-27",
      sphere: "personal", category: "subscriptions" });
    await call("budget.setMandatory", { subscriptionId: id, mandatory: true });
  }
  await host.post("/owner/revoke", token);
  const { body, go, errors } = await enter(t, host, "2026-12-21T10:00:00Z");
  await go("Бюджет");
  const spain = body.getByRole("region", { name: "Испания · EUR" });
  const foreign = spain.locator('[data-foreign-currency="RUB"]');
  await foreign.waitFor();
  assert.equal(await text(foreign), `Обязательные в RUB — отдельно, в итог EUR не входят: 5${nb}000,00${nb}₽, осталось 5${nb}000,00${nb}₽.`.replace(/\s+/gu, " "));
  assert.match(await text(spain.getByRole("region", { name: "Итог месяца · Испания" })), /Обязательные 100,00 €/u);
  assert.deepEqual(errors, []);
});

test("IRPF: закрытый 2026 — «Открыть год заново…» показывает предпросмотр, подтверждение открывает год", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  await call("irpf.saveFamily", { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [] });
  await call("irpf.saveFiling", { year: 2026, filing: "joint" });
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", filing: "joint", closed: true });
  await call("irpf.saveFamily", { marriedOn: "2020-05-01", spouseResident: false, spouseIncomeMinor: "3000000", children: [] });
  await host.post("/owner/revoke", token);
  const { body, go, errors } = await enter(t, host, "2027-01-10T10:00:00Z");
  await go("IRPF");
  const screen = body.getByRole("region", { name: "IRPF", exact: true });
  await screen.getByRole("group", { name: /Год/u }).getByRole("button", { name: /2026|Предыдущий|‹/u }).first().click().catch(() => undefined);
  await screen.getByRole("tab", { name: "Решения года" }).click();
  const reopen = screen.getByRole("group", { name: "Открыть 2026 год заново" }).or(screen.locator('[aria-label="Открыть 2026 год заново"]'));
  await reopen.getByRole("button", { name: "Открыть год заново…" }).click();
  const notice = reopen.locator(".ledger-notice");
  await notice.waitFor();
  assert.match(await text(notice), /Модель 100 за 2026: зафиксировано 5 129,25 €, после открытия — 0,00 €/u);
  await reopen.getByRole("button", { name: "Открыть 2026 год" }).click();
  // Opened: the block goes away with the closed state, the year is counted from today's questionnaire again.
  await reopen.waitFor({ state: "detached" });
  assert.equal(await screen.getByRole("checkbox", { name: /Год 2026 закрыт/u }).isChecked(), false);
  assert.deepEqual(errors, []);
});

test("налоги Испании: поданный 303 III квартала и поздний чек — блок «После подачи: не вошло в декларацию»", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  const invoice = (id, date, minor, base, vat) => ({ projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other", date, minor, currency: "EUR",
    basis: "Licencia (sintética)", vat: { baseMinor: base, rate: "21", vatMinor: vat } });
  await call("expenses.create", { clientId: null, expense: invoice("first", "2026-09-11", "12100", "10000", "2100") });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "first", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  const add = input => call("taxArchive.add", input);
  await add({ kind: "period", id: "per", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc", periodId: "per", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await add({ kind: "declaration", id: "dec", periodId: "per", documentId: "doc", model: "303", formVersion: "2026", filingYear: 2026, filingDueOn: null,
    directDebitDueOn: null, deadlineSource: null });
  // The owner records the filing of 303 III with the day on the form (review 3 of the K1 audit): the first invoice «вошло».
  const filing = { model: "303", year: 2026, quarter: 3, filedOn: "2026-10-20" };
  const preview = await call("spainTax.previewFiling", filing);
  await call("spainTax.recordFiling", { ...filing, choices: Object.fromEntries(preview.choose.map(row => [row.key, "in"])), confirmation: preview.token });
  await call("expenses.create", { clientId: null, expense: invoice("late", "2026-09-20", "24200", "20000", "4200") });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-2" });
  await host.post("/owner/revoke", token);
  const { body, go, errors } = await enter(t, host, "2026-12-15T10:00:00Z");
  await go("Налоги Испании");
  const screen = body.getByRole("region", { name: "Налоги Испании" });
  const quarter = screen.getByRole("group", { name: "Квартал" });
  await quarter.getByText("4 квартал 2026", { exact: true }).waitFor();
  await quarter.getByRole("button").first().click();
  await quarter.getByText("3 квартал 2026", { exact: true }).waitFor();
  const after = screen.getByRole("list", { name: "После подачи 303" });
  await after.waitFor();
  assert.deepEqual(await after.locator("li").evaluateAll(items => items.map(item => item.innerText.replace(/\s+/gu, " ").trim())),
    [`20.09.2026 · Synthtools SL: база 200,00 €, IVA 42,00 €`.replace(/\s+/gu, " ")]);
  assert.match(await text(screen.locator('[aria-label="После подачи"]')), /Не вошло в декларацию — 1, база 200,00\s€, IVA 42,00\s€: учтено в периоде исправления\./u);
  assert.deepEqual(errors, []);
});

test("налоги Испании: 303 III в архиве без записанной подачи — «Подача не подтверждена», просьба подтвердить состав и запись подачи с экрана", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  const invoice = (id, date, minor, base, vat) => ({ projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other", date, minor, currency: "EUR",
    basis: "Licencia (sintética)", vat: { baseMinor: base, rate: "21", vatMinor: vat } });
  await call("expenses.create", { clientId: null, expense: invoice("first", "2026-09-11", "12100", "10000", "2100") });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "first", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  const add = input => call("taxArchive.add", input);
  await add({ kind: "period", id: "per", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc", periodId: "per", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await add({ kind: "declaration", id: "dec", periodId: "per", documentId: "doc", model: "303", formVersion: "2026", filingYear: 2026, filingDueOn: null,
    directDebitDueOn: null, deadlineSource: null });
  // No filing recorded: the late invoice is held by the provisional list (review 4 of the K1 audit).
  await call("expenses.create", { clientId: null, expense: invoice("late", "2026-09-20", "24200", "20000", "4200") });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-2" });
  await host.post("/owner/revoke", token);
  const { page, body, go, errors } = await enter(t, host, "2026-12-15T10:00:00Z");
  await go("Налоги Испании");
  const screen = body.getByRole("region", { name: "Налоги Испании" });
  const quarter = screen.getByRole("group", { name: "Квартал" });
  await quarter.getByText("4 квартал 2026", { exact: true }).waitFor();
  await quarter.getByRole("button").first().click();
  await quarter.getByText("3 квартал 2026", { exact: true }).waitFor();
  const held = screen.locator('[aria-label="Подача не подтверждена"]');
  await held.waitFor();
  if (process.env.LEDGER_SCREENSHOTS) {
    for (const [name, width] of [["desktop", 1280], ["mobile", 390]]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: `${process.env.LEDGER_SCREENSHOTS}/provisional-${name}.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  assert.match(await text(held), /^В архиве AEAT есть декларация 303 \(документ от 20\.10\.2026\), подача не записана: состав взят предварительно 15\.12\.2026 — подтвердите его в «Подаче декларации»\. Не вошло в предварительный состав — 1, база 200,00 €, IVA 42,00 €: подача не подтверждена — не учтено ни в одном периоде, пока вы не запишете подачу\./u);
  assert.deepEqual(await held.getByRole("list", { name: "После подачи 303" }).locator("li").evaluateAll(items => items.map(item => item.innerText.replace(/\s+/gu, " ").trim())),
    ["20.09.2026 · Synthtools SL: база 200,00 €, IVA 42,00 €"]);
  const filing = screen.getByRole("region", { name: "Подача декларации" });
  assert.match(await text(filing.locator('[aria-label="В архиве есть декларация, подача не записана"]')),
    /^В архиве AEAT есть декларация 303 этого квартала, подача не записана — подтвердите состав\./u);
  await filing.getByLabel("Дата подачи (на форме)", { exact: true }).fill("20.10.2026");
  await filing.getByRole("button", { name: "Показать состав", exact: true }).click();
  await filing.getByText(/^Запись заменит предварительный состав по документу архива от 20\.10\.2026/u).waitFor();
  const choose = filing.getByRole("group", { name: "Решите по каждому" });
  assert.match(await text(choose), /20\.09\.2026 · Synthtools SL: база 200,00 €/u);
  await choose.getByRole("radio", { name: "не вошло" }).check();
  await filing.getByRole("button", { name: "Записать подачу 303", exact: true }).click();
  await filing.getByText("Подача 303 записана.", { exact: true }).waitFor();
  const after = screen.locator('[aria-label="После подачи"]');
  await after.waitFor();
  assert.match(await text(after), /Не вошло в декларацию — 1, база 200,00 €, IVA 42,00 €: учтено в периоде исправления\./u);
  assert.equal(await filing.locator('[aria-label="В архиве есть декларация, подача не записана"]').count(), 0);
  assert.deepEqual(errors, []);
});

test("налоги Испании: счёт, не вошедший в поданную 303 IV, — обязательство rectificativa в бюджете «Обзора», запись «rectificativa подана» с экрана", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-25T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method, input = {}) => host.rpc(method, { token, ...input });
  const db = host.bb.storage.database();
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxKind: "es_business", taxId: "B00000000" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const sale = (number, minor) => db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, '2026-11', 'EUR', ?, x'00', 'h', x'00', 'p')").run(number, minor);
  sale(1, "100000");
  const filing = { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-20" };
  const preview = await call("spainTax.previewFiling", filing);
  await call("spainTax.recordFiling", { ...filing, choices: {}, confirmation: preview.token });
  sale(2, "25000");
  await host.post("/owner/revoke", token);
  const { page, body, go, errors } = await enter(t, host, "2027-01-25T10:00:00Z");
  // «Обзор»: the budget of the month holds the rectificativa's quota.
  const line = body.getByText(/autoliquidación rectificativa/u).first();
  await line.waitFor();
  // «Налоги» of «Обзор»: IV's 303 (210,00), I and the rectificativa's quota (52,50) in one line.
  assert.match(await line.evaluate(node => node.parentElement?.innerText.replace(/\s+/gu, " ").trim()),
    /IVA 303 · IV квартал 2026 — autoliquidación rectificativa: 52,50 € · возможна надбавка за просрочку — ст\. 27 LGT, уточнить у бухгалтера 262,50 €$/u);
  await go("Налоги Испании");
  const screen = body.getByRole("region", { name: "Налоги Испании" });
  await screen.getByRole("group", { name: "Квартал" }).getByText("1 квартал 2027", { exact: true }).waitFor();
  const block = screen.getByRole("region", { name: "Исправление поданных деклараций" });
  const row = block.getByRole("region", { name: "Rectificativa 303 за IV квартал 2026" });
  await row.getByLabel("Дата подачи (на форме)", { exact: true }).fill("25.01.2027");
  await row.getByLabel("Результат (casilla 71), €", { exact: true }).fill("52,50");
  await row.getByRole("button", { name: "Показать документы", exact: true }).click();
  const list = row.getByRole("list", { name: "Документы rectificativa 303 за IV квартал 2026" });
  await list.waitFor();
  assert.deepEqual(await list.locator("li").evaluateAll(items => items.map(item => item.innerText.replace(/\s+/gu, " ").trim())),
    ["30.11.2026 · Cliente Síntesis: база 250,00 €, IVA 52,50 €"]);
  if (process.env.LEDGER_SCREENSHOTS) await page.screenshot({ path: `${process.env.LEDGER_SCREENSHOTS}/rectificativa-desktop.png`, fullPage: true });
  await row.getByRole("button", { name: "Записать: rectificativa подана", exact: true }).click();
  // Recorded: the period's composition holds the document, nothing is left to file here.
  await block.waitFor({ state: "detached" });
  // IV keeps the record; a result written by mistake is corrected by its own action (review 7 of the K1 audit, 4).
  await screen.getByRole("group", { name: "Квартал" }).getByRole("button").first().click();
  await screen.getByRole("group", { name: "Квартал" }).getByText("4 квартал 2026", { exact: true }).waitFor();
  const fix = screen.getByRole("region", { name: "Записанные исправления" }).getByRole("region", { name: "Rectificativa 303 № 1" });
  await fix.getByLabel("Результат (casilla 71), €", { exact: true }).fill("60,00");
  await fix.getByRole("button", { name: "Показать исправление", exact: true }).click();
  await fix.getByText("Было: 25.01.2027, 52,50 €. Станет: 25.01.2027, 60,00 €.".replace(/ €/gu, `${nb}€`), { exact: true }).waitFor();
  await fix.getByRole("button", { name: "Исправить запись", exact: true }).click();
  await screen.getByRole("region", { name: "Записанные исправления" }).getByRole("heading", { name: /^Rectificativa 303 № 1: подана 25\.01\.2027, результат 60,00\s€/u }).waitFor();
  // The owner's word on its payment, then a correction to 0: the preview says the word goes with the obligation (review 8 of
  // the K1 audit, 2).
  const owner = await host.unlock();
  await host.rpc("budget.taxLink", { token: owner, obligation: "303r:2026:4:1", mark: "paid_elsewhere" });
  await fix.getByLabel("Результат (casilla 71), €", { exact: true }).fill("0");
  await fix.getByRole("button", { name: "Показать исправление", exact: true }).click();
  await fix.getByText("Слово владельца об оплате этой rectificativa («оплачено иначе») перестанет действовать: обязательства не будет.", { exact: true }).waitFor();
  await fix.getByRole("button", { name: "Исправить запись", exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test("резервные копии: сбой ночной копии показывает причину словами", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const previous = process.env.LEDGER_GITHUB_BACKUP;
  process.env.LEDGER_GITHUB_BACKUP = "1";
  t.after(() => { if (previous === undefined) delete process.env.LEDGER_GITHUB_BACKUP; else process.env.LEDGER_GITHUB_BACKUP = previous; });
  const host = await setup(t);
  await host.bb.storage.kv.set("github-backup-history", [{ id: "8d3f1c2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f", startedAt: "2026-12-15T03:00:00.000Z",
    status: "upload_failed", reason: { code: "too_large", sizeBytes: 67108865 } }]);
  const { body, go, errors } = await enter(t, host, "2026-12-15T10:00:00Z");
  await go("Резервные копии");
  const table = body.getByRole("table", { name: "Копии в GitHub" });
  await table.waitFor();
  assert.match(await text(table.locator("tbody tr").first()), /Ошибка отправки — снимок 64,0 МиБ больше предела 64 МиБ для загрузки в GitHub/u);
  assert.deepEqual(errors, []);
});
