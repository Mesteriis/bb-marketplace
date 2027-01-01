import { expect, it } from "vitest";
import { evidenceLevel, liveRow } from "./live.ts";

it("уровень доказательства и строка отчёта следуют закреплённому формату", () => {
  expect(evidenceLevel.options).toEqual(["тест", "связка", "запуск", "окно"]);
  expect(liveRow.parse({ id: "R2", state: "unchecked", reason: "Нет браузера" }))
    .toEqual({ id: "R2", state: "unchecked", reason: "Нет браузера" });
  expect(liveRow.safeParse({ id: "R0", state: "pass" }).success).toBe(false);
  expect(liveRow.safeParse({ id: "R1", state: "prepared" }).success).toBe(false);
  expect(liveRow.safeParse({ id: "R1", state: "pass", png: "байты" }).success).toBe(false);
});
