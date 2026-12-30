import { describe, expect, it } from "vitest";
import { isTestFile, outsideTests, specialistScope, type CopyChange } from "./test-files.ts";

describe("что считается тестами (hot1)", () => {
  it.each([
    "store_test.go", "api.test.ts", "web/app.spec.js", "test_store.py", "test/helpers.sh", "tests/a.txt", "src/__tests__/x.tsx",
    "pkg/testdata/a.json", "package-lock.json", "go.sum", "Cargo.lock", "web/yarn.lock",
    // Перечень ревью.
    "conftest.py", "app/conftest.py", "web/list.cy.tsx", "web/foo-test.js", "spec/list_spec.rb", "src/__mocks__/api.ts", "src/__fixtures__/a.json",
    "src/UserTest.java", "src/UserTests.kt", "App/UserTests.cs", "UserTest.php", "UserTests.swift",
    // `fixtures` — только внутри каталога тестов; `e2e` — в корне проекта или пакета.
    "tests/fixtures/todo.json", "test/fixtures/a.yml", "e2e/fixtures/x.json", "e2e/flow.ts", "web/e2e/flow.ts", "packages/a/e2e/x.ts",
  ])("%s — тест, его данные или замок", (path) => expect(isTestFile(path)).toBe(true));

  it.each([
    "main.go", "web/index.html", "README.md", "review.md", "contest.js", "latest.txt", "testing.go", "src/test.go", "package.json", "lock.ts",
    "src/SpeedTest.tsx", "src/LoadTests.ts", "fixtures/todo.json", "src/fixtures/index.ts", "cmd/e2e/main.go", "src/e2e/client.ts", "web/src/e2e/x.ts",
  ])("%s — не тест", (path) => expect(isTestFile(path)).toBe(false));

  it("тестировщик только добавляет: новый тест и новые строки в нём — можно; убрать, переписать, удалить — нет", () => {
    const changes: CopyChange[] = [
      { path: "a_test.go", kind: "new" }, { path: "b_test.go", kind: "extended" }, { path: "c_test.go", kind: "reduced" }, { path: "d_test.go", kind: "deleted" },
      { path: "main.go", kind: "extended" }, { path: "new.go", kind: "new" },
      // Замок переписывает установка: строки в нём уходят сами; удалить его нельзя.
      { path: "package-lock.json", kind: "reduced" }, { path: "go.sum", kind: "deleted" },
    ];
    expect(outsideTests(changes).map((change) => change.path)).toEqual(["c_test.go", "d_test.go", "main.go", "new.go", "go.sum"]);
  });
});


describe("файлы, которые запускают команды карточки", () => {
  it.each([
    ["sh scripts/check.sh", "scripts/check.sh", "extended"],
    ["bash -eu ./scripts/check.sh", "scripts/check.sh", "extended"],
    ["node test.js", "test.js", "reduced"],
    ["python tools/check.py", "tools/check.py", "deleted"],
    ["CI=1 python3 -u tools/check.py", "tools/check.py", "deleted"],
    ['node --test "./check folder/run.js" && ./tools/probe', "check folder/run.js", "extended"],
    ['node --test "./check folder/run.js" && ./tools/probe', "tools/probe", "deleted"],
  ] as const)("команда %s защищает %s", (command, path, kind) => {
    expect(specialistScope([{ path, kind, line: 7 }, { path: "src/app.ts", kind: "reduced" }], [command]))
      .toEqual([{ path, kind, line: 7 }]);
  });

  it("аргументы, код для -c и команды вне корня не превращаются в пути проверки", () => {
    expect(specialistScope([{ path: "main.py", kind: "reduced" }, { path: "test.js", kind: "extended" }], [
      "pytest --rootdir main.py", 'python -c "import main.py"', 'echo "node test.js"', "node ../test.js",
      "echo done # && node test.js",
    ])).toEqual([]);
  });
});
