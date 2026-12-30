import { describe, expect, it } from "vitest";
import { matchesSearch } from "./search.ts";

const task = (title: string, taskId = "t1", requirementCodes: readonly string[] = []) => ({ taskId, title, requirementCodes });
const PLATFORM = task("Изменение ТЗ: добавить платформу");

// Card P4-04 (2).
describe("search over id, title and requirement codes", () => {
  it("«платформ» and «тз» find the task", () => {
    expect(matchesSearch(PLATFORM, "платформ")).toBe(true);
    expect(matchesSearch(PLATFORM, "тз")).toBe(true);
    expect(matchesSearch(PLATFORM, "  Платформ  ")).toBe(true);
    expect(matchesSearch(PLATFORM, "склад")).toBe(false);
  });
  it("«ё» and «е» are one letter, on both sides", () => {
    expect(matchesSearch(task("Ёлка зелёная"), "елка")).toBe(true);
    expect(matchesSearch(task("Елка"), "ёлка")).toBe(true);
  });
  it("a requirement code and a task id are found", () => {
    expect(matchesSearch(task("x", "t9", ["R04-05"]), "r04")).toBe(true);
    expect(matchesSearch(task("x", "TASK-77"), "task-77")).toBe(true);
    expect(matchesSearch(task("x", "t9", ["R04-05"]), "r05-0")).toBe(false);
  });
  it("a blank string restricts nothing", () => {
    expect(matchesSearch(PLATFORM, "")).toBe(true);
    expect(matchesSearch(PLATFORM, "   ")).toBe(true);
  });
  it("one string never matches across two fields", () => {
    expect(matchesSearch(task("бета", "альфа"), "альфабета")).toBe(false);
  });
});
