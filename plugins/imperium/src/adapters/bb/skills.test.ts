import { describe, expect, it } from "vitest";
import { createSkillsAdapter, SKILL_MAIN_FILE, type SkillsSdk } from "./skills.ts";

class Http extends Error {
  constructor(readonly status: number, readonly code: string) { super(`${status} ${code}`); }
}

function fakeSdk(opts: { list?: () => unknown; listFiles?: () => unknown; getContent?: () => unknown } = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const touched: string[] = [];
  const target = {
    list: async (args: Record<string, unknown>) => {
      calls.push({ name: "list", args });
      return opts.list ? opts.list() : { skills: [{ id: "s1", name: "Навык 1", description: null, filePath: "/x/SKILL.md", scope: "plugin" }] };
    },
    listFiles: async (args: Record<string, unknown>) => {
      calls.push({ name: "listFiles", args });
      return opts.listFiles ? opts.listFiles() : { files: ["SKILL.md", "ref/a.md"], truncated: false };
    },
    getContent: async (args: Record<string, unknown>) => {
      calls.push({ name: "getContent", args });
      return opts.getContent ? opts.getContent() : { content: "# Навык", revision: "r1" };
    },
    update: async () => { throw new Error("запись недопустима"); },
    remove: async () => { throw new Error("запись недопустима"); },
    registry: {},
  };
  const skills = new Proxy(target, { get: (t, k, r) => { touched.push(String(k)); return Reflect.get(t, k, r); } }) as unknown as SkillsSdk["skills"];
  return { skills, calls, touched };
}

const WORKSPACE = { projectId: "p1", environmentId: "env_1" };
const make = (f: ReturnType<typeof fakeSdk>, workspace: () => unknown = () => WORKSPACE) =>
  createSkillsAdapter({ skills: f.skills, workspace: workspace as never });

