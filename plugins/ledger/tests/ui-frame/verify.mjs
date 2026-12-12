// Frame guard: one context bar for every section, Russian month and date controls, own file and disclosure
// controls, a wide work area and a details panel without empty rows. Uses the native-workspace stand.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, settingsPath, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const sections = [
  "Обзор", "История", "Клиенты", "Время и встречи", "Закрытие месяца", "Договоры", "Документы", "Счета",
  "Расходы и компенсации", "Банковская сверка", "Налоговое планирование", "Квартальный пакет", "Архив AEAT",
  "Резервные копии",
];
const englishMonths = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/i;
const shots = process.env.LEDGER_FRAME_SHOTS;

async function seed(rpc, token) {
  await rpc("registry.add", { token, kind: "business", id: "business-test", name: "Компания проверки", timeZone: "UTC" });
  await rpc("registry.add", { token, kind: "client", id: "client-test", businessId: "business-test", name: "Клиент проверки" });
  await rpc("registry.add", { token, kind: "contract", id: "contract-test", clientId: "client-test", reference: "Договор проверки" });
  await rpc("registry.setSettlement", { token, clientId: "client-test", contractId: "contract-test",
    contour: "autonomo", currency: "EUR", accountId: "Учебный счёт" });
  await rpc("registry.add", { token, kind: "project", id: "project-test", clientId: "client-test", name: "Проект проверки" });
  await rpc("registry.add", { token, kind: "client", id: "employer-test", businessId: "business-test", name: "Работодатель проверки" });
  await rpc("registry.add", { token, kind: "contract", id: "employment-test", clientId: "employer-test", reference: "Трудовой договор проверки" });
  await rpc("registry.setSettlement", { token, clientId: "employer-test", contractId: "employment-test",
    contour: "employment", currency: "RUB", accountId: "Зарплатный счёт" });
  const binding = { clientId: "client-test", contractId: "contract-test", account: "Учебный счёт" };
  const csv = "id,date,amount,currency,description\nreceipt,2026-11-13,59.50,EUR,Synthetic receipt";
  const preview = await rpc("bank.previewImport", { token, ...binding, csv });
  await rpc("bank.applyImport", { token, ...binding, csv, confirmation: preview.token });
}

function bar(page) {
  return page.getByRole("region", { name: "Контекст расчётов" });
}

/**
 * Opens every section, one at a time, each seen open before the next is looked for: the list of closed sections
 * changes with every click (a section leaves it, the ones inside it join), so it is read anew each time and a click
 * that has not landed yet is never repeated on the same section.
 */
async function openAllDisclosures(page) {
  // Two looks in a row must find nothing closed: a section's inner ones may be drawn a moment after it opens.
  let empty = 0;
  for (let step = 0; step < 200; step++) {
    const summary = await page.locator("#body details:not([open]) > summary:visible").first().elementHandle({ timeout: 300 }).catch(() => null);
    if (!summary) {
      if (++empty === 2) return;
      continue;
    }
    empty = 0;
    await summary.click();
    await page.waitForFunction(node => !node.isConnected || node.parentElement.open, summary);
  }
  throw new Error("Разделы не раскрылись за 200 шагов.");
}

/** System controls and English text that must not reach the owner. */
function foreignControls() {
  const body = document.getElementById("body");
  const visible = node => node.checkVisibility({ visibilityProperty: true }) && node.getBoundingClientRect().width > 2;
  return {
    marker: [...body.querySelectorAll("details > summary")].filter(visible)
      .filter(node => getComputedStyle(node).display === "list-item").map(node => node.textContent.trim()),
    nativePickers: [...body.querySelectorAll("input[type=date], input[type=month], input[type=file]")].filter(visible)
      .map(node => `${node.type}:${node.name}`),
    text: body.innerText,
  };
}

