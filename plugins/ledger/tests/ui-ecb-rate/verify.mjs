// «Предложить курс ЕЦБ» in a real browser over the plugin's own server (fake BB host, synthetic data, the network
// substituted in the stand's process): a USD invoice of Saturday 31.10.2026 — the request runs («Запрашиваю»), the quote of
// Friday 30.10 fills the fields with the note «на 31.10.2026 курса нет», the owner saves it; then the network refuses and
// the card says so, nothing changed. At 1280 and 390, light and dark.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fxStand } from "../fx-income/fixture.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const shots = process.env.LEDGER_SCREENSHOTS ?? tmpdir();
const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));
const bundle = await build({
  entryPoints: [resolve(here, "stand.mjs")], bundle: true, write: false, outdir: "out", platform: "browser",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
});
const october = ["KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
  "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-10-29,1.113", "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-10-30,1.1172"].join("\n");
const cleanup = [];
const t = { mock: { timers: { enable() {} } }, after: fn => cleanup.push(fn) };
const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
await stand.issue("2026-10-31", [{ description: "Backend development, October 2026", minor: "360000" }]);
// The stand's network: held until released, so the running state is seen; later — refused.
let release;
let network = () => new Promise(done => { release = () => done(new Response(october, { headers: { "content-type": "text/csv" } })); });
const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => network(...args);
cleanup.push(() => { globalThis.fetch = realFetch; });
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("ledgerRpc", (method, input) => stand.call(method, input));
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.evaluate(account => {
    window.ledgerSession = { scopes: ["archive", "registry", "time", "expenses"], expiresAt: Date.now() + 3_600_000 };
    window.ledgerAccount = account;
  }, stand.account);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  await button("Карточка счёта № DEV/2026/1").click();
  const form = page.getByRole("form", { name: "Курс счёта" });

  await button("Предложить курс ЕЦБ").click();
  await form.getByRole("status").getByText("Запрашиваю курс ЕЦБ на 31.10.2026…", { exact: true }).waitFor();
  assert.equal(await button("Предложить курс ЕЦБ").isDisabled(), true);
  release();
  await form.getByRole("status").getByText(/^ЕЦБ, 30\.10\.2026 — на 31\.10\.2026 курса нет\. Поля заполнены: 1,1172 USD за 1 EUR, сумма счёта 3\s222,34\s€\. Проверьте и сохраните — сам курс в счёт не записывается\.$/u).waitFor();
  assert.deepEqual([await form.getByLabel("Курс, USD за 1 EUR", { exact: true }).inputValue(), await form.getByLabel("Котировка", { exact: true }).inputValue(),
    await form.getByLabel("Дата курса", { exact: true }).inputValue(), await form.getByLabel("Источник курса", { exact: true }).inputValue()],
    ["1,1172", "units_per_eur", "2026-10-30", "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998)"]);
  assert.deepEqual(await stand.call("spainTax.saleRates"), []);
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.screenshot({ path: resolve(shots, `ecb-rate-proposed-1280-${theme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });

  await button("Сохранить курс").click();
  await page.getByText("Курс счёта сохранён: 303 и книги считают счёт в EUR по нему.", { exact: true }).waitFor();
  await page.getByText("Курс для IVA и начисления: 1,1172 USD за 1 EUR от 30.10.2026 (ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998)).", { exact: true }).waitFor();
  assert.deepEqual((await stand.call("spainTax.saleRates")).map(row => [row.rate, row.direction, row.on]), [["1.1172", "units_per_eur", "2026-10-30"]]);

  // The network refuses: said in the card, the saved rate stays.
  network = async () => { throw new TypeError("fetch failed"); };
  await button("Предложить курс ЕЦБ").click();
  await form.getByRole("alert").getByText("ЕЦБ не ответил: курс не получен, введите его вручную.", { exact: true }).waitFor();
  assert.deepEqual((await stand.call("spainTax.saleRates")).map(row => row.rate), ["1.1172"]);

  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `${theme}: горизонтальная прокрутка ${overflow}px`);
    await page.screenshot({ path: resolve(shots, `ecb-rate-refused-390-${theme}.png`), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  assert.deepEqual(errors, []);
  console.log("ui-ecb-rate: ok");
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) {
    await page.screenshot({ path: resolve(shots, "ecb-rate-failure.png"), fullPage: true });
    console.error("Видимые ошибки:", await page.locator("[role=alert], .ledger-feedback").allTextContents());
  }
  throw error;
} finally {
  await browser.close();
  for (const fn of cleanup.reverse()) await fn();
}