describe("SkillsPort (P3C-05b)", () => {
  it("listSkills: id и name; рабочая область (projectId, environmentId) уходит в хост", async () => {
    const f = fakeSdk();
    expect(await make(f).listSkills()).toEqual({ ok: true, value: [{ id: "s1", name: "Навык 1" }] });
    expect(f.calls[0]?.args["projectId"]).toBe("p1");
    expect(f.calls[0]?.args["environmentId"]).toBe("env_1");
  });
  it("environmentId: null допустим (область проекта)", async () => {
    const f = fakeSdk();
    await make(f, () => ({ projectId: "p1", environmentId: null })).listSkills();
    expect(f.calls[0]?.args["environmentId"]).toBeNull();
  });
  it("рабочая область не определена (null, пустой projectId, исключение) → AdapterUnavailable, хост не вызван", async () => {
    for (const ws of [() => null, () => ({ projectId: "", environmentId: null }), () => { throw new Error("S3CR3T"); }, async () => null]) {
      const f = fakeSdk();
      const result = await make(f, ws).listSkills();
      expect(result).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", message: "skills workspace is unknown" } });
      expect(JSON.stringify(result)).not.toContain("S3CR3T");
      expect(f.calls).toEqual([]);
    }
  });
  it("listSkills: ответ не по SDK → AdapterUnavailable; пустой список — успех", async () => {
    expect(await make(fakeSdk({ list: () => ({ skills: [] }) })).listSkills()).toEqual({ ok: true, value: [] });
    for (const bad of [{ skills: [{ name: "x" }] }, { skills: [{ id: "", name: "x" }] }, { skills: {} }, [], null]) {
      expect(await make(fakeSdk({ list: () => bad })).listSkills(), JSON.stringify(bad)).toMatchObject({
        ok: false, error: { code: "AdapterUnavailable", message: "host response does not match the skills list" },
      });
    }
  });
  it("listSkillFiles: файлы и признак truncated; skillId уходит в хост", async () => {
    const f = fakeSdk({ listFiles: () => ({ files: ["SKILL.md"], truncated: true }) });
    expect(await make(f).listSkillFiles("s1")).toEqual({ ok: true, value: { files: ["SKILL.md"], truncated: true } });
    expect(f.calls[0]?.args["skillId"]).toBe("s1");
  });
  it("listSkillFiles: файлы не строки или truncated не логический → отказ", async () => {
    for (const bad of [{ files: [1], truncated: false }, { files: ["a"], truncated: "no" }, { files: "a", truncated: false }]) {
      expect(await make(fakeSdk({ listFiles: () => bad })).listSkillFiles("s1")).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    }
  });
  it("getSkillContent: читает основной файл SKILL.md и возвращает только текст (ревизия наружу не идёт)", async () => {
    const f = fakeSdk();
    expect(SKILL_MAIN_FILE).toBe("SKILL.md");
    expect(await make(f).getSkillContent("s1")).toEqual({ ok: true, value: "# Навык" });
    expect(f.calls[0]?.args["path"]).toBe("SKILL.md");
    expect(f.calls[0]?.args["skillId"]).toBe("s1");
  });
  it("getSkillContent: пустой текст допустим; не строка → отказ; 404 → AdapterRejected (навыка нет)", async () => {
    expect(await make(fakeSdk({ getContent: () => ({ content: "", revision: "r" }) })).getSkillContent("s1")).toEqual({ ok: true, value: "" });
    expect(await make(fakeSdk({ getContent: () => ({ content: 5, revision: "r" }) })).getSkillContent("s1")).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    expect(await make(fakeSdk({ getContent: () => { throw new Http(404, "not_found"); } })).getSkillContent("gone")).toMatchObject({
      ok: false, error: { code: "AdapterRejected", originalDetail: "404 not_found" },
    });
  });
  it("пустой skillId отвергается до хоста (listSkillFiles и getSkillContent)", async () => {
    const f = fakeSdk();
    const port = make(f);
    expect(await port.listSkillFiles("")).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request", beforeCreation: true } });
    expect(await port.getSkillContent("")).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request", beforeCreation: true } });
    expect(f.calls).toEqual([]);
  });
  it("сбой хоста → AdapterUnavailable, таймаут → AdapterTimeout", async () => {
    expect(await make(fakeSdk({ list: () => { throw new Error("reset"); } })).listSkills()).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    expect(await make(fakeSdk({ list: () => new Promise(() => undefined) })).listSkills({ timeoutMs: 20 })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
  });
  it("только list, listFiles и getContent: update, remove и registry не тронуты", async () => {
    const f = fakeSdk();
    const port = make(f);
    await port.listSkills();
    await port.listSkillFiles("s1");
    await port.getSkillContent("s1");
    expect([...new Set(f.touched)].sort()).toEqual(["getContent", "list", "listFiles"]);
  });
});

// P3C-05d: чтение файла навыка по пути (SkillsPort.getSkillFileContent). Двойник SDK: файлы и содержимое по путям.
function fileSdk(files: string[], content: (path: string) => unknown, truncated = false, listOverride?: () => unknown) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const touched: string[] = [];
  const target = {
    list: async () => ({ skills: [] }),
    listFiles: async (args: Record<string, unknown>) => {
      calls.push({ name: "listFiles", args });
      if (listOverride) return listOverride();
      return { files, truncated };
    },
    getContent: async (args: Record<string, unknown>) => {
      calls.push({ name: "getContent", args });
      return content(String(args["path"]));
    },
    update: async () => { throw new Error("запись недопустима"); },
    remove: async () => { throw new Error("запись недопустима"); },
    registry: {},
  };
  const skills = new Proxy(target, { get: (t, k, r) => { touched.push(String(k)); return Reflect.get(t, k, r); } }) as unknown as SkillsSdk["skills"];
  return { skills, calls, touched };
}
const callsNamed = (f: ReturnType<typeof fileSdk>, name: string) => f.calls.filter((c) => c.name === name).length;