async function assertNoForeign(page, where) {
  const found = await page.evaluate(foreignControls);
  assert.deepEqual(found.marker, [], `${where}: системный треугольник у summary`);
  assert.deepEqual(found.nativePickers, [], `${where}: системные поля даты, месяца или файла`);
  assert.doesNotMatch(found.text, englishMonths, `${where}: английские названия месяцев`);
  assert.doesNotMatch(found.text, /Choose File|No file chosen|mm\/dd\/yyyy/i, `${where}: английский текст системных полей`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${where}: прокрутка вбок`);
}

test("Ledger frame: shared context, Russian controls, wide content", { timeout: 180_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  if (shots) await mkdir(shots, { recursive: true });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-11-20T10:00:00Z" }, workspacePath + "/month");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Месяц договора");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const go = async section => {
    await openSection(page, section);
    await sectionShown(page, section);
  };

  // The only autónomo client and its only contract are chosen without asking.
  const context = bar(page);
  await context.getByText("Договор проверки", { exact: true }).waitFor();
  assert.equal(await context.getByRole("combobox", { name: "Клиент", exact: true }).inputValue(), "client-test");
  await context.getByText("Учебный счёт · EUR", { exact: true }).waitFor();
  assert.equal(await context.getByRole("combobox", { name: "Проект", exact: true }).inputValue(), "project-test");

  // Month switcher in Russian.
  const month = context.getByRole("group", { name: "Расчётный месяц" });
  const shown = () => month.locator("output").textContent();
  assert.equal(await shown(), "Ноябрь 2026");
  await month.getByRole("button", { name: "Следующий месяц" }).click();
  assert.equal(await shown(), "Декабрь 2026");
  await month.getByRole("button", { name: "Предыдущий месяц" }).click();
  await month.getByRole("button", { name: "Предыдущий месяц" }).click();
  assert.equal(await shown(), "Октябрь 2026");
  await month.getByRole("button", { name: "Следующий месяц" }).click();
  assert.equal(await shown(), "Ноябрь 2026");

  // Dates read as дд.мм.гггг.
  const pending = page.getByRole("region", { name: "Ближайшие сверки", exact: true });
  await pending.getByText("Ожидает действия, по данным на 20.11.2026", { exact: true }).waitFor();
  await pending.getByText("Выписка за ноябрь 2026", { exact: true }).waitFor();

  // The choice survives sections; no section repeats the client selector.
  for (const section of ["Закрытие месяца", "Договоры", "Время и встречи", "Расходы и компенсации"]) {
    await go(section);
    assert.equal(await context.getByRole("combobox", { name: "Клиент", exact: true }).inputValue(), "client-test", section);
    assert.equal(await shown(), "Ноябрь 2026", section);
    assert.equal(await page.locator("#body").getByRole("combobox", { name: "Клиент", exact: true }).count(), 1, section);
  }
  // Kit button ranks hold inside the old work screens: the primary wears the accent, the quiet one has no border.
  for (const section of ["Время и встречи", "Клиенты", "Договоры"]) {
    await go(section);
    const body = page.locator("#body main");
    await body.locator('.ledger-button[data-rank="primary"]').first().waitFor();
    const ranks = await body.evaluate(root => {
      const accent = getComputedStyle(root.querySelector(".ledger-shell, .ledger-theme") ?? root).getPropertyValue("--ledger-accent").trim();
      const probe = document.createElement("i");
      probe.style.color = accent;
      root.append(probe);
      const accentColour = getComputedStyle(probe).color;
      probe.remove();
      const visible = node => node.getBoundingClientRect().width > 0;
      const primary = [...root.querySelectorAll('.ledger-button[data-rank="primary"]')].filter(visible)
        .map(node => getComputedStyle(node).backgroundColor === accentColour);
      const quiet = [...root.querySelectorAll('.ledger-button[data-rank="quiet"]')].filter(visible)
        .map(node => getComputedStyle(node).borderTopColor);
      const plain = [...root.querySelectorAll(".ledger-work button:not(.ledger-button, .ledger-row-action, [role='tab'], .ledger-disclosure-summary)")]
        .filter(visible).map(node => node.textContent.trim());
      return { primary, quiet, plain };
    });
    assert.ok(ranks.primary.length > 0 && ranks.primary.every(Boolean), `Главная кнопка без акцента · ${section}: ${ranks.primary}`);
    assert.ok(ranks.quiet.length > 0, `Нет тихой кнопки · ${section}`);
    assert.deepEqual([...new Set(ranks.quiet)], ["rgba(0, 0, 0, 0)"], `Рамка у тихой кнопки · ${section}`);
    assert.deepEqual(ranks.plain, [], `Кнопки не из kit · ${section}`);
  }
  // Time opens on the month.
  await go("Время и встречи");
  await page.getByRole("tablist", { name: "Время и встречи" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Сегодня", exact: true }).count(), 0);
  // The selected tab stands out: an accent underline and the main ink; the other has neither, in both themes.
  for (const dark of [false, true]) {
    await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
    const tabs = await page.getByRole("tab").evaluateAll(items => items.map(item => {
      const style = getComputedStyle(item);
      return { selected: item.getAttribute("aria-selected"), border: style.borderBottomColor, width: style.borderBottomWidth,
        color: style.color, accent: getComputedStyle(item.closest(".ledger-shell, .ledger-theme")).getPropertyValue("--ledger-accent").trim() };
    }));
    const [selected, other] = [tabs.find(tab => tab.selected === "true"), tabs.find(tab => tab.selected === "false")];
    assert.ok(selected && other, "две вкладки");
    assert.equal(selected.width, "2px");
    assert.equal(other.border, "rgba(0, 0, 0, 0)", `невыбранная без подчёркивания · ${dark ? "тёмная" : "светлая"}`);
    assert.notEqual(selected.border, "rgba(0, 0, 0, 0)", `выбранная с подчёркиванием · ${dark ? "тёмная" : "светлая"}`);
    assert.notEqual(selected.color, other.color, `цвет выбранной и невыбранной · ${dark ? "тёмная" : "светлая"}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  await go("Клиенты");
  await context.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("employer-test");
  await context.getByText("Трудовой договор проверки", { exact: true }).waitFor();
  await go("Договоры");
  assert.equal(await context.getByRole("combobox", { name: "Клиент", exact: true }).inputValue(), "employer-test");
  await context.getByText("Зарплатный счёт · RUB", { exact: true }).waitFor();
  await context.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("client-test");
  await context.getByText("Договор проверки", { exact: true }).waitFor();

  // Date field: ISO paste and typing both end as 02.12.2026.
  await openAllDisclosures(page);
  const rateDate = page.getByLabel("Дата проверки ставки", { exact: true });
  await rateDate.fill("2026-12-02");
  await rateDate.blur();
  assert.equal(await rateDate.inputValue(), "02.12.2026");
  assert.equal(await page.locator('input[type="hidden"][name="rateDate"]').inputValue(), "2026-12-02");
  await rateDate.fill("");
  await rateDate.pressSequentially("02122026");
  assert.equal(await rateDate.inputValue(), "02.12.2026");
  assert.equal(await rateDate.getAttribute("placeholder"), "дд.мм.гггг");
  // A wrong day is marked on the field and explained under it, not only in the browser's bubble.
  await rateDate.fill("31.02.2026");
  await rateDate.blur();
  assert.equal(await rateDate.getAttribute("aria-invalid"), "true");
  const dateError = page.getByText("Введите дату в формате дд.мм.гггг.", { exact: true });
  await dateError.waitFor();
  assert.ok((await rateDate.getAttribute("aria-describedby")).split(" ").includes(await dateError.getAttribute("id")));
  await rateDate.fill("02.12.2026");
  await rateDate.blur();
  assert.equal(await rateDate.getAttribute("aria-invalid"), null);
  assert.equal(await dateError.count(), 0);
  // At most one primary action on «Договоры», even with every block open.
  assert.ok(await page.locator("#body main").locator(".lw-primary, .ledger-record-primary, [data-rank='primary']")
    .filter({ visible: true }).count() <= 1);

  // «Счета»: a lone card spans the row; the contour badge stands apart from the bar and reads clearly.
  await go("Счета");
  // «Счета» is one table for the year across the work area.
  const spans = await page.locator("#body").getByRole("region", { name: "Счета за год" }).evaluate(section =>
    [section.getBoundingClientRect().width, section.closest("main").getBoundingClientRect().width]);
  assert.ok(spans[0] >= spans[1] - 64, `Таблица «Счетов» уже рабочей области: ${spans}`);
  for (const dark of [false, true]) {
  await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
  const badge = await context.locator(".ledger-badge").first().evaluate(node => {
    // Computed colours may be oklab() or color(); a canvas pixel gives sRGB bytes for any of them.
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const parse = value => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = value;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = rgb => {
      const [r, g, b] = rgb.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(node);
    let surface = node.parentElement;
    while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") surface = surface.parentElement;
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const [fg, bg] = [luminance(parse(style.color)), luminance(parse(style.backgroundColor))];
    const under = luminance(parse(getComputedStyle(surface ?? document.body).backgroundColor));
    return { contrast: ratio(fg, bg), differs: ratio(bg, under) >= 1.15 };
  });
  assert.ok(badge.contrast >= 4.5, `Контраст значка ${badge.contrast}, тёмная: ${dark}`);
  assert.equal(badge.differs, true, `Значок не отличается от фона строки, тёмная: ${dark}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // Quiet buttons and row actions read at 4.5:1 or more on their card, with the stand's theme and with no host
  // palette at all; a disabled one is clearly dimmer (at most 3:1).
  for (const dark of [false, true]) for (const palette of [true, false]) {
    await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
    const measured = await page.locator("#body .ledger-shell, #body .ledger-theme").first().evaluate((shell, palette) => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const parse = value => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = value;
        canvas.fillRect(0, 0, 1, 1);
        return [...canvas.getImageData(0, 0, 1, 1).data];
      };
      const luminance = rgb => {
        const [r, g, b] = rgb.slice(0, 3).map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const card = document.createElement("div");
      card.className = "ledger-overview-card";
      if (!palette) card.setAttribute("style", "--primary: initial; --muted-foreground: initial; --accent: initial");
      card.innerHTML = '<button class="ledger-button" data-rank="quiet">Тихая</button>'
        + '<button class="ledger-button" data-rank="quiet" disabled>Отключённая</button>'
        + '<ul class="ledger-row-list"><li class="ledger-row"><button class="ledger-row-action">Открыть</button></li></ul>';
      shell.append(card);
      let surface = card;
      while (getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") surface = surface.parentElement;
      const background = parse(getComputedStyle(surface).backgroundColor);
      const seen = node => {
        const style = getComputedStyle(node);
        const fg = parse(style.color);
        const alpha = (fg[3] / 255) * Number(style.opacity);
        const mixed = fg.slice(0, 3).map((value, index) => value * alpha + background[index] * (1 - alpha));
        return Math.round(ratio(luminance(mixed), luminance(background)) * 100) / 100;
      };
      const [quiet, disabled, row] = [...card.querySelectorAll("button")].map(seen);
      card.remove();
      return { quiet, disabled, row };
    }, palette);
    const where = `${dark ? "тёмная" : "светлая"}, ${palette ? "палитра стенда" : "без палитры хоста"}`;
    assert.ok(measured.quiet >= 4.5, `Тихая кнопка ${measured.quiet}:1 · ${where}`);
    assert.ok(measured.row >= 4.5, `Действие строки ${measured.row}:1 · ${where}`);
    assert.ok(measured.disabled <= 3, `Отключённая тихая ${measured.disabled}:1 · ${where}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // Details panel: chosen values only, no empty rows; the work area stays wide next to it.
  await page.getByRole("button", { name: "Детали", exact: true }).click();
  const details = page.locator("#right").getByRole("region", { name: "Рабочий контекст Ledger" });
  await details.getByText("Клиент проверки", { exact: true }).waitFor();
  await details.getByText("Договор проверки", { exact: true }).waitFor();
  await details.getByText("Учебный счёт · EUR", { exact: true }).waitFor();
  await details.getByText("Ноябрь 2026", { exact: true }).waitFor();
  assert.doesNotMatch(await details.innerText(), /Не выбран/);
  assert.ok((await page.locator("#body main").boundingBox()).width >= 760, "Рабочая область уже 760px");

  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const section of sections) {
      if (width === 390) await page.getByRole("button", { name: "Панель разделов BB" }).click();
      await go(section);
      await openAllDisclosures(page);
      await page.waitForTimeout(250);
      for (const theme of ["light", "dark"]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await assertNoForeign(page, `${section} · ${width} · ${theme}`);
        if (shots) await page.screenshot({ fullPage: true,
          path: resolve(shots, `${width}-${theme}-${section}.png`.replace(/[^\p{L}\d.-]+/gu, "_")) });
      }
    }
    await page.evaluate(path => {
      history.pushState(null, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, settingsPath);
    await page.getByRole("heading", { name: "Конфигурация Ledger" }).waitFor();
    await openAllDisclosures(page);
    await page.waitForTimeout(250);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await assertNoForeign(page, `Настройки · ${width} · ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `${width}-${theme}-Настройки.png`) });
    }
    await page.evaluate(path => {
      history.pushState(null, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, workspacePath);
    await sectionShown(page, "Обзор");
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  assert.deepEqual(errors, []);
});
