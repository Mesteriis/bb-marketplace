// P4-15: у каждого значения, которое показывает форма роли, есть подпись по-русски, а не код.
import { describe, expect, it } from "vitest";
import { PERMISSION_ACTIONS } from "../../core/application/permissions/vocab.ts";
import { readRosterOptions } from "../../core/application/view/roster-read.ts";
import { rightsFor } from "./rights-model.ts";
import { nameOf, rosterT } from "./text.ts";

describe("подписи экрана «Агенты»", () => {
  it("у каждого ведомства и у каждого права, которое может показать форма роли, есть подпись", () => {
    for (const { department } of readRosterOptions().departments) {
      expect(nameOf(rosterT, "department", department), department).not.toBe(department);
      for (const { action } of rightsFor(department, [])) expect(nameOf(rosterT, "right", action), action).not.toBe(action);
    }
  });
  it("у каждого права словаря есть своя подпись: перечень подписи не называет известное право неизвестным", () => {
    const names = PERMISSION_ACTIONS.map((action) => nameOf(rosterT, "right", action));
    expect(PERMISSION_ACTIONS.filter((action, index) => names[index] === action)).toEqual([]);
    expect(new Set(names).size).toBe(PERMISSION_ACTIONS.length);
    expect(["mcp.call", "question.answer", "requirement.modify", "freeze_new", "request_stop"].map((action) => nameOf(rosterT, "right", action)))
      .toEqual(["Вызывать инструменты MCP", "Отвечать на вопросы", "Менять требования", "Замораживать новые запуски", "Просить остановить попытку"]);
  });
  it("значения без подписи показаны как есть", () => {
    expect(nameOf(rosterT, "right", "x.new")).toBe("x.new");
    expect(nameOf(rosterT, "department", "constructor")).toBe("constructor");
  });
});
