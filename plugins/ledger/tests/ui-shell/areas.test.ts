import assert from "node:assert/strict";
import { test } from "node:test";
import { areaOf, areas, subSections } from "../../src/ui/shell/areas.ts";
import { contextFreeSections, sectionGroups } from "../../src/ui/shell/sections.ts";

test("eight areas in the prototype's order, with its titles", () => {
  assert.deepEqual(areas.map(area => [area.id, area.title]), [
    ["overview", "Обзор"], ["inbox", "Inbox"], ["cashflow", "Cash Flow"], ["work", "Работа и счета"],
    ["finance", "Финансы"], ["taxes", "Налоги"], ["documents", "Документы"], ["settings", "Настройки"],
  ]);
});

test("every section belongs to exactly one area", () => {
  const sections = sectionGroups.flatMap(group => group.items.map(item => item.id)).sort();
  // 25 of the shell, the two of the overview's stage C («Конверты», «Месяц договора»), «Прогноз» of «Cash Flow», «Сводка» of «Налоги»
  // «Очередь» of Inbox and «Разбор» beside it.
  assert.equal(sections.length, 32);
  assert.deepEqual(areas.flatMap(area => [...area.sections]).sort(), sections);
});

test("the area of a section", () => {
  assert.equal(areaOf("irpf"), "taxes");
  assert.equal(areaOf("time"), "inbox");
  assert.equal(areaOf("budget"), "cashflow");
  assert.equal(areaOf("migration"), "settings");
  assert.equal(areaOf("overview"), "overview");
  assert.equal(areaOf("cashflow"), "cashflow");
  assert.equal(areaOf("month"), "work");
});

test("sub-sections: none when the only section carries the area's title, otherwise all, the default first", () => {
  assert.deepEqual(subSections("overview"), []);
  assert.deepEqual(subSections("documents"), []);
  // Inbox opens on its queue, as the prototype's screen; the screen that writes the time stays beside it.
  assert.deepEqual(subSections("inbox"), [{ id: "inbox", title: "Очередь" }, { id: "triage", title: "Разбор" }, { id: "deadlines", title: "Сроки" }, { id: "time", title: "Время и встречи" }]);
  assert.equal(areaOf("inbox"), "inbox");
  assert.equal(contextFreeSections.has("inbox"), true);
  // «Cash Flow» opens on the forecast, as the prototype's screen.
  assert.deepEqual(subSections("cashflow"), [{ id: "forecast", title: "Прогноз" }, { id: "budget", title: "Бюджет" }, { id: "cashflow", title: "Конверты" }]);
  assert.equal(areaOf("forecast"), "cashflow");
  assert.deepEqual(subSections("work").map(row => row.title),
    ["Счета", "Месяц договора", "Клиенты", "Договоры", "Расходы и компенсации", "Закрытие месяца"]);
  // «Налоги» opens on its digest, as the prototype's screen.
  assert.equal(areaOf("taxHome"), "taxes");
  assert.deepEqual(subSections("taxes").map(row => row.title),
    ["Сводка", "Налоги Испании", "IRPF", "Налоговое планирование", "Книги", "Периоды", "Квартальный пакет", "Архив AEAT", "Фискальный радар"]);
});

test("«Перенос MacTower» belongs to «Настройки» and is not offered: it has no place in the navigation", () => {
  assert.deepEqual(subSections("settings").map(row => row.id), ["backup", "history"]);
});

test("every area has a one-line subtitle", () => {
  assert.equal(areas.find(area => area.id === "work")?.subtitle, "От выполненной работы до денег на счёте");
  assert.ok(areas.every(area => area.subtitle.length > 0));
});

// Stage C: «Обзор» is the owner's money as a whole and «Конверты» the regions' — neither follows a client or a month.
test("the summary and the envelopes stand without the context bar; the contract's month keeps it", () => {
  assert.deepEqual([contextFreeSections.has("overview"), contextFreeSections.has("cashflow"), contextFreeSections.has("forecast"), contextFreeSections.has("taxHome"), contextFreeSections.has("month")], [true, true, true, true, false]);
});
