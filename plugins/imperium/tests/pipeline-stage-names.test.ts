// К1 (T1575): ключи и названия стадий встроенного конвейера живут в его определении.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { newProjectPipeline } from "../src/core/orchestration/pipeline/builtin-new-project.ts";

const root = new URL("../src/", import.meta.url);
const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !/(^|\/)i18n\//.test(file));
const named = (words: readonly string[], definition?: string) => sources.filter((file) => definition === undefined || !file.endsWith(definition)).flatMap((file) => {
  const code = readFileSync(new URL(file, root), "utf8");
  return words.filter((word) => ["\"", "'", "`"].some((quote) => code.includes(`${quote}${word}${quote}`))).map((word) => `${file}: ${word}`);
});

describe("имена стадий", () => {
  it("поиск видит файлы и строки", () => {
    expect(sources.length).toBeGreaterThan(200);
    expect(named(["claude-code"]).length).toBeGreaterThan(0);
  });

  it.each([
    ["builtin-development.ts", developmentPipeline],
    ["builtin-new-project.ts", newProjectPipeline],
  ] as const)("ключей и названий стадий вне %s нет", (file, build) => {
    const { stages } = build((family) => ({ provider_id: "p", model_id: family })).definition;
    expect(named(stages.flatMap((stage) => [stage.key, stage.title]), file)).toEqual([]);
  });
});