describe("SkillsPort.getSkillFileContent (P3C-05d)", () => {
  it("файл из списка навыка: содержимое равно литералу двойника, признак усечения снят", async () => {
    const f = fileSdk(["SKILL.md", "scripts/a.sh"], () => ({ content: "#!/bin/sh\necho 1\n", revision: "r1" }));
    expect(await make(f).getSkillFileContent("s1", "scripts/a.sh")).toEqual({ ok: true, value: { content: "#!/bin/sh\necho 1\n", truncated: false } });
    expect(f.calls.find((c) => c.name === "getContent")?.args["path"]).toBe("scripts/a.sh");
    expect(f.calls.find((c) => c.name === "getContent")?.args["skillId"]).toBe("s1");
  });

  it("обходы и неканонические пути отвергаются до любого вызова SDK (listFiles и getContent — 0)", async () => {
    const probes = ["../x", "/etc/x", "scripts/../SKILL.md", "a/../../b", "scripts\\a.sh", "scripts/a.sh\u0000", "", "C:/x", "./SKILL.md", "scripts//a.sh", "scripts/"];
    for (const path of probes) {
      const f = fileSdk(["SKILL.md", "scripts/a.sh"], () => ({ content: "x", revision: "r" }));
      expect(await make(f).getSkillFileContent("s1", path), JSON.stringify(path)).toMatchObject({
        ok: false, error: { code: "AdapterRejected", reason: "invalid_request", beforeCreation: true },
      });
      expect(f.calls, JSON.stringify(path)).toEqual([]);
    }
  });

  it("путь не точно равен элементу списка (нет в списке, префикс каталога) — отказ, getContent не вызван; listFiles — один", async () => {
    for (const path of ["missing.md", "scripts", "scripts/a"]) {
      const f = fileSdk(["SKILL.md", "scripts/a.sh"], () => ({ content: "x", revision: "r" }));
      expect(await make(f).getSkillFileContent("s1", path), path).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request" } });
      expect(callsNamed(f, "getContent"), path).toBe(0);
      expect(callsNamed(f, "listFiles"), path).toBe(1);
    }
  });

  it("список урезан хостом и путь в нём не виден — отказ, getContent не вызван", async () => {
    const f = fileSdk(["SKILL.md"], () => ({ content: "x", revision: "r" }), true);
    expect(await make(f).getSkillFileContent("s1", "scripts/a.sh")).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
    expect(callsNamed(f, "getContent")).toBe(0);
  });

  it("список урезан хостом, путь в нём виден — всё равно отказ (неполный список не доказывает принадлежность), getContent 0", async () => {
    const f = fileSdk(["SKILL.md", "scripts/a.sh"], () => ({ content: "x", revision: "r" }), true);
    expect(await make(f).getSkillFileContent("s1", "scripts/a.sh")).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request" } });
    expect(callsNamed(f, "getContent")).toBe(0);
  });

  it("пустой skillId отвергается до любого вызова SDK (новый метод)", async () => {
    const f = fileSdk(["SKILL.md"], () => ({ content: "x", revision: "r" }));
    expect(await make(f).getSkillFileContent("", "SKILL.md")).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request", beforeCreation: true } });
    expect(f.calls).toEqual([]);
  });

  it("сбой хоста на чтении содержимого → AdapterUnavailable без текста хоста; 404 → AdapterRejected с оригиналом", async () => {
    const down = fileSdk(["SKILL.md"], () => { throw new Error("S3CR3T-содержимое"); });
    const r = await make(down).getSkillFileContent("s1", "SKILL.md");
    expect(r).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    const gone = fileSdk(["SKILL.md"], () => { throw new Http(404, "not_found"); });
    expect(await make(gone).getSkillFileContent("s1", "SKILL.md")).toMatchObject({ ok: false, error: { code: "AdapterRejected", originalDetail: "404 not_found" } });
  });

  it("ответ без строкового содержимого → AdapterUnavailable", async () => {
    const f = fileSdk(["SKILL.md"], () => ({ content: 5, revision: "r" }));
    expect(await make(f).getSkillFileContent("s1", "SKILL.md")).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
  });

  it("лимит 1048576 байт: содержимое ровно на границе не режется; на один байт больше — срез с truncated=true", async () => {
    const exact = fileSdk(["big.txt"], () => ({ content: "a".repeat(1048576), revision: "r" }));
    const at = await make(exact).getSkillFileContent("s1", "big.txt");
    expect(at).toEqual({ ok: true, value: { content: "a".repeat(1048576), truncated: false } });
    const over = fileSdk(["big.txt"], () => ({ content: "a".repeat(1048577), revision: "r" }));
    const cut = await make(over).getSkillFileContent("s1", "big.txt");
    expect(cut).toEqual({ ok: true, value: { content: "a".repeat(1048576), truncated: true } });
  });

  it("срез на границе многобайтного символа: «я» (2 байта) ровно укладывается; «€» (3 байта) режется до 349525 знаков", async () => {
    const fits = fileSdk(["ru.md"], () => ({ content: "я".repeat(524288), revision: "r" }));
    expect(await make(fits).getSkillFileContent("s1", "ru.md")).toEqual({ ok: true, value: { content: "я".repeat(524288), truncated: false } });
    const twoByteOver = fileSdk(["ru.md"], () => ({ content: "я".repeat(524289), revision: "r" }));
    expect(await make(twoByteOver).getSkillFileContent("s1", "ru.md")).toEqual({ ok: true, value: { content: "я".repeat(524288), truncated: true } });
    // 1048576 = 3 × 349525 + 1: байт 1048576 — продолжение знака, срез откатывается до границы знака 349525.
    const euro = fileSdk(["eur.md"], () => ({ content: "€".repeat(400000), revision: "r" }));
    const result = await make(euro).getSkillFileContent("s1", "eur.md");
    expect(result).toEqual({ ok: true, value: { content: "€".repeat(349525), truncated: true } });
    expect(Buffer.byteLength((result as { value: { content: string } }).value.content, "utf8")).toBe(1048575);
    expect((result as { value: { content: string } }).value.content).not.toContain("�");
  });

  it("только чтение: update, remove и registry не тронуты; события и записи не возникают", async () => {
    const f = fileSdk(["SKILL.md"], () => ({ content: "x", revision: "r" }));
    await make(f).getSkillFileContent("s1", "SKILL.md");
    expect([...new Set(f.touched)].sort()).toEqual(["getContent", "listFiles"]);
  });
});

