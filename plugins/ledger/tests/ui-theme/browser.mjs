import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { build } = require(process.env.ESBUILD);
const { chromium } = require(process.env.PLAYWRIGHT_CORE);

test("Ledger follows BB palettes on desktop and in a narrow panel", async t => {
  const bundle = await build({
    stdin: {
      contents: 'import "../ui-shell/fixture.mjs"; import "../../src/ui/theme/theme.css";',
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      sourcefile: "theme-stand.mjs",
    },
    bundle: true, write: false, outdir: "out", nodePaths: [process.env.LEDGER_TEST_MODULES],
    alias: { react: resolve(process.env.LEDGER_TEST_MODULES, "react") },
    define: { "process.env.NODE_ENV": '"production"' }, tsconfigRaw: {},
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<html lang="ru"><div id="root"></div></html>');
  await page.addStyleTag({ content: await readFile(process.env.BB_THEME_CSS, "utf8") });
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });

  await page.waitForFunction(() => document.querySelector(".ledger-shell") !== null).catch(error => {
    throw new Error(errors.join("\n") || error.message);
  });

  const assertColors = (selector, minimum = 4.5, foreground = "color") =>
    page.locator(selector).evaluate((element, { minimum, foreground }) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const background = [];
      for (let node = element; node; node = node.parentElement) {
        background.push(getComputedStyle(node).backgroundColor);
      }
      const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
        .map(n => n / 255)
        .map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
        .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
      for (const layer of background.reverse()) {
        ctx.fillStyle = layer;
        ctx.fillRect(0, 0, 1, 1);
      }
      const bg = luminance();
      ctx.fillStyle = getComputedStyle(element).getPropertyValue(foreground);
      ctx.fillRect(0, 0, 1, 1);
      const fg = luminance();
      const ratio = (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
      if (ratio < minimum) throw new Error(element.outerHTML.slice(0, 100) + ": " + ratio.toFixed(2) + " < " + minimum);
    }, { minimum, foreground });

  await page.locator(".ledger-content").evaluate(node => {
    const sample = document.createElement("section");
    sample.className = "ledger-theme";
    sample.innerHTML = `
      <button class="ledger-record-primary">Подтвердить</button>
      <button disabled>Недоступно</button>
      <p data-ledger-tone="success">Готово</p>
      <p data-ledger-tone="warning">Ожидает проверки</p>
      <p data-ledger-tone="error">Ошибка</p>
      <svg width="200" height="60" role="img" aria-label="График налогов">
        <line x1="0" x2="200" y1="10" y2="10" data-ledger-series="actual" stroke-width="2" />
        <line x1="0" x2="200" y1="30" y2="30" data-ledger-series="forecast" stroke-width="2" />
        <line x1="0" x2="200" y1="50" y2="50" data-ledger-series="threshold" stroke-width="2" />
      </svg>`;
    // A sibling keeps the sample mounted through real Ledger navigation.
    node.after(sample);
  });

  const palette = await readFile(process.env.BB_CUSTOM_THEME_CSS, "utf8");
  assert.ok(palette.trim(), "Для проверки необходима таблица стилей Catppuccin");
  for (const [name, css] of [["BB", ""], ["Catppuccin", palette]]) {
    const style = css ? await page.addStyleTag({ content: css }) : undefined;
    for (const mode of ["light", "dark"]) {
      await page.setViewportSize({ width: 1200, height: 900 });
      await page.evaluate(mode => {
        document.documentElement.className = mode;
        document.body.style.backgroundColor = "var(--background)";
      }, mode);
      const shell = page.locator(".ledger-shell");
      const colors = await shell.evaluate(node => {
        const sample = document.createElement("span");
        sample.style.color = "var(--background)";
        node.append(sample);
        const result = [getComputedStyle(node).backgroundColor, getComputedStyle(sample).color];
        sample.remove();
        return result;
      });
      assert.equal(colors[0], colors[1], name + " " + mode + ": поверхность Ledger должна следовать теме BB");
      assert.equal(await shell.evaluate(node => getComputedStyle(node).colorScheme), mode);
      await assertColors(".ledger-intro p");
      await assertColors(".ledger-badge");
      await assertColors(".ledger-record-primary");
      for (const tone of ["success", "warning", "error"]) await assertColors(`[data-ledger-tone="${tone}"]`);
      for (const series of ["actual", "forecast", "threshold"]) {
        await assertColors(`[data-ledger-series="${series}"]`, 3, "stroke");
      }
      const dashes = await page.locator("[data-ledger-series]").evaluateAll(lines =>
        lines.map(line => getComputedStyle(line).strokeDasharray));
      assert.deepEqual(dashes, ["none", "6px, 3px", "2px, 3px"]);
      const disabled = page.getByRole("button", { name: "Недоступно" });
      assert.equal(await disabled.isDisabled(), true);
      assert.equal(await disabled.evaluate(node => getComputedStyle(node).cursor), "default");
      const history = page.getByRole("button", { name: "История", exact: true });
      await history.click();
      await assertColors(".ledger-announcement[role=alert] p");
      assert.equal(await history.getAttribute("aria-current"), "page");
      await history.focus();
      await assertColors(".ledger-nav-group button:focus", 3, "outline-color");
      await assertColors(".ledger-nav-group button:focus");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Меню разделов" }).click();
      assert.equal(await history.evaluate(node => node === document.activeElement), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
      if (process.env.LEDGER_THEME_SHOTS) {
        await page.screenshot({ path: process.env.LEDGER_THEME_SHOTS + "/" + name + "-" + mode + "-390.png" });
      }
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1200, height: 900 });
      if (process.env.LEDGER_THEME_SHOTS) {
        await page.screenshot({ path: process.env.LEDGER_THEME_SHOTS + "/" + name + "-" + mode + "-1200.png" });
      }
      t.diagnostic(name + " " + mode + " — контраст и ширина 390/1200 px проверены");
    }
    await style?.evaluate(node => node.remove());
  }

  const history = page.getByRole("button", { name: "История", exact: true });
  await history.focus();
  const selectedNode = await history.elementHandle();
  const accent = page.locator(".ledger-record-primary");
  const shell = page.locator(".ledger-shell");
  const forecast = page.locator('[data-ledger-series="forecast"]');
  const accentBefore = await accent.evaluate(node => getComputedStyle(node).backgroundColor);
  const surfaceBefore = await shell.evaluate(node => getComputedStyle(node).backgroundColor);
  const forecastBefore = await forecast.evaluate(node => getComputedStyle(node).stroke);

  // The BB host can replace arbitrary tokens without changing its mode class.
  await page.evaluate(() => {
    const host = document.documentElement.style;
    host.setProperty("--canvas", "#0c2123");
    host.setProperty("--primary", "#71ded0");
    host.setProperty("--primary-foreground", "#102825");
    host.setProperty("--timeline-accent", "#ffae85");
  });

  assert.equal(await selectedNode.evaluate(node =>
    node === document.activeElement && node.isConnected && node.getAttribute("aria-current") === "page"), true);
  const accentAfter = await accent.evaluate(node => getComputedStyle(node).backgroundColor);
  const surfaceAfter = await shell.evaluate(node => getComputedStyle(node).backgroundColor);
  assert.notEqual(accentAfter, accentBefore);
  assert.equal(accentAfter, "rgb(113, 222, 208)");
  assert.notEqual(surfaceAfter, surfaceBefore);
  assert.equal(surfaceAfter, "rgb(12, 33, 35)");
  assert.notEqual(await forecast.evaluate(node => getComputedStyle(node).stroke), forecastBefore);
  await assertColors(".ledger-record-primary");
  assert.deepEqual(errors, []);
  t.diagnostic("Пользовательские токены BB изменили фон, акцент и график на том же DOM с сохранением фокуса и раздела");
});
