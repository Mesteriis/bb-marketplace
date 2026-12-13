// Density guard: Ledger surfaces use BB's compact scale instead of the document's 16px.
// Run from the plugin directory with the native-workspace stand variables (see tests/native-workspace/README.md).
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, settingsPath, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

// The scale from src/ui/theme/theme.css, written out as literals on purpose.
// 33 — the one figure above the scale: «Свободно сейчас» on «Обзор» (--ledger-figure-hero).
const allowedFontSizes = [11, 12, 13, 15, 20, 22, 27, 33];
const desktopControlMax = 30;
const touchControlMin = 40;
const sections = [
  "Обзор", "Очередь", "Разбор", "Сроки", "Прогноз", "Конверты", "Месяц договора", "Сводка", "История", "Личные финансы", "Бюджет", "Подписки", "Клиенты", "Банковские счета", "ZenMoney", "Время и встречи", "Закрытие месяца", "Договоры", "Документы", "Счета",
  "Расходы и компенсации", "Банковская сверка", "Налоговое планирование", "Налоги Испании", "Фискальный радар", "IRPF", "Квартальный пакет", "Архив AEAT",
  "Резервные копии",
];
const shots = process.env.LEDGER_DENSITY_SHOTS;

async function seed(rpc, token) {
  await rpc("registry.add", { token, kind: "business", id: "business-test", name: "Компания проверки",
    address: "Учебная улица, дом с очень длинным синтетическим адресом для проверки ширины поля", timeZone: "UTC" });
  await rpc("registry.add", { token, kind: "client", id: "client-test", businessId: "business-test", name: "Клиент проверки" });
  await rpc("registry.add", { token, kind: "contract", id: "contract-test", clientId: "client-test", reference: "Договор проверки" });
  await rpc("registry.setSettlement", { token, clientId: "client-test", contractId: "contract-test",
    contour: "autonomo", currency: "EUR", accountId: "Учебный счёт" });
  await rpc("registry.add", { token, kind: "project", id: "project-test", clientId: "client-test",
    name: "Проект проверки", jiraInstance: "test", jiraProjectKey: "TEST" });
}

/** Visible text, labels and controls inside Ledger surfaces with their computed size. */
function measure() {
  const surfaces = [...document.querySelectorAll(".ledger-theme, .ledger-shell")];
  const controls = "button, input:not([type=checkbox], [type=radio], [type=hidden], [type=range]), select:not([multiple], [size]), summary";
  const seen = new Set();
  const text = [];
  const sized = [];
  const describe = node => `${node.tagName.toLowerCase()}${node.className && typeof node.className === "string"
    ? "." + node.className.trim().split(/\s+/).join(".") : ""} «${(node.textContent || node.value || node.getAttribute("aria-label") || "")
    .trim().slice(0, 40)}» в ${node.parentElement?.closest("[class]")?.className ?? "—"}`;
  for (const surface of surfaces) {
    for (const node of [surface, ...surface.querySelectorAll("*")]) {
      if (seen.has(node) || node.closest("svg") || ["OPTION", "OPTGROUP", "SCRIPT", "STYLE"].includes(node.tagName)) continue;
      seen.add(node);
      if (!node.checkVisibility({ visibilityProperty: true }) || node.getClientRects().length === 0) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const ownText = [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim());
      const isControl = node.matches("button, input, select, textarea, label, summary");
      if (ownText || isControl) text.push([describe(node), parseFloat(getComputedStyle(node).fontSize)]);
      if (node.matches(controls) && !node.matches("summary")) sized.push([describe(node), Math.round(rect.height * 10) / 10]);
    }
  }
  return { text, sized, overflow: document.documentElement.scrollWidth - innerWidth };
}

function assertScale(where, { text, sized, overflow }, mode) {
  assert.ok(text.length > 0, `${where}: нет видимого текста Ledger`);
  assert.ok(sized.length > 0, `${where}: нет видимых элементов управления Ledger`);
  const wrongFont = text.filter(([, size]) => !allowedFontSizes.includes(size));
  assert.deepEqual(wrongFont, [], `${where}: размер шрифта вне шкалы`);
  if (mode === "desktop") {
    assert.deepEqual(sized.filter(([, height]) => height > desktopControlMax), [], `${where}: элементы управления выше ${desktopControlMax}px`);
  } else {
    assert.deepEqual(sized.filter(([, height]) => height < touchControlMin), [], `${where}: элементы управления ниже ${touchControlMin}px`);
  }
  assert.ok(overflow <= 0, `${where}: горизонтальная прокрутка ${overflow}px`);
}

async function walk(page, mode, label) {
  // Desktop is also checked at BB's measured 1163px layout; both modes in light and dark host themes.
  const widths = mode === "desktop" ? [1440, 1163] : [page.viewportSize().width];
  const height = page.viewportSize().height;
  const check = async where => {
    await page.waitForTimeout(250);
    for (const width of widths) {
      await page.setViewportSize({ width, height });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        assertScale(`${label} · ${where} · ${width} · ${theme}`, await page.evaluate(measure), mode);
        if (shots) await page.screenshot({ fullPage: true,
          path: resolve(shots, `${mode}-${width}-${theme}-${where}.png`.replace(/[^\p{L}\d.-]+/gu, "_")) });
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: widths[0], height });
  };
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const openNav = async () => {
    if (!(await nav.isVisible())) await page.getByRole("button", { name: "Панель разделов BB" }).click();
  };

  const go = path => page.evaluate(path => {
    history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
  assert.equal(new URL(page.url()).pathname, workspacePath);
  await page.getByLabel("Ключ доступа").waitFor();
  await check("Вход");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Обзор");

  for (const section of sections) {
    await openNav();
    await openSection(page, section);
    await sectionShown(page, section);
    if (section === "Клиенты") {
      await page.locator("#body").getByRole("combobox", { name: "Клиент", exact: true }).selectOption("client-test");
      await page.getByRole("button", { name: "Изменить клиента" }).click();
      await page.getByRole("button", { name: "Сохранить клиента" }).waitFor();
    }
    await check(section);
  }
  await page.getByRole("button", { name: "Детали", exact: true }).click();
  await page.locator("#right").getByText("Рабочий контекст", { exact: true }).waitFor();
  await openNav();
  await check("Навигация и рабочий контекст");

  await go(settingsPath);
  await page.getByRole("heading", { name: "Конфигурация Ledger" }).waitFor();
  await page.getByRole("region", { name: /Компания проверки/ }).getByLabel("Адрес", { exact: true }).waitFor();
  await page.locator("details").filter({ hasText: "Серверные переменные" }).locator("summary").click();
  await check("Настройки");

}

test("Ledger uses BB's compact scale on every surface", { timeout: 120_000 }, async t => {
  if (shots) await mkdir(shots, { recursive: true });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  // BB's document root is 16px; Ledger must not inherit it.
  const bbRoot = "html, body { font-size: 16px !important; line-height: 1.5; }";

  const desktop = await openLedger(t, { post, rpc });
  await desktop.page.addStyleTag({ content: bbRoot });
  await walk(desktop.page, "desktop", "1440");
  assert.deepEqual(desktop.errors, []);

  const touch = await openLedger(t, { post, rpc, context: {
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
  } });
  await touch.page.addStyleTag({ content: bbRoot });
  assert.equal(await touch.page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "Стенд должен эмулировать сенсор");
  await walk(touch.page, "touch", "390-touch");
  assert.deepEqual(touch.errors, []);
});
