// P6A-04, проверки (2), (8), (9): чтения хоста через порты. Только чтение; сбой порта — «ответа нет», а не пустой список.
import { describe, expect, it } from "vitest";
import { readHostSources, readThreadFacts } from "./effective-config.ts";
import { DEBUG_TREE, hostPorts } from "../../core/capabilities/effective/fixtures.ts";

const TARGET = { providerId: "anthropic", hostId: "h1" };
const refused = () => Promise.resolve({ ok: false, error: { code: "AdapterUnavailable", message: "нет связи" } });
const thrown = () => Promise.reject(new Error("путь /secret"));
const READS = ["checkExecutablePresent", "getSkillFileContent", "getThread", "listModels", "listSkillFiles", "listSkills"];

describe("чтение источников preflight", () => {
  it("модели, исполняемый файл и каталог — ответами портов; аргументы переданы", async () => {
    const seen: unknown[] = [];
    const ports = hostPorts(["a"], {
      listModels: (p: unknown) => (seen.push(p), Promise.resolve({ ok: true, value: [] })),
      checkExecutablePresent: (p: unknown, h: unknown) => (seen.push(p, h), Promise.resolve({ ok: true, value: false })),
    });
    expect(await readHostSources(ports, TARGET)).toEqual({
      models: { ok: true, value: [] },
      executablePresent: { ok: true, value: false },
      catalog: { ok: true, value: [{ tree_hash: DEBUG_TREE, sources: [{ id: "reg-a", name: "навык-a" }], files: [{ path: "SKILL.md", kind: "reference" }] }] },
    });
    expect(seen).toEqual(["anthropic", "anthropic", "h1"]);
  });

  it.each([["отказ", refused], ["исключение", thrown]])("%s порта — ответа нет", async (_name, broken) => {
    const ports = hostPorts(["a"], { listModels: broken, checkExecutablePresent: broken, listSkills: broken });
    expect(await readHostSources(ports, TARGET)).toEqual({ models: { ok: false }, executablePresent: { ok: false }, catalog: { ok: false } });
  });
});

describe("чтение фактов треда", () => {
  it("(2) модель и провайдер из getThread, видимые навыки из listSkills с хэшем полного дерева", async () => {
    expect(await readThreadFacts(hostPorts(["b", "a"]), "th-1")).toEqual({
      thread: { ok: true, value: { model: "claude-sonnet-5-5", providerId: "anthropic" } },
      visible_skills: { ok: true, value: [{ id: "reg-a", name: "навык-a", tree_hash: DEBUG_TREE }, { id: "reg-b", name: "навык-b", tree_hash: DEBUG_TREE }] },
    });
  });

  it("дерево не прочитано — навык виден без хэша", async () => {
    const facts = await readThreadFacts(hostPorts(["a"], { listSkillFiles: refused }), "th-1");
    expect(facts.visible_skills).toEqual({ ok: true, value: [{ id: "reg-a", name: "навык-a" }] });
  });

  it.each([["отказ", refused], ["исключение", thrown]])("%s порта — ответа нет", async (_name, broken) => {
    expect(await readThreadFacts(hostPorts(["a"], { getThread: broken, listSkills: broken }), "th-1")).toEqual({ thread: { ok: false }, visible_skills: { ok: false } });
  });
});

describe("(8) только чтение", () => {
  it("ни одного вызова вне перечня чтений", async () => {
    const calls: string[] = [];
    const ports = hostPorts(["a", "b"], {}, calls);
    await readHostSources(ports, TARGET);
    await readThreadFacts(ports, "th-1");
    expect([...new Set(calls)].sort()).toEqual(READS);
  });
});
