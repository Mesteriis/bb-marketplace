import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));

test("детали Ledger: клавиатура, фокус, реальное содержимое и уменьшенное движение", async t => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
    alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
    bundle: true, write: false, outdir: ".", format: "esm", platform: "browser",
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());

  for (const [width, reducedMotion] of [[1080, "no-preference"], [320, "reduce"]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://ledger.test/**", route => {
      const file = bundle.outputFiles.find(file => file.path.endsWith(new URL(route.request().url()).pathname));
      return file ? route.fulfill({
        contentType: file.path.endsWith(".css") ? "text/css" : "text/javascript", body: file.text,
      }) : route.fulfill({ contentType: "text/html",
        body: '<html lang="ru"><meta charset="utf-8"><link rel="stylesheet" href="/route.css"><div id="root"></div><script type="module" src="/route.js"></script></html>',
      });
    });
    await page.goto("https://ledger.test/");
    const cases = [
      [/ITQ-42/, "Подтверждение выпуска"],
      [/Платёж/, "64,50 EUR"],
      [/Налоговый расчёт/, "Реестр IVA"],
    ];
    for (const [title, content] of cases) {
      const panel = page.locator("details").filter({ has: page.locator("summary").filter({ hasText: title }) });
      const summary = panel.locator("summary");
      const value = panel.getByText(content, { exact: true });
      await summary.waitFor();
      assert.equal(await value.isVisible(), false);
      await page.keyboard.press("Tab");
      assert.ok(await summary.evaluate(el => el === document.activeElement && el.matches(":focus-visible")));
      await page.keyboard.press("Enter");
      await value.waitFor();
      assert.equal(await summary.evaluate(el => el === document.activeElement), true);
      assert.equal(await summary.evaluate(el => getComputedStyle(el.nextElementSibling).animationName !== "none"),
        reducedMotion === "no-preference");
      if (content === "Подтверждение выпуска") {
        const original = panel.getByRole("button", { name: "Открыть выпущенный оригинал" });
        await page.keyboard.press("Tab");
        assert.ok(await original.evaluate(el => el === document.activeElement));
        await page.keyboard.press("Shift+Tab");
        assert.ok(await summary.evaluate(el => el === document.activeElement));
      }
      await page.keyboard.press("Space");
      await value.waitFor({ state: "hidden" });
      assert.equal(await summary.evaluate(el => el === document.activeElement), true);
      assert.equal(await panel.evaluate(el => el.open), false);
    }

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
