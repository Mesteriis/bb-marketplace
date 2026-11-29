import { expect, it } from "vitest";
import { conflictText } from "./strings.ts";

it("a conflict whose version could not be confirmed says so; any other conflict keeps the text of its reason", () => {
  expect(conflictText({ reason: "target_changed", detail: "version_unproven" })).toBe("Не удалось подтвердить версию назначения");
  expect(conflictText({ reason: "target_changed" })).toBe("Назначение изменилось");
  expect(conflictText({ reason: "exists" })).toBe("Файл уже есть в назначении");
  expect(conflictText({ reason: "source_changed", detail: "unknown" })).toBe("Источник изменился");
});
