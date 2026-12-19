import { describe, expect, it } from "vitest";
import { createOperationRegistry } from "./registry.ts";

const handler = () => ({ entityRefs: [] });

describe("реестр операций", () => {
  it("registerOperation хранит обработчик и действие права", () => {
    const reg = createOperationRegistry();
    reg.registerOperation("task.create", handler, "task.create");
    expect(reg.get("task.create")).toEqual({ name: "task.create", handler, permissionAction: "task.create" });
    expect(reg.names()).toEqual(["task.create"]);
  });
  it("неизвестное имя → undefined", () => {
    expect(createOperationRegistry().get("task.nope")).toBeUndefined();
  });
  it("повторная регистрация имени — ошибка, прежняя остаётся", () => {
    const reg = createOperationRegistry();
    reg.registerOperation("task.create", handler, "task.create");
    expect(() => reg.registerOperation("task.create", () => ({ entityRefs: [] }), "x")).toThrow(/task\.create/);
    expect(reg.get("task.create")?.handler).toBe(handler);
  });
  it.each(["", "task", "Task.create", "task..create", "task.create ", ".create", "task.1x"])("имя «%s» недопустимо", (name) => {
    expect(() => createOperationRegistry().registerOperation(name, handler, "a.b")).toThrow(/имя/i);
  });
  it("пустое действие права недопустимо: операция без права не регистрируется", () => {
    expect(() => createOperationRegistry().registerOperation("task.create", handler, " ")).toThrow(/действие/i);
  });
  it("допускает вложенные имена каталога ADR-0006 §3", () => {
    const reg = createOperationRegistry();
    reg.registerOperation("special.assassinorum.propose", handler, "special.assassinorum.propose");
    reg.registerOperation("node.request_admission", handler, "node.request_admission");
    expect(reg.names()).toEqual(["special.assassinorum.propose", "node.request_admission"]);
  });
});
