// «Документы и взаиморасчёты» with the client's money beyond the contract's invoices (small slice 4), in a real browser over
// the plugin's own server (fake BB host, synthetic data): a Spanish client, an invoice of 1 000,00 + IVA 210,00, a receipt
// of 1 500,00 linked to it — 290,00 unallocated. The screen shows the one note with its heading and no note of the earlier
// rules; a new invoice leaves it (the money is not set off yet), the set-off ends it. Desktop and a narrow pane.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { settlementStand } from "../settlements/fixture.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const shots = process.env.LEDGER_SCREENSHOTS ?? tmpdir();
const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));
const bundle = await build({
  entryPoints: [resolve(here, "../ui-settlements/stand.mjs")], bundle: true, write: false, outdir: "out", platform: "browser",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
});
const cleanup = [];
const t = { mock: { timers: { enable() {} } }, after: fn => cleanup.push(fn) };
const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-03", amount: "1500.00" }]);
await stand.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
  taxKind: "es_business", address: "Calle Real 1, València" });
const invoice = await stand.issue("2026-12-02", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
await stand.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
const text = "По договору deal остаются не распределёнными по счетам 290,00 EUR клиента: IVA с этой суммы не начислен, в доходе 130/100 она учтена. "
  + "Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру.";
// Small slice 6: the heading is seen on the screen, not only named.
const title = "Деньги клиента не распределены по счетам — вопрос бухгалтеру";
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("ledgerRpc", (method, input) => stand.call(method, input));
  const render = async () => {
    await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
    await page.evaluate(account => {
      window.ledgerSession = { scopes: ["archive", "registry", "time", "expenses"], expiresAt: Date.now() + 3_600_000 };
      window.ledgerAccount = account;
    }, stand.account);
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  };
  await render();
  await page.getByText("Регистр сверен с документами: движений 3.", { exact: true }).waitFor();
  // The one note, a status named for what it is and showing its heading; none of the earlier rules.
  const notice = page.getByRole("status", { name: title, exact: true });
  await notice.getByText(text, { exact: true }).waitFor();
  assert.ok(await notice.getByText(title, { exact: true }).isVisible(), "заголовок виден");
  assert.equal(await page.getByText(/Аванс с IVA требует счёта на аванс|Переплата клиента/u).count(), 0);
  // It stands near the balance: the advance of the client is the same 290,00 €.
  await page.getByText("Аванс клиента · EUR", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(shots, "client-excess-desktop.png"), fullPage: true });

  // Narrow pane: the note wraps, nothing runs off to the side.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText(text, { exact: true }).waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `горизонтальная прокрутка ${overflow}px`);
  await page.screenshot({ path: resolve(shots, "client-excess-mobile.png"), fullPage: true });

  // A new invoice of 300,00 + 63,00: the 290,00 is still unallocated, the note stays; set off against it, the note goes.
  const next = await stand.issue("2026-12-05", [{ description: "Consultas", minor: "30000", vat: "domestic", rate: "21" }]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await render();
  await page.getByText("Регистр сверен с документами: движений 4.", { exact: true }).waitFor();
  await notice.getByText(text, { exact: true }).waitFor();
  const on = new Date().toISOString().slice(0, 10);
  const input = { clientId: "client", contractId: "deal", invoiceId: next.id, minor: "29000", on };
  await stand.call("settlements.offset", { requestId: crypto.randomUUID(), ...input, confirmation: (await stand.call("settlements.previewOffset", input)).token });
  await render();
  await page.getByText("Регистр сверен с документами: движений 6.", { exact: true }).waitFor();
  assert.equal(await notice.count(), 0);
  assert.deepEqual(errors, []);
  console.log("ui-client-excess: ok");
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) {
    await page.screenshot({ path: resolve(shots, "client-excess-failure.png"), fullPage: true });
    console.error("Видимые ошибки:", await page.locator("[role=alert], .ledger-feedback").allTextContents());
  }
  throw error;
} finally {
  await browser.close();
  for (const fn of cleanup.reverse()) await fn();
}
