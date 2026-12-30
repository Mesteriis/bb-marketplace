import { describe, expect, it } from "vitest";
import { UI_SHELL_KEYS } from "../../core/i18n/keys/ui-shell.ts";
import { UI_SHELL_RU } from "../i18n/ru/ui-shell.ts";
import { LEFT_COLLAPSED, LEFT_WIDTH, RIGHT_COLLAPSED, RIGHT_WIDTH, initialPaneState, leftWidth, paneReducer, rightWidth } from "./pane-state.ts";
import { PANE_ORDER, PANE_TESTID } from "./slots.ts";

describe("состояние панелей", () => {
  it("ширины по умолчанию оболочки", () => {
    expect([LEFT_WIDTH, LEFT_COLLAPSED, RIGHT_WIDTH, RIGHT_COLLAPSED]).toEqual([280, 48, 360, 48]);
  });
  it("переключение и ширины", () => {
    const s0 = initialPaneState();
    expect(s0).toEqual({ leftCollapsed: false, rightCollapsed: false });
    expect([leftWidth(s0), rightWidth(s0)]).toEqual([280, 360]);
    const s1 = paneReducer(s0, { type: "toggle-left" });
    expect(s1).toEqual({ leftCollapsed: true, rightCollapsed: false });
    expect([leftWidth(s1), rightWidth(s1)]).toEqual([48, 360]);
    expect(paneReducer({ leftCollapsed: true, rightCollapsed: true }, { type: "toggle-right" })).toEqual({ leftCollapsed: true, rightCollapsed: false });
  });
  it("порядок областей и идентификаторы для тестов", () => {
    expect(PANE_ORDER).toEqual(["projects", "board", "right"]);
    expect(PANE_TESTID).toEqual({ projects: "projects-pane", board: "board-pane", right: "right-pane" });
  });
  it("каталог области ui-shell: ключи и русские строки совпадают, пустых нет", () => {
    expect(Object.keys(UI_SHELL_RU).sort()).toEqual([...UI_SHELL_KEYS].sort());
    for (const v of Object.values(UI_SHELL_RU)) expect(v.trim()).not.toBe("");
  });
});
