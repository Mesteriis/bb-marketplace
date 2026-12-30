import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// C-PORTS-1 1.3 (P3C-05): члены четырёх портов закреплены литералом; проверка по синтаксическому дереву, не по тексту.
const dir = dirname(fileURLToPath(import.meta.url));

function members(file: string): Record<string, string[]> {
  const source = ts.createSourceFile(file, readFileSync(resolve(dir, "../../src/core/ports", file), "utf8"), ts.ScriptTarget.ES2022, true);
  const out: Record<string, string[]> = {};
  source.forEachChild((node) => {
    if (!ts.isInterfaceDeclaration(node)) return;
    out[node.name.text] = node.members.map((m) => (m.name && ts.isIdentifier(m.name) ? m.name.text : ""));
  });
  return out;
}

describe("C-PORTS-1 1.3", () => {
  it("ProvidersPort: список, модели и проверка исполняемого файла", () => {
    expect(members("providers.ts")["ProvidersPort"]).toEqual(["listProviders", "listModels", "checkExecutablePresent"]);
  });
  it("HostsPort остаётся одним чтением; HostSummary получает ОС и связь", () => {
    expect(members("hosts.ts")["HostsPort"]).toEqual(["listHosts"]);
    expect(members("hosts.ts")["HostSummary"]).toEqual(["id", "name", "osFamily", "connected"]);
  });
  it("ProjectsPort: список и чтение проекта", () => {
    expect(members("projects.ts")["ProjectsPort"]).toEqual(["listProjects", "getProject"]);
  });
  it("SkillsPort: список, файлы и содержимое; SkillFiles — files и truncated", () => {
    expect(members("skills.ts")["SkillsPort"]).toEqual(["listSkills", "listSkillFiles", "getSkillContent", "getSkillFileContent"]);
    expect(members("skills.ts")["SkillFiles"]).toEqual(["files", "truncated"]);
    expect(members("skills.ts")["SkillFileContent"]).toEqual(["content", "truncated"]);
  });
});
