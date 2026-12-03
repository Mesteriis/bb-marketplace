import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup } from "../server/fixture.ts";
import { prepareSnapshot } from "./snapshot.ts";

const require = createRequire(import.meta.url);
const browserModules = resolve(process.env.LEDGER_BROWSER_MODULES);
const { build } = require(resolve(browserModules, "esbuild"));
const { chromium } = require(resolve(browserModules, "playwright-core"));

test("mounted operations apply an import, confirm a receipt, download verified bytes and drop revoked data", { timeout: 30_000 }, async t => {
  const { root, work } = prepareSnapshot(t);
  const { bb, rpc, post, unlock } = await setup(t, root);
  bb.storage.database().prepare(
    "INSERT INTO imported_invoices VALUES ('demo', 2026, 5, '2026-10', 'EUR', '10000', ?, 'record', ?, 'pdf')",
  ).run(new Uint8Array(), new Uint8Array());
  const externalToken = await unlock();
  await rpc("registry.add", { token: externalToken, kind: "business", id: "demo-business", name: "Учебное дело" });
  await rpc("registry.add", { token: externalToken, kind: "client", id: "demo-client", businessId: "demo-business", name: "Учебный клиент" });
  await rpc("registry.add", { token: externalToken, kind: "project", id: "demo-project", clientId: "demo-client", name: "Демо" });
  const projectId = "demo-project";
  const expenseId = "fixture-expense";
  await rpc("expense_save", {
    token: externalToken, projectId, id: expenseId, supplier: "Учебный поставщик", category: "other",
    date: "2026-10-12", minor: "2499", currency: "EUR", basis: "Учебный чек",
  });
  const pdf = "%PDF-1.7\nSynthetic receipt\n%%EOF\n";
  const { id } = await rpc("expense_original_upload", {
    token: externalToken, projectId, expenseId, kind: "receipt", name: "test.pdf",
    source: { kind: "manual" }, content: Buffer.from(pdf).toString("base64"),
  });
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
    bundle: true, jsx: "automatic", write: false, outdir: "out", nodePaths: [browserModules],
    alias: { react: resolve(browserModules, "react"), "react-dom": resolve(browserModules, "react-dom") },
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let activeToken;
  let delay;
  let started;
  await page.route("https://ledger.test/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes("/http/owner/")) {
      const action = path.slice(path.lastIndexOf("/") + 1);
      const bearer = route.request().headers().authorization.slice(7);
      const response = await post(`/owner/${action}`, bearer);
      const body = await response.text();
      if (action === "unlock") activeToken = JSON.parse(body).token;
      await route.fulfill({ status: response.status, ...(body ? { body, contentType: "application/json" } : {}) });
      return;
    }
    if (path === "/rpc") {
      const { method, input } = route.request().postDataJSON();
      let output;
      try {
        output = await rpc(method, input);
      } catch (error) {
        await route.fulfill({ status: 400, json: { code: error.code, message: error.message } });
        return;
      }
      if (delay && method === "expense_original_get") {
        started();
        await delay;
      }
      await route.fulfill({ json: output });
      return;
    }
    await route.fulfill({ contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>' });
  });
  await page.goto("https://ledger.test/");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  await button("Открыть сеанс").click();
  await page.getByText("Учебный поставщик", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Открыть инвойс test.pdf", exact: true }).waitFor();
  // «К компенсации» marks the expense for the client through the owner session; no receipt amount is asked.
  await button("К компенсации").last().click();
  await page.getByRole("table", { name: "Расходы за октябрь 2026" }).getByText("Учебный клиент", { exact: true }).waitFor();
  const { rows } = await rpc("expenses.compensationLedger", { token: externalToken, year: 2026 });
  assert.deepEqual(rows.find(row => row.expense.id === expenseId)?.compensation, { state: "due", clientId: "demo-client" });

  await button("Перенос").click();
  await page.getByLabel("Идентификатор архива").fill("demo");
  await page.getByLabel("Экземпляр Jira для source").fill("demo-jira");
  await button("Просмотреть перенос").click();
  const confirmImport = button("Подтвердить перенос");
  await confirmImport.waitFor();
  // Wait for the preview to enable confirmation before changing the underlying snapshot.
  await page.waitForFunction(() => Array.from(document.querySelectorAll("button"))
    .some(element => element.textContent === "Подтвердить перенос" && !element.disabled));
  work.exec("UPDATE worklogs SET seconds=7200, updated_at=101");
  await confirmImport.click();
  await page.getByText("Предпросмотр устарел. Создайте новый предпросмотр.").waitFor();
  assert.deepEqual(await rpc("import.journal", { token: externalToken }), []);
  await button("Просмотреть перенос").click();
  await confirmImport.click();
  await page.getByText("Перенос подтверждён.", { exact: true }).waitFor();
  await button("Журнал").click();
  await page.getByText("Подтверждённые партии", { exact: true }).waitFor();
  assert.equal((await rpc("import.journal", { token: externalToken })).length, 1);

  await button("Сверка").click();
  await page.getByText("Несверенных операций по счёту нет.", { exact: true }).waitFor();
  await button("Загрузить выписку").click();
  await page.getByLabel("Выписка CSV").setInputFiles({
    name: "bank.csv", mimeType: "text/csv",
    buffer: Buffer.from("id,date,amount,currency,description\nop,2026-10-12,59.50,EUR,Synthetic"),
  });
  await button("Просмотреть выписку").click();
  await button("Импортировать выписку").click();
  await page.getByRole("table", { name: "Операции к сверке" }).getByRole("button", { name: /^Сопоставить операцию 12\.10\.2026/ }).click();
  await page.getByLabel("Счёт к оплате").selectOption({ label: "№ 5 · 2026 · demo" });
  await page.getByLabel("Комиссия банка", { exact: true }).fill("0,50");
  await button("Просмотреть связь").click();
  await page.getByLabel("Причина расхождения").selectOption("partial_payment_with_fee");
  await button("Подтвердить связь").click();
  await page.getByText("Операция сверена.", { exact: true }).waitFor();
  assert.deepEqual(await rpc("bank.unmatched", { token: externalToken, account: "bank-demo" }), []);

  await button("Документы").click();
  await page.getByLabel("Документ", { exact: true }).selectOption(id);
  const file = page.waitForEvent("download");
  await button("Открыть оригинал").click();
  const downloaded = await file;
  assert.equal(downloaded.suggestedFilename(), "test.pdf");
  assert.equal(await readFile(await downloaded.path(), "utf8"), pdf);

  let finish;
  delay = new Promise(resolve => { finish = resolve; });
  const reading = new Promise(resolve => { started = resolve; });
  const downloads = [];
  page.on("download", item => downloads.push(item));
  await button("Открыть оригинал").click();
  await reading;
  assert.equal((await post("/owner/revoke", activeToken)).status, 204);
  finish();
  await page.getByText("Недостаточно прав для выбранного раздела Ledger.").waitFor();
  assert.equal(await page.getByText(/test\.pdf/).count(), 0);
  assert.deepEqual(downloads, []);
  assert.deepEqual(errors, []);
});
