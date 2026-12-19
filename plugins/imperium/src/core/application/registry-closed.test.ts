// P3B-02 (T203 F-09): закрытый словарь действий и закрытие регистрации после старта.
import { describe, expect, it } from "vitest";
import { createOperationRegistry } from "./registry.ts";
import { PERMISSION_ACTIONS } from "./permissions/vocab.ts";

const handler = () => ({ entityRefs: [] });

describe("реестр с закрытым словарём", () => {
  it("действие вне словаря отвергается, из словаря — принимается", () => {
    const reg = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    expect(() => reg.registerOperation("task.create", handler, "task.make" as never)).toThrow(/словар/);
    reg.registerOperation("task.create", handler, "task.create");
    expect(reg.get("task.create")?.permissionAction).toBe("task.create");
  });
  it("после seal() регистрация — отказ; ранее зарегистрированное доступно", () => {
    const reg = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    reg.registerOperation("task.create", handler, "task.create");
    reg.seal();
    expect(() => reg.registerOperation("task.update", handler, "task.update")).toThrow(/закрыта/);
    expect(reg.names()).toEqual(["task.create"]);
  });
  it("реестр без словаря (P3B-01) ведёт себя прежде", () => {
    const reg = createOperationRegistry();
    reg.registerOperation("a.b", handler, "anything");
    expect(reg.names()).toEqual(["a.b"]);
  });
});
