// P6A-10b (3): роль и её права против шаблона ведомства. Шаблон и признак «выдаётся агентам» приходят аргументами;
// ожидания — литералы теста, не рабочие таблицы.
import { describe, expect, it } from "vitest";
import { outsideTemplate, roleNameKey } from "./role.ts";

const TEMPLATE = { base: ["task.view", "workspace.write", "acceptance.record", "campaign.create"], denied: ["acceptance.record"] };
const agents = (action: string): boolean => action !== "campaign.create";

describe("outsideTemplate", () => {
  it("действия из base, не запрещённые и выдаваемые агентам, — внутри шаблона", () => {
    expect(outsideTemplate(["task.view", "workspace.write"], TEMPLATE, agents)).toEqual([]);
  });

  it.each([
    ["нет в base", ["budget.raise"], ["budget.raise"]],
    ["в denied, хотя есть в base", ["acceptance.record"], ["acceptance.record"]],
    ["агентам не выдаётся", ["campaign.create"], ["campaign.create"]],
    ["незнакомое действие", ["future:x"], ["future:x"]],
  ])("%s — вне шаблона", (_label, actions, outside) => {
    expect(outsideTemplate(actions, TEMPLATE, agents)).toEqual(outside);
  });

  it("перечень отсортирован и без повторов", () => {
    expect(outsideTemplate(["z.z", "task.view", "a.a", "z.z"], TEMPLATE, agents)).toEqual(["a.a", "z.z"]);
  });
});

describe("roleNameKey", () => {
  it("сравнение имён — без краевых пробелов и регистра", () => {
    expect(roleNameKey("  Исполнитель ")).toBe("исполнитель");
    expect(roleNameKey("ИСПОЛНИТЕЛЬ")).toBe("исполнитель");
    expect(roleNameKey("Старший  Механик")).toBe("старший  механик");
  });
});

describe("права «только перечнем прав роли» (К5, T1575)", () => {
  const template = { base: ["task.view"], roleOnly: ["review.verify", "acceptance.record"], denied: ["acceptance.record"] };

  it("разрешены вместе с base; запрет шаблона и признак «агентам не выдаётся» сильнее", () => {
    expect(outsideTemplate(["task.view", "review.verify"], template, () => true)).toEqual([]);
    expect(outsideTemplate(["acceptance.record", "task.create"], template, () => true)).toEqual(["acceptance.record", "task.create"]);
    expect(outsideTemplate(["review.verify"], template, () => false)).toEqual(["review.verify"]);
  });
});
