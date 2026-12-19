import { describe, expect, it } from "vitest";
import { plural } from "./plural.ts";

const TASK = ["задача", "задачи", "задач"] as const;

describe("plural (ru)", () => {
  const cases: Array<[number, string]> = [
    [0, "задач"], [1, "задача"], [2, "задачи"], [4, "задачи"], [5, "задач"],
    [11, "задач"], [12, "задач"], [21, "задача"], [22, "задачи"], [25, "задач"],
    [101, "задача"], [111, "задач"], [112, "задач"],
  ];
  it.each(cases)("%i → %s", (n, form) => {
    expect(plural(n, TASK)).toBe(form);
  });
  it("uses the genitive singular for fractions and the absolute value for negatives", () => {
    expect(plural(1.5, TASK)).toBe("задачи");
    expect(plural(-1, TASK)).toBe("задача");
    expect(plural(-5, TASK)).toBe("задач");
  });
  it("rejects non-finite numbers", () => {
    expect(() => plural(Number.NaN, TASK)).toThrow(/NaN/);
  });
});
