import { expect, it } from "vitest";
import { reviewReferenceFiles } from "./review-reference.ts";

it("длинная справка сохраняется файлами целиком и без разрыва символа", () => {
  const advice = "А".repeat(249_999) + "🔎" + "Б".repeat(4);
  const files = reviewReferenceFiles("r1", advice);
  expect(files.map(({ path }) => path)).toEqual([
    "docs/imperium/r1/review-reference-1.txt", "docs/imperium/r1/review-reference-2.txt",
  ]);
  expect(files[0]!.text.length).toBe(249_999);
  expect(files[1]!.text).toBe("🔎ББББ");
});
