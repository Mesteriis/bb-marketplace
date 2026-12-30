// hot1 (T1575): отказ тестировщику называет лишнее и команды, после которых вердикт примут.
import { describe, expect, it } from "vitest";
import { testerScope } from "./tester-scope.ts";

const HEAD = "a".repeat(40);

describe("отказ tester_scope", () => {
  it("восстановление — от вершины карточки с настоящим sha; новое убирается, прежнее возвращается", () => {
    const refusal = testerScope(HEAD, [{ path: "main.go", kind: "extended" }, { path: "old_test.go", kind: "deleted" }, { path: "it's new.go", kind: "new" }]);
    expect(refusal.params).toEqual({
      files: "main.go, old_test.go, it's new.go",
      restore: [
        `git --literal-pathspecs restore --source=${HEAD} --staged --worktree -- 'main.go' 'old_test.go'`,
        "git --literal-pathspecs rm -r -q -f --cached --ignore-unmatch -- 'it'\\''s new.go'",
        "rm -rf -- 'it'\\''s new.go'",
      ].join("\n"),
    });
  });

  it("лишнего много — показ обрезан, а команды берут перечень из git, не сметая каталог со своими тестами", () => {
    const refusal = testerScope(HEAD, Array.from({ length: 51 }, (_, i) => ({ path: `src/f${i}.go`, kind: "new" as const })));
    expect(String(refusal.params["files"])).toContain("и ещё 31");
    const restore = String(refusal.params["restore"]);
    expect(restore).toContain("--pathspec-from-file=- --pathspec-file-nul");
    expect(restore).toContain("':(exclude,glob)**/tests/**'");
    expect(restore).not.toContain(" -- .\n");
    expect(restore).not.toContain("git clean");
  });
});
