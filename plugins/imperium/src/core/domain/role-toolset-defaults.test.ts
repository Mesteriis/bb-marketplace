import { expect, it } from "vitest";
import { defaultRoleToolset, projectLanguageSkill } from "./role-toolset-defaults.ts";
import { roleToolsetOf, type RoleVersion } from "./role-versions.ts";

it.each([
  [["cmd/main.go", "go.mod", "vendor/ignored.py"], "go"],
  [["src/ui/App.tsx", "src/api.mts", "Cargo.toml", "src/main.rs"], "typescript"],
  [["src/main.go", "src/api.py", "src/pyproject.toml", "node_modules/ignored.ts"], "python"],
  [["cli/Cargo.toml", "cli/src/lib.rs", "cli/target/generated.ts"], "rust"],
  [["README.md", "dist/index.ts", ".venv/site-packages/tool.py"], undefined],
] as const)("выбирает язык проекта по файлам %j", (paths, expected) => {
  expect(projectLanguageSkill(paths)).toBe(expected);
});

it("подставляет язык только для закреплённого исходного набора разработчика", () => {
  const role: RoleVersion = {
    roleId: "imperium-developer", name: "Разработчик", department: "mechanicus", permissions: [], version: 2,
    duties: "", instructions: "", hash: "test", strict: true, builtins: ["Read"], toolsetOrigin: "default",
    bridge: ["imperium_code_graph"], selected: { skills: ["test-driven-development"], servers: [] },
  };
  expect(roleToolsetOf(role, ["app.go"])).toEqual({
    skills: ["test-driven-development", "go"], servers: [], bridge: ["imperium_code_graph"],
    strict: true, builtins: ["Read"],
  });
  expect(roleToolsetOf({ ...role, toolsetOrigin: "owner" }, ["app.go"]).skills).toEqual(["test-driven-development"]);
  expect(roleToolsetOf({ ...role, roleId: "imperium-reviewer" }, ["app.go"]).skills).toEqual(["test-driven-development"]);
});

it.each(["imperium-analyst", "imperium-architect", "imperium-lead", "imperium-developer", "imperium-tester"])("автор %s может сделать коммит и записать файл", roleId => {
  expect(defaultRoleToolset(roleId)!.builtins).toEqual(expect.arrayContaining(["Bash", "Edit", "Write"]));
});

it("навык тестов назван так, как его знает BB", () => {
  expect(defaultRoleToolset("imperium-developer")!.skills).toEqual(["superpowers:test-driven-development"]);
});
