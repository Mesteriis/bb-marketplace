// P3B-02: «название роли ничего не даёт» — в исходниках прав нет проверки по названию роли (R20, ADR-0006 §4).
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "core", "application", "permissions");
const sources = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).sort();

describe("исходники прав", () => {
  it("состоят ровно из пяти файлов карточки P3B-02", () => {
    expect(sources).toEqual(["effective.ts", "guard.ts", "separation.ts", "templates.ts", "vocab.ts"]);
  });
  it.each(sources)("%s не содержит названий ролей и чтения полей роли", (f) => {
    expect(readFileSync(join(dir, f), "utf8")).not.toMatch(/Аналитик|[Aa]nalyst|role_?[Nn]ame|\.role\s*===|\.title\s*===|\.name\s*===\s*["']/);
  });
  it.each(sources.filter((f) => f !== "templates.ts"))("%s: нет сравнения идентичности субъекта со строкой и названий ведомств вне шаблонов (M70)", (f) => {
    const text = readFileSync(join(dir, f), "utf8");
    expect(text).not.toMatch(/\b(?:id|profileId|attemptId|actor_id|profile_id|attempt_id|department|kind)\s*[!=]==?\s*["'][a-z_]+["']\s*[^&|?]*\b(?:mechanicus|hq|administratum|free_traders|inquisition|commissariat|munitorum)\b/);
    expect(text).not.toMatch(/["'](?:hq|administratum|free_traders|mechanicus|inquisition|commissariat|munitorum)["']/);
    expect(text).not.toMatch(/\.(?:id|profileId|attemptId|actor_id|profile_id|attempt_id|department)\s*[!=]==?\s*["']/);
  });
});
