import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const modules = process.env.LEDGER_TEST_MODULES?.split(":");
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
  bundle: true, jsx: "automatic", write: false, outdir: "out",
  nodePaths: modules,
  alias: modules && { react: resolve(modules[0], "react"), "react-dom": resolve(modules[0], "react-dom") },
});
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, timezoneId: "UTC" });
  page.setDefaultTimeout(4000);
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://ledger.test/**", route => route.request().url() === "https://ledger.test/work"
    ? route.fulfill({ contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>' })
    : route.abort());
  await page.goto("https://ledger.test/work");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const heading = name => page.getByRole("heading", { name, exact: true });
  const shown = text => page.getByText(text, { exact: true }).waitFor();
  const field = (label, scope = page) => scope.getByLabel(label, { exact: true });
  const calls = name => page.evaluate(method => window.ledgerTestCalls.filter(call => call[0] === method)
    .map(([, input]) => input), name);
  const form = name => page.locator("form").filter({ has: button(name) });
  const select = (name, scope = page) => scope.getByRole("combobox", { name, exact: true });
  const task = scope => select("Задача", scope).selectOption('["project","task"]');

  await heading("Клиенты").waitFor();
  await select("Клиент").selectOption("client");
  await select("Проект").selectOption("project");
  await shown("TEST");
  await button("Маршрут договоров").click();
  await heading("Договоры").waitFor();
  await page.getByText("Открыть T-01", { exact: true }).click();
  await shown("Версия 1");
  await page.getByText("Добавить версию", { exact: true }).click();
  await field("Номер версии").fill("2");
  await field("Дата начала версии").fill("2026-11-01");
  await field("Источник версии").fill("Дополнение");
  await button("Сохранить версию").click();
  await shown("Версия 2");
  const [version] = await calls("add");
  assert.deepEqual({ ...version, id: undefined }, {
    id: undefined, kind: "contractVersion", contractId: "contract", version: 2, startsOn: "2026-11-01", source: "Дополнение",
  });

  await page.getByText("Приложить подписанный файл", { exact: true }).first().click();
  await field("Подписанный файл").filter({ visible: true }).setInputFiles({
    name: "signed.txt", mimeType: "text/plain", buffer: Buffer.from("abc"),
  });
  await field("Дата подписания").filter({ visible: true }).fill("2026-11-02");
  await button("Загрузить файл").click();
  await shown("signed.txt");
  const [, file] = await calls("add");
  assert.equal(file.versionId, version.id);
  assert.equal(file.contentBase64, "YWJj");
  const [download] = await Promise.all([page.waitForEvent("download"), button("Скачать").click()]);
  assert.equal(download.suggestedFilename(), "signed.txt");
  assert.equal(await readFile(await download.path(), "utf8"), "abc");
  assert.deepEqual(await calls("file"), [{ id: file.id }]);

  await page.getByText("Добавить ставку", { exact: true }).click();
  await field("Тариф в минимальных единицах валюты").fill("123401");
  await field("Код валюты").fill("EUR");
  await field("Действует с").fill("2026-11-01");
  await field("Действует до (исключая)").fill("2026-11-01");
  await field("Источник ставки").fill("Дополнение");
  await button("Сохранить ставку").click();
  await shown("Окончание периода должно быть позже известной даты начала.");
  assert.equal((await calls("add")).length, 2);
  await field("Действует до (исключая)").clear();
  await button("Сохранить ставку").click();
  await shown("Ставка добавлена.");
  const rate = (await calls("add"))[2];
  assert.equal(rate.minor, "123401");
  assert.equal(rate.projectId, "project");
  assert.equal(rate.endsBefore, null);
  await page.getByText("Закрыть ставку", { exact: true }).click();
  await field("Действует до (исключая)").first().fill("2026-12-01");
  await button("Сохранить окончание").click();
  await shown("Период ставки закрыт.");
  assert.deepEqual(await calls("closeRate"), [{ id: rate.id, endsBefore: "2026-12-01" }]);

  await button("Ошибка сохранения").click();
  await field("Номер версии").fill("3");
  await field("Дата начала версии").fill("2026-12-01");
  await field("Источник версии").fill("Дополнение");
  await button("Сохранить версию").click();
  await shown("Недостаточно прав для этой операции.");
  assert.equal(await page.getByText("Версия 3", { exact: true }).count(), 0);
  await button("Сменить права").click();
  await shown("Подписанные файлы доступны владельцу.");
  assert.equal(await button("Скачать").count(), 0);
  assert.equal(await button("Сохранить версию").count(), 0);
  await button("Сменить права").click();
  if (process.env.LEDGER_WORK_CAPTURE) await page.screenshot({ path: process.env.LEDGER_WORK_CAPTURE + "/contracts.png" });
  console.log("PASS: client and project, contract version, signed file, dated rate, access refusal");

  await button("Маршрут времени").click();
  await heading("Учтённое время").waitFor();
  assert.deepEqual(await calls("calendar"), [{ view: "today" }]);
  await heading("Внешние записи").waitFor();
  await heading("Неразобранные записи").waitFor();
  await shown("TEST-2");
  await button("Месяц").click();
  await heading("Учтённое время").waitFor();
  await field("Выбрать месяц").fill("2026-11");
  await heading("Учтённое время").waitFor();
  assert.deepEqual((await calls("calendar")).at(-1), { view: "month", anchor: "2026-11-01" });

  await select("Проект").selectOption("");
  const recordToAssign = page.locator(".lw-record").filter({ hasText: "TEST-2" });
  await recordToAssign.getByText("Привязать запись", { exact: true }).click();
  const assignment = select("Задача", recordToAssign);
  assert.deepEqual(await assignment.getByRole("option").allTextContents(), [
    "Выберите задачу", "Задача для привязки · Синтетический проект",
  ], "Assignment must match both the full issue key and the Jira instance");
  const unmatched = page.locator(".lw-record").filter({ hasText: "TEST-3" });
  await unmatched.getByText("Для этой записи нет доступной задачи с тем же ключом и экземпляром Jira.").waitFor();
  assert.equal(await unmatched.getByText("Привязать запись", { exact: true }).count(), 0);
  assert.deepEqual(await calls("assign"), []);
  await assignment.selectOption('["project","task-2"]');
  await button("Сохранить привязку").click();
  await shown("Запись привязана.");
  assert.deepEqual(await calls("assign"), [
    { instance: "fake", issueKey: "TEST-2", remoteId: "review", day: "2026-11-02", projectId: "project", taskId: "task-2" },
  ]);
  console.log("PASS: Jira assignment matches full issue key and instance; no action for unmatched issue");

  await page.getByText("Записать вручную", { exact: true }).click();
  await task(form("Добавить черновик"));
  await field("Начало (местное время)").fill("2026-11-02T10:00");
  await field("Длительность, секунд").fill("0");
  await button("Добавить черновик").click();
  assert.deepEqual(await calls("manual"), []);
  await field("Длительность, секунд").fill("61");
  await button("Добавить черновик").click();
  await button("Списать время").waitFor();
  const [manual] = await calls("manual");
  assert.deepEqual({ ...manual, id: undefined }, {
    id: undefined, projectId: "project", taskId: "task", startedAt: "2026-11-02T10:00:00.000Z", seconds: 61, comment: "",
  });
  await button("Списать время").click();
  await shown("Списание пока не подтверждено Jira. Проверьте его статус перед повторной отправкой.");
  await button("Проверить списание в Jira").click();
  await shown("Списание подтверждено.");
  assert.deepEqual(await calls("submit"), [{ id: manual.id }]);
  assert.deepEqual(await calls("recover"), [{ id: manual.id }]);

  await page.getByText("Таймер", { exact: true }).click();
  await task(form("Запустить таймер"));
  await button("Запустить таймер").click();
  await heading("Активный таймер").waitFor();
  await button("Остановить таймер").click();
  await heading("Активный таймер").waitFor({ state: "hidden" });
  assert.deepEqual(await calls("timerStop"), [{ id: (await calls("timerStart"))[0].id }]);

  await page.getByText("Встречи", { exact: true }).click();
  await task(form("Учесть встречу"));
  await select("Встреча").selectOption("meeting");
  await button("Учесть встречу").click();
  await shown("Черновик добавлен.");
  assert.equal((await calls("meeting"))[0].meetingId, "meeting");
  await button("Сменить доступность Jira").click();
  await shown("Jira недоступна. Данные могут быть неполными.");
  assert.ok(await button("Списать время").first().isDisabled());

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  if (process.env.LEDGER_WORK_CAPTURE) await page.screenshot({ path: process.env.LEDGER_WORK_CAPTURE + "/time-mobile.png" });
  await button("Ошибка календаря").click();
  await button("Обновить время").click();
  await shown("Jira недоступна. Повторите попытку позже.");
  assert.deepEqual(errors, []);
  console.log("PASS: Today/Month, external assignment, duration boundary, timer, meeting, submit/recover, Jira outage, mobile overflow");
} catch (error) {
  if (errors.length) throw new Error(errors.join("\n"), { cause: error });
  throw error;
} finally {
  await browser.close();
}
