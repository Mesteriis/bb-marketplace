import { describe, expect, it } from "vitest";
import { ru } from "../i18n/ru.ts";
import { BOARD_RU } from "../i18n/ru/board.ts";
import { columnsFor, columnTitleKey, stageOf } from "./stage-config.ts";

const CATALOGUE: Readonly<Record<string, string>> = { ...ru, ...BOARD_RU };
const titles = (filters: Record<string, readonly string[]>) => columnsFor(filters).map((phase) => CATALOGUE[columnTitleKey(phase)]);

// Card P4-04 (4).
describe("columns and stage of a card", () => {
  it("six columns with their labels", () => {
    expect(titles({})).toEqual(["Входящие", "Анализ", "Готово к работе", "Работа", "Проверка", "Принято"]);
    expect(titles({ phase: ["work"] })).toEqual(["Входящие", "Анализ", "Готово к работе", "Работа", "Проверка", "Принято"]);
  });
  it("«Архив» and «Отменённые» follow when the phase filter names them, in that order", () => {
    expect(titles({ phase: ["archived"] }).slice(6)).toEqual(["Архив"]);
    expect(titles({ phase: ["cancelled", "archived"] }).slice(6)).toEqual(["Архив", "Отменённые"]);
  });
  it("own stage name: on the project board it is shown, on the common one it is the hint", () => {
    const task = { phase: "work" as const, stageName: "Сборка" };
    expect(stageOf(task, true)).toEqual({ name: "Сборка" });
    expect(stageOf(task, false)).toEqual({ key: "status.phase.work", hint: "Сборка" });
    expect(stageOf({ ...task, stageName: null }, true)).toEqual({ key: "status.phase.work" });
    expect(stageOf({ ...task, stageName: null }, false)).toEqual({ key: "status.phase.work" });
  });
});
