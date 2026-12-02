import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(existsSync(resolve(here, "../../src/ui/billing-archive/index.ts")), "Экраны расчёта, счетов и архива ещё не реализованы");
const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));
const bundle = await build({
  entryPoints: [resolve(here, "stand.mjs")],
  bundle: true, write: false, outdir: "out", platform: "browser",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
});
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const calls = [];
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("record", (action, input) => calls.push([action, input]));
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  await page.getByText("Курс не подтверждён", { exact: true }).waitFor();
  assert.equal(await button("Подтвердить сумму").count(), 0);
  await button("Проверенный курс").click();
  await page.getByText("980.123456789012345 RUB за 10 EUR").waitFor();
  await page.getByText("6 100,00 RUB").waitFor();
  await page.getByText("30 мин × 2 900,00 RUB/ч", { exact: true }).waitFor();
  await page.getByText("30 мин × 3 000,00 RUB/ч", { exact: true }).waitFor();
  await page.getByText("2 RUB/EUR · Соглашение", { exact: true }).waitFor();
  await page.getByText("Поздние поправки").waitFor();
  assert.equal(await button("Подтвердить поправки").isDisabled(), true);
  await label("Подтверждаю сумму расчёта").check();
  await button("Подтвердить поправки").click();
  await button("Открыть черновик").click();
  await button("Открыть выпущенный оригинал").click();
  await button("Открыть подписанный оригинал").click();
  await label("Тип записи").selectOption("submission");
  await label("Документ").selectOption("receipt");
  await label("Декларация").selectOption("declaration");
  await label("Версия пакета").selectOption("export-1");
  await label("Дата и время подачи (UTC)").fill("2026-11-30T12:00");
  await label("Канал").fill("AEAT");
  await label("Номер подтверждения").fill("REF");
  await button("Сохранить в архив AEAT").click();
  await page.getByText("Запись сохранена").waitFor();
  assert.deepEqual(calls, [
    ["close", { contractId: "itq", month: "2026-11", compensations: [], expectedVersion: 1, expectedDigest: "b".repeat(64) }],
    ["draft", { contractId: "itq", month: "2026-11", version: 1 }],
    ["file", { contractId: "itq", month: "2026-11", version: 1, revision: 1 }],
    ["file", { contractId: "itq", month: "2026-11", version: 1, revision: 3 }],
    ["archive", { id: "new-record-1", kind: "submission", periodId: "period", documentId: "receipt", declarationId: "declaration",
      packageId: "export-1", submittedAt: "2026-11-30T12:00:00.000Z", channel: "AEAT", reference: "REF" }],
  ]);
  await page.getByText("1 · package-1.zip", { exact: true }).waitFor();
  await label("Файл AEAT").setInputFiles({ name: "notice.pdf", mimeType: "application/pdf", buffer: Buffer.from("abc") });
  await button("Добавить файл").click();
  await label("Тип записи").selectOption("request");
  await label("Документ").selectOption("new-record-2");
  await label("Получен").fill("2026-12-01");
  await label("Срок ответа").fill("2026-11-30");
  await label("Номер запроса").fill("REQUEST");
  await button("Сохранить в архив AEAT").click();
  await page.getByText("Срок ответа предшествует получению требования.").waitFor();
  assert.equal(calls.length, 6);
  await label("Срок ответа").fill("2026-12-10");
  await button("Сохранить в архив AEAT").click();
  await page.getByText("2026-12-10", { exact: true }).waitFor();
  assert.deepEqual(calls.slice(5), [
    ["archive", { id: "new-record-2", kind: "document", periodId: "period", name: "notice.pdf",
      contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null }],
    ["archive", { id: "new-record-3", kind: "request", periodId: "period", documentId: "new-record-2",
      receivedOn: "2026-12-01", dueOn: "2026-12-10", reference: "REQUEST" }],
  ]);
  await button("Запретить открытие").click();
  await button("Открыть выпущенный оригинал").click();
  await page.getByText("Доступ к данным Ledger закрыт.").waitFor();
  assert.equal(await button("Открыть черновик").count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await button("Отозвать доступ").click();
  await page.getByText("Доступ к данным Ledger закрыт.").first().waitFor();
  assert.equal(await button("Открыть подписанный оригинал").count(), 0);
  assert.equal(await page.getByText("6 100,00 RUB").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS Chromium (1440px и 390px): курс, точная сумма, поздние поправки, три вида счёта, версия AEAT, загрузка оригинала, срок запроса, отзыв доступа.");
} finally {
  await browser.close();
}
