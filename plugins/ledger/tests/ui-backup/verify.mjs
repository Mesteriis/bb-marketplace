import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(existsSync(resolve(here, "../../src/ui/backup/index.tsx")), "Экран резервных копий ещё не реализован");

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
  await page.exposeFunction("record", (...args) => calls.push(args));
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });

  const button = name => page.getByRole("button", { name, exact: true });
  const verify = button("Проверить копию");
  const prepare = button("Подготовить восстановление");
  const restore = button("Восстановить в отдельный профиль");
  const openRestored = button("Открыть восстановленную копию");
  const confirm = page.getByLabel("Подтверждаю восстановление в отдельный пустой профиль");
  // The copies are a table; a row's «Выбрать» picks the copy the check, sync and restore act on.
  const snapshots = page.getByRole("table", { name: "Снимки" });
  const pick = id => button(`Выбрать копию ${id}`).click();
  const dialog = page.getByRole("dialog");
  await verify.waitFor();
  assert.equal(await prepare.isDisabled(), true);
  assert.equal(await openRestored.count(), 0);
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  const cards = page.locator(".ledger-backup-card");
  assert.equal((await cards.nth(1).boundingBox()).y, (await cards.nth(0).boundingBox()).y);
  assert.ok((await cards.nth(1).boundingBox()).x > (await cards.nth(0).boundingBox()).x);

  await button("Создать зашифрованную копию").click();
  await button("Синхронизировать с Git").click();
  await page.getByText("Снимок синхронизирован с Git.").waitFor();
  await verify.click();
  await prepare.click();
  await dialog.waitFor();
  assert.equal(await restore.isDisabled(), true);
  await confirm.check();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await pick("snapshot-b");
  await snapshots.locator("tr", { hasText: "snapshot-b" }).getByText("Выбрана", { exact: true }).waitFor();
  assert.equal(await prepare.isDisabled(), true);
  assert.equal(await button("Синхронизировать с Git").isDisabled(), true);
  await pick("snapshot-a");
  assert.equal(await prepare.isDisabled(), true);

  await button("Изменить состояние профиля").click();
  await verify.click();
  await page.getByText("Проверка пройдена.").waitFor();
  assert.equal(await prepare.isDisabled(), true);
  await button("Изменить состояние профиля").click();
  assert.equal(await prepare.isDisabled(), true);

  await button("Включить сбой восстановления").click();
  await pick("snapshot-b");
  await verify.click();
  await prepare.click();
  assert.equal(await confirm.isChecked(), false);
  await confirm.check();
  await restore.click();
  await page.getByText("Не удалось восстановить копию. Проверьте её заново.").waitFor();
  assert.equal(await prepare.isDisabled(), true);
  assert.equal(await openRestored.count(), 0);
  assert.equal(await page.getByText("/private/hidden", { exact: false }).count(), 0);
  await verify.click();
  await prepare.click();
  assert.equal(await confirm.isChecked(), false);
  await confirm.check();
  await restore.click();
  await page.getByText("Копия восстановлена в отдельный профиль.").waitFor();
  assert.equal(await prepare.isDisabled(), true);
  assert.equal(await openRestored.count(), 1, "Успешное восстановление должно дать возможность открыть профиль");

  await button("Включить несовпадение предпросмотра").click();
  await verify.click();
  await page.getByText("Проверка копии не пройдена.").waitFor();
  assert.equal(await prepare.isDisabled(), true);
  await verify.click();
  await page.getByText("Проверка копии не пройдена.").waitFor();
  await pick("snapshot-a");
  await button("Изменить состояние профиля").click();
  assert.equal(await prepare.isDisabled(), true);
  await openRestored.click();
  await verify.click();
  await prepare.click();
  await confirm.check();
  // Смена доступа приходит от хоста, даже пока модальное окно блокирует UI.
  await button("Переключить доступ").evaluate(control => control.click());
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("Доступ к резервным копиям Ledger закрыт.").waitFor();
  assert.equal(await snapshots.count(), 0);
  assert.equal(await openRestored.count(), 0);
  await button("Переключить доступ").click();
  assert.equal(await prepare.isDisabled(), true);
  await button("Включить отказ RPC").click();
  await verify.click();
  await page.getByText("Доступ к резервным копиям Ledger закрыт.").waitFor();

  assert.deepEqual(calls, [
    ["save"], ["sync", "snapshot-a"], ["preview", "snapshot-a"], ["preview", "snapshot-a"],
    ["preview", "snapshot-b"], ["restore", "snapshot-b", "profile-test"], ["preview", "snapshot-b"],
    ["restore", "snapshot-b", "profile-test"], ["preview", "snapshot-b"], ["preview", "snapshot-b"],
    ["open", "profile-test"], ["preview", "snapshot-a"], ["preview", "snapshot-a"],
  ]);
  await button("Переключить доступ").click();
  await button("Переключить доступ").click();
  await page.setViewportSize({ width: 360, height: 800 });
  assert.equal(await cards.count(), 2);
  assert.ok((await cards.nth(1).boundingBox()).y > (await cards.nth(0).boundingBox()).y);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  await button("Переключить список").click();
  await page.getByText("Снимков пока нет.").waitFor();
  assert.equal(await verify.isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log("PASS: создание и Git, безопасное восстановление и открытие ранее восстановленного профиля, ошибки и отзыв доступа, экран 360 px");
} finally {
  await browser.close();
}
