import { describe, expect, it } from "vitest";
import { namedService, servicePlace } from "./service-paths.ts";

describe("служебное машины и редакторов", () => {
  it.each([
    [".zed/settings.json", ".zed/"], [".serena/memories/a.md", ".serena/"], ["web/.vscode/launch.json", "web/.vscode/"],
    [".claude/settings.local.json", ".claude/"], [".idea/x.xml", ".idea/"], [".DS_Store", ".DS_Store"], ["web/.DS_Store", "web/.DS_Store"],
    [".claude/.idea/a", ".claude/"],
  ])("%s — служебное: %s", (path, place) => expect(servicePlace(path, [])).toBe(place));

  it.each(["main.go", ".github/ci.yml", ".gitignore", "docs/.vscode.md", ".vscode", "CLAUDE.md", ".zedrc"])(
    "%s — обычный путь", (path) => expect(servicePlace(path, [])).toBeNull());

  it("названное в карточке не служебное", () => {
    expect(servicePlace(".vscode/settings.json", [".vscode/settings.json"])).toBeNull();
    expect(servicePlace(".vscode/tasks.json", [".vscode/settings.json"])).toBe(".vscode/");
    expect(servicePlace("web/.vscode/settings.json", [".vscode/settings.json"])).toBe("web/.vscode/");
  });

  it("упоминанием считается полный относительный путь", () => {
    expect(namedService(["Добавь `.vscode/settings.json` и `web/.DS_Store`", null])).toEqual([".vscode/settings.json", "web/.DS_Store"]);
    expect(namedService(["web/.idea/workspace.xml и .claude/agents/reviewer.md", "test -f ./.zed/.rules", "`архив с пробелом/.idea/x.xml`"]))
      .toEqual(["web/.idea/workspace.xml", ".claude/agents/reviewer.md", ".zed/.rules", "архив с пробелом/.idea/x.xml"]);
    expect(namedService(["Настройки («архив с пробелом/.idea/a#b.json»)."])).toEqual(["архив с пробелом/.idea/a#b.json"]);
    expect(namedService(["Настрой web/.vscode/a#b.json."])).toEqual(["web/.vscode/a#b.json"]);
    expect(namedService(["Файл `web/.vscode/a`.json"])).not.toContain("web/.vscode/a");
  });

  it.each([
    "не коммить .serena", "не коммить `.serena/`", "Не трогай .serena/.", "не добавляй .serena/*", "файл a.claude/x и каталог .idea-old/y",
    "Обнови CLAUDE.md", "https://example.invalid/.idea/workspace.xml", "/tmp/.idea/workspace.xml", "`../.idea/x.xml`",
  ])("«%s» — папка не названа своим файлом и не остаётся", (text) => expect(namedService([text])).toEqual([]));
});
