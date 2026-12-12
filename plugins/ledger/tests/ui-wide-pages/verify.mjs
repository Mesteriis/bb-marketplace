// The wide dashboard's first rule (docs/specs/2026-12-11-ui-wide-dashboard-design.md, S1) on the native-workspace stand
// (variables: tests/native-workspace/README.md): every section takes the pane less its gutters — at 2560 px that is
// 2560 − 221 px of BB's panel − 56 px, at the border pane of 1500 px 1444 px — and none scrolls sideways. The sections
// are written here by name: a new one has to be laid out for the width and added.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const sections = ["Обзор", "Inbox", "Разбор", "Время и встречи", "Прогноз", "Бюджет", "Конверты",
  "Счета", "Месяц договора", "Клиенты", "Договоры", "Расходы и компенсации", "Закрытие месяца",
  "Личные финансы", "Банковские счета", "Подписки", "ZenMoney", "Банковская сверка",
  "Сводка", "Налоги Испании", "IRPF", "Налоговое планирование", "Книги", "Периоды", "Квартальный пакет", "Архив AEAT", "Фискальный радар",
  "Документы", "Резервные копии", "История"];
/** The neighbours a tab carries with nothing chosen — the tabs of «Cash Flow», «Финансы» and «Налоги» (W8); a contract's neighbours need a contract. */
const finance = ["Рядом: Личные финансы", "Рядом: Подписки"];
const neighbours = { "Прогноз": ["Рядом: Бюджет", "Рядом: Конверты"], "Бюджет": ["Рядом: Прогноз", "Рядом: Конверты"], "Личные финансы": ["Рядом: Подписки"], "Банковские счета": finance, "Подписки": ["Рядом: Личные финансы"], "ZenMoney": finance, "Банковская сверка": finance,
  "IRPF": ["Рядом: Налоги Испании"], "Налоговое планирование": ["Рядом: Налоги Испании"], "Книги": ["Рядом: Налоги Испании"], "Периоды": ["Рядом: Налоги Испании"],
  "Квартальный пакет": ["Рядом: Налоги Испании"], "Архив AEAT": ["Рядом: Налоги Испании"], "Фискальный радар": ["Рядом: Налоги Испании"] };
/** The section's title in the navigation where it differs from the page's name here. */
const section = title => title === "Inbox" ? "Очередь" : title;

test("широкая панель: каждый раздел занимает её всю, вбок ничего не уходит", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await rpc("registry.add", { token, kind: "business", id: "biz", name: "Synthetic Autónomo" });
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath);
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const measure = () => page.evaluate(() => ({ width: Math.round(document.querySelector(".ledger-page-content").getBoundingClientRect().width),
    sideways: document.documentElement.scrollWidth - innerWidth }));
  for (const title of sections) {
    await page.setViewportSize({ width: 2560, height: 1200 });
    await openSection(page, section(title));
    await sectionShown(page, section(title));
    await page.waitForTimeout(400);
    assert.deepEqual(await measure(), { width: 2283, sideways: 0 }, `${title} · 2560`);
    // The neighbours stand in a 460 px column at the page's right edge; a tab without them has no such column.
    const expected = neighbours[title] ?? [];
    if (expected.length) await page.locator(".ledger-near").nth(expected.length - 1).waitFor();
    assert.deepEqual(await page.evaluate(() => {
      const cards = [...document.querySelectorAll(".ledger-near")];
      const content = document.querySelector(".ledger-page-content").getBoundingClientRect();
      return { names: cards.map(node => node.getAttribute("aria-label")), widths: [...new Set(cards.map(node => Math.round(node.getBoundingClientRect().width)))],
        edge: [...new Set(cards.map(node => Math.round(content.right - node.getBoundingClientRect().right)))] };
    }), { names: expected, widths: expected.length ? [460] : [], edge: expected.length ? [0] : [] }, `${title} · соседи`);
    // A page with neighbours left alone asks the server nothing more: their reads do not start the page's again.
    if (expected.length) {
      await page.waitForTimeout(700);
      const before = calls.protected;
      await page.waitForTimeout(1200);
      assert.equal(calls.protected - before, 0, `${title}: страница перечитывает сама себя`);
    }
    // The border of the wide layout: a pane of 1500 px.
    await page.setViewportSize({ width: 1721, height: 1000 });
    await page.waitForTimeout(250);
    assert.deepEqual(await measure(), { width: 1444, sideways: 0 }, `${title} · 1721`);
  }
  assert.deepEqual(errors, []);
});