// T1314: удержание поведения, которое не держали прежние тесты (отказ списка, тайм-ауты, рабочая область и сигнал,
// точное равенство пути без регистра и без Unicode-нормализации, срез двухбайтового знака на границе).
describe("SkillsPort.getSkillFileContent: удержание поведения (T1314)", () => {
  const NEVER = (): Promise<unknown> => new Promise(() => undefined);
  const LIST = ["SKILL.md", "scripts/a.sh"];

  it("отказ listFiles → AdapterUnavailable: не пустой успех и не AdapterRejected; getContent 0 вызовов", async () => {
    const f = fileSdk(LIST, () => ({ content: "x", revision: "r" }), false, () => { throw new Error("S3CR3T-список"); });
    const r = await make(f).getSkillFileContent("s1", "scripts/a.sh");
    // Текст сбоя списка не обязан быть скрыт (требование касается содержимого файла); проверяется класс отказа.
    expect(r).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    expect(callsNamed(f, "getContent")).toBe(0);
  });

  it("тайм-аут списка и тайм-аут содержимого → AdapterTimeout", async () => {
    const slowList = fileSdk(LIST, () => ({ content: "x", revision: "r" }), false, NEVER);
    expect(await make(slowList).getSkillFileContent("s1", "SKILL.md", { timeoutMs: 20 })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
    const slowContent = fileSdk(LIST, () => NEVER());
    expect(await make(slowContent).getSkillFileContent("s1", "SKILL.md", { timeoutMs: 20 })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
  });

  it("рабочая область и сигнал отмены уходят в оба вызова SDK; путь и skillId — в getContent", async () => {
    const f = fileSdk(LIST, () => ({ content: "x", revision: "r" }));
    await make(f).getSkillFileContent("s1", "scripts/a.sh");
    const listed = f.calls.find((c) => c.name === "listFiles")?.args ?? {};
    const read = f.calls.find((c) => c.name === "getContent")?.args ?? {};
    expect(listed).toMatchObject({ projectId: "p1", environmentId: "env_1", skillId: "s1" });
    expect(read).toMatchObject({ projectId: "p1", environmentId: "env_1", skillId: "s1", path: "scripts/a.sh" });
    expect(listed["signal"]).toBeInstanceOf(AbortSignal);
    expect(read["signal"]).toBeInstanceOf(AbortSignal);
  });

  it("точное равенство пути: регистр и Unicode-нормализация не сближают путь со списком; точное совпадение — успех", async () => {
    const listed = ["SKILL.md", "Scripts/A.sh", "scripts/caf\u00e9.sh"];
    for (const path of ["scripts/a.sh", "SCRIPTS/A.SH", "scripts/cafe\u0301.sh"]) {
      const f = fileSdk(listed, () => ({ content: "x", revision: "r" }));
      expect(await make(f).getSkillFileContent("s1", path), path).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
      expect(callsNamed(f, "getContent"), path).toBe(0);
    }
    const exact = fileSdk(listed, () => ({ content: "x", revision: "r" }));
    expect(await make(exact).getSkillFileContent("s1", "scripts/caf\u00e9.sh")).toEqual({ ok: true, value: { content: "x", truncated: false } });
  });

  it("двухбайтовый знак на границе усечения: срез откатывается до начала знака и не разрывает его", async () => {
    // «a» — 1 байт, далее «я» по 2 байта: байт 1048576 — продолжение знака; срез откатывается до 1048575.
    const f = fileSdk(["ru.md"], () => ({ content: "a" + "я".repeat(600000), revision: "r" }));
    const r = await make(f).getSkillFileContent("s1", "ru.md");
    expect(r).toEqual({ ok: true, value: { content: "a" + "я".repeat(524287), truncated: true } });
    const content = (r as { value: { content: string } }).value.content;
    expect(Buffer.byteLength(content, "utf8")).toBe(1048575);
    expect(content).not.toContain("\uFFFD");
  });
});
