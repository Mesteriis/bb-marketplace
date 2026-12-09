// Small slice 18 against the real server: «Оформить обмен» on «Бюджет» — 150 000,00 ₽ out, 830,00 € came to account A,
// 830,00 € expected on account B, the rate 90,36 before saving; the deal «ожидается» and the month's line; the mark
// «ожидается 830,00 € по обмену» beside B's balance on «Банковские счета»; the statement row of B (written into the stand's
// base: a second owner session would end the browser's) — the question with its candidate, «Это оно» closes the deal;
// «Отменить сделку». 1280 and 390 px, light and dark: no scroll sideways, the text scale. Synthetic data only.
// Run with the native-workspace stand variables (tests/native-workspace/README.md); LEDGER_SCREENSHOTS saves screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_SCREENSHOTS && resolve(process.env.LEDGER_SCREENSHOTS, "exchange");
const scale = new Set([11, 12, 13, 15, 20, 22]);
const flat = text => text.replace(/\s+/gu, " ").trim();

async function seed(rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const load = async (id, lines) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  const ru = (await call("accounts.create", { bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current",
    currencies: ["RUB"], requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
      inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" } })).id;
  const a = (await call("accounts.create", { bank: "Banco A Sintético", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } })).id;
  const b = (await call("accounts.create", { bank: "Banco B Sintético", holder: "Synthetic Spouse", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "CAIXESBBXXX" } })).id;
  await load(ru, ["r1,2026-12-10,-150000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый"]);
  await load(a, ["e1,2026-12-11,830.00,EUR,Transfer from SYNTHETIC FRIEND"]);
  await load(b, ["b0,2026-12-01,-12.00,EUR,Comisión mantenimiento"]);
  await call("personal.label", { operations: [{ account: ru, id: "r1" }, { account: a, id: "e1" }], sphere: "exchange" });
  return { ru, a, b };
}

test("обмен: оформить сделку с ожидаемым, пометка у остатка, вопрос по выписке и закрытие, отмена; 1280 и 390, обе темы", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T09:00:00Z") });
  const { post, rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const ids = await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-15T09:00:00Z" }, workspacePath);
  if (shots) await mkdir(shots, { recursive: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await body.getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();

  async function look(tag, root) {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await page.waitForTimeout(100);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${tag} · ${width} · ${theme}: прокрутка вбок`);
        const layout = await root.evaluate(node => {
          const sizes = [...node.querySelectorAll("*")].filter(item => [...item.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())
            && item.getClientRects().length).map(item => parseFloat(getComputedStyle(item).fontSize));
          const right = node.getBoundingClientRect().right + 1;
          const overflow = [...node.querySelectorAll("*")].filter(item => item.getClientRects().length && item.getBoundingClientRect().right > right)
            .map(item => item.className || item.tagName).slice(0, 5);
          return { sizes: [...new Set(sizes)], overflow };
        });
        assert.ok(layout.sizes.every(size => scale.has(size)), `${tag} · ${width} · ${theme}: шкала текста ${layout.sizes}`);
        assert.deepEqual(layout.overflow, [], `${tag} · ${width} · ${theme}: выход за край`);
        if (shots) await root.screenshot({ path: resolve(shots, `exchange-${tag}-${width}-${theme}.png`) });
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 1280, height: 1000 });
  }

  await nav.getByRole("button", { name: "Бюджет", exact: true }).click();
  await body.getByRole("heading", { name: "Бюджет", level: 1, exact: true }).waitFor();
  const panel = body.getByRole("region", { name: "Обмен валюты" });
  // By keyboard (review of small slice 18, «клавиатура и фокус»): the disclosure, the credit, the account, the sum, the button.
  await panel.getByText("Оформить обмен", { exact: true }).first().focus();
  await page.keyboard.press("Enter");
  await panel.getByText("Пришло за день до и неделю после списания", { exact: true }).waitFor();
  const credit = panel.getByRole("checkbox", { name: /830,00\s€ · Transfer from SYNTHETIC FRIEND/u });
  await credit.focus();
  await page.keyboard.press("Space");
  assert.equal(await credit.isChecked(), true);
  await panel.getByLabel("Ожидается на счёт", { exact: true }).selectOption({ label: "Banco B Sintético •• 6789" });
  await panel.getByLabel("Сумма ожидаемого", { exact: true }).focus();
  await page.keyboard.type("830,00");
  await panel.getByText("Курс сделки 90,36 (справочно)", { exact: true }).waitFor();
  await look("оформление", panel);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Оформить обмен");
  await page.keyboard.press("Enter");
  const deals = panel.getByRole("list", { name: "Сделки обмена" });
  await deals.locator("li").first().waitFor();
  assert.equal(flat(await deals.locator(".ledger-budget-row-title").first().innerText()),
    "150 000,00 ₽ → 830,00 € + ожидается 830,00 € (Banco B Sintético •• 6789)");
  assert.equal(flat(await deals.locator(".ledger-budget-row-detail").first().innerText()), "10.12.2026 · ожидается · курс 90,36");
  assert.equal(flat(await panel.getByLabel("Обмен месяца").innerText()),
    "ушло 150 000,00 ₽; пришло 830,00 € · ожидается 830,00 €");
  await look("ожидается", panel);

  // «Банковские счета»: the mark beside B's balance, not in it.
  await nav.getByRole("button", { name: "Банковские счета", exact: true }).click();
  await body.getByRole("heading", { name: "Банковские счета", level: 1, exact: true }).waitFor();
  await body.getByText("ожидается 830,00 € по обмену", { exact: true }).waitFor();
  assert.equal(await body.getByText("ожидается 830,00 € по обмену", { exact: true }).count(), 1);

  // B's statement row comes (written into the base): the question with its candidate; «Это оно» closes the deal.
  bb.storage.database().prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)")
    .run(ids.b, "s1", "2026-12-13", "83000", "EUR", "Internal transfer to contract 0000000");
  await nav.getByRole("button", { name: "Бюджет", exact: true }).click();
  await body.getByRole("heading", { name: "Бюджет", level: 1, exact: true }).waitFor();
  const question = panel.getByRole("button", { name: /^Это оно: 13\.12\.2026 · 830,00\s€$/u });
  await question.waitFor();
  await look("вопрос", panel);
  await question.click();
  await panel.getByText("10.12.2026 · закрыто · курс 90,36", { exact: true }).waitFor();
  assert.equal(flat(await panel.getByLabel("Обмен месяца").innerText()), "ушло 150 000,00 ₽; пришло 1 660,00 €");
  await look("закрыто", panel);
  await panel.getByRole("button", { name: "Отменить сделку", exact: true }).click();
  await panel.getByText("Оформить обмен", { exact: true }).first().waitFor();
  assert.equal(await panel.getByRole("list", { name: "Сделки обмена" }).count(), 0);
  assert.deepEqual(errors, []);
});
