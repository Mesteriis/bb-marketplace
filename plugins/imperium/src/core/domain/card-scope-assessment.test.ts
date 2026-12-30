import { describe, expect, it } from "vitest";
import { assessScope, type ScopeFile } from "./card-scope-assessment.ts";

const budgets = { maxFiles: 12, maxLines: 600, protectedPaths: ["Privé/"] };
const src = (path: string, lines = 1): ScopeFile => ({ path, previous: null, lines, kind: "source" });

describe("область правок карточки", () => {
  it("отсутствие paths не даёт замечания о месте, превышение бюджета даёт числа и все файлы", () => {
    const files = [src("src/api.ts", 601), src("src/other.ts")];
    expect(assessScope(files, budgets, undefined, "run-1")).toMatchObject({
      outside: [], protected: [], files: 2, lines: 602, testLines: 0, over: { files: false, lines: true },
    });
  });

  it("строки тестов отдельны, соседний тест, замок и документы заявки не считаются выходом за paths", () => {
    const files = [
      src("src/api.ts", 29),
      { ...src("src/api.test.ts", 850), kind: "test" as const },
      { ...src("pnpm-lock.yaml"), lines: null, kind: "lock" as const },
      { ...src("src/api.gen.ts"), lines: null, kind: "generated" as const },
      { ...src("assets/chart.png"), lines: null, kind: "binary" as const },
      src("docs/imperium/run-1/plan.md", 17),
      { ...src("test/elsewhere.test.ts", 221), kind: "test" as const },
    ];
    expect(assessScope(files, budgets, ["src/api.ts"], "run-1")).toMatchObject({
      outside: ["assets/chart.png", "src/api.gen.ts", "test/elsewhere.test.ts"],
      protected: [], files: 7, lines: 46, testLines: 1071, over: { files: false, lines: false },
    });
  });

  it("проверяет обе стороны переименования и новый файл в защищённом каталоге с Unicode и другим регистром", () => {
    const files = [
      { ...src("release/link"), previous: "PRIVE\u0301/старый", kind: "link" as const },
      src("prive\u0301/новый"),
      src("privé-other/файл"),
    ];
    expect(assessScope(files, budgets, undefined, "run-1").protected).toEqual(["PRIVE\u0301/старый", "prive\u0301/новый"]);
  });
});
