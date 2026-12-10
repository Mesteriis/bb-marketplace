import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.UI_NODE_MODULES, "esbuild"));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
assert.ok(existsSync(new URL("../../src/ui/shell/ledger-shell.ts", import.meta.url)), "Оболочка Ledger отсутствует");

const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./fixture.mjs", import.meta.url))],
  nodePaths: [resolve(process.env.UI_NODE_MODULES)],
  tsconfigRaw: {}, alias: { react: resolve(process.env.UI_NODE_MODULES, "react"), "react-dom": resolve(process.env.UI_NODE_MODULES, "react-dom") },
  bundle: true,
  write: false,
  outdir: ".",
  define: { "process.env.NODE_ENV": '"production"' },
});
const css = bundle.outputFiles.find(file => file.path.endsWith(".css"));
const js = bundle.outputFiles.find(file => file.path.endsWith(".js"));
assert.ok(css && js, "В тестовый стенд должны попасть стили и код оболочки");

const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  for (const width of [1440, 1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(2500);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent('<html lang="ru"><body style="margin:0"><div id="root" style="height:100vh"></div></body></html>');
    await page.addStyleTag({ content: css.text });
    await page.addScriptTag({ content: js.text });
    const main = page.getByRole("main");
    const nav = page.getByRole("navigation", { name: "Разделы", exact: true });
    const menu = page.getByRole("button", { name: "Меню разделов" });
    const overview = nav.getByRole("button", { name: "Обзор" });
    const inbox = nav.getByRole("button", { name: "Inbox" });
    const focused = locator => locator.evaluate(element => element === document.activeElement);
    const noOverflow = async () => assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth), width,
      "Страница не должна прокручиваться горизонтально",
    );

    await main.getByRole("heading", { name: "Обзор", level: 1 }).waitFor();
    await main.getByRole("heading", { name: "Начисления", level: 2 }).waitFor();
    await page.getByText("Тестовый клиент", { exact: true }).waitFor();
    await page.getByText("Ноябрь 2026", { exact: true }).waitFor();
    await page.getByText("Ожидает проверки", { exact: true }).waitFor();
    await noOverflow();
    if (process.env.SHELL_SCREENSHOTS) {
      await page.screenshot({ path: resolve(process.env.SHELL_SCREENSHOTS, `ledger-shell-${width}.png`) });
    }

    await page.keyboard.press("Tab");
    assert.equal(await focused(page.getByRole("link", { name: "К содержимому" })), true);
    await page.keyboard.press("Enter");
    assert.equal(await focused(main), true);
    await page.keyboard.press("Tab");
    assert.equal(await focused(main.getByRole("button", { name: "Действие экрана" })), true);

    if (width === 390) {
      assert.equal(await nav.isVisible(), false);
      await menu.focus();
      await page.keyboard.press("Enter");
      assert.equal(await menu.getAttribute("aria-expanded"), "true");
      assert.equal(await focused(overview), true);
      await noOverflow();
      if (process.env.SHELL_SCREENSHOTS) {
        await page.screenshot({ path: resolve(process.env.SHELL_SCREENSHOTS, "ledger-shell-menu.png") });
      }
      await page.keyboard.press("Escape");
      assert.equal(await menu.getAttribute("aria-expanded"), "false");
      assert.equal(await focused(menu), true);
      await page.keyboard.press("Space");
    } else {
      assert.equal(await menu.isVisible(), false);
      assert.equal((await nav.boundingBox()).width, 204);
      assert.equal(await overview.getAttribute("aria-current"), "page");
      await overview.focus();
    }

    await page.keyboard.press("Tab");
    assert.equal(await focused(inbox), true);
    await page.keyboard.press("Enter");
    await main.getByRole("heading", { name: "Inbox", level: 1 }).waitFor();
    // The area opens on its first section, marked in the sub-navigation of the page; the second one is a click away.
    const sub = main.getByRole("navigation", { name: "Подразделы" });
    assert.equal(await sub.getByRole("button", { name: "Очередь" }).getAttribute("aria-current"), "page");
    await sub.getByRole("button", { name: "Время и встречи" }).click();
    assert.equal(await sub.getByRole("button", { name: "Время и встречи" }).getAttribute("aria-current"), "page");
    await main.getByRole("heading", { name: "События", level: 2 }).waitFor();
    assert.equal(await page.getByRole("alert").textContent(), "Встречи недоступны");
    assert.equal(await focused(main), true);
    if (width === 390) {
      assert.equal(await nav.isVisible(), false);
      await menu.focus();
      await page.keyboard.press("Enter");
      assert.equal(await focused(inbox), true);
      await main.getByRole("button", { name: "Действие экрана" }).focus();
      await page.keyboard.press("Escape");
      assert.equal(await menu.getAttribute("aria-expanded"), "false");
      assert.equal(await focused(menu), true);
      await page.keyboard.press("Enter");
    }
    assert.equal(await inbox.getAttribute("aria-current"), "page");
    await noOverflow();
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS ${width}px — контекст, статусы, контент, клавиатура и ширина страницы`);
  }
} finally {
  await browser.close();
}
