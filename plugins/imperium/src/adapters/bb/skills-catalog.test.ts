// P6A-03, D469: каталог на порте. Двойник порта; проверки (5), (6) и пять причин «содержимое недоступно».
import { describe, expect, it } from "vitest";
import { readSkillCatalog, type CatalogPort } from "./skills-catalog.ts";

type Reply = { ok: true; value: unknown } | { ok: false; error: unknown };
const ok = (value: unknown): Reply => ({ ok: true, value });
const refused: Reply = { ok: false, error: { code: "AdapterUnavailable", message: "нет связи" } };

interface Skill {
  readonly id: string;
  readonly name: string;
  readonly files: Record<string, string | Reply>;
  readonly truncated?: boolean;
  readonly list?: Reply;
}

/** Двойник порта: записывает имя каждого обращения, в том числе к несуществующим методам. */
function port(skills: Skill[], calls: string[] = []): CatalogPort {
  const of = (id: string) => skills.find((s) => s.id === id) as Skill;
  const methods: Record<string, (...args: string[]) => Promise<Reply>> = {
    listSkills: async () => ok(skills.map(({ id, name }) => ({ id, name }))),
    listSkillFiles: async (id) => of(id as string).list ?? ok({ files: Object.keys(of(id as string).files), truncated: of(id as string).truncated ?? false }),
    getSkillFileContent: async (id, path) => {
      const file = of(id as string).files[path as string] as string | Reply;
      return typeof file === "string" ? ok({ content: file, truncated: false }) : file;
    },
  };
  return new Proxy(methods, {
    get: (target, name: string) => (name === "then" ? undefined : (...args: string[]) => (calls.push(`${name}:${args.filter((a) => typeof a === "string").join(",")}`), target[name]!(...args))),
  }) as unknown as CatalogPort;
}

const skill = (id: string, files: Skill["files"], over: Partial<Skill> = {}): Skill => ({ id, name: `навык-${id}`, files, ...over });
const read = async (skills: Skill[], calls?: string[]) => {
  const r = await readSkillCatalog(port(skills, calls));
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
};
const unavailable = (reason: string, id = "s1") => ({ unavailable: reason, sources: [{ id, name: `навык-${id}` }] });
const paths = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${String(i).padStart(3, "0")}.md`, "x"]));
/** sha256 «# Отладка\n» под путём SKILL.md, посчитан отдельным SHA-256. */
const DEBUG_TREE = "221450eb624df981791633595da7ff48ef45d519a7d95affb7982ca8a5c6d4ba";

describe("каталог: только чтение", () => {
  it("(5) хэш по всем файлам; вызываются только три чтения, запусков нет", async () => {
    const calls: string[] = [];
    const [entry] = await read([skill("s1", { "SKILL.md": "# Отладка\n" })], calls);
    expect(entry).toEqual({ tree_hash: DEBUG_TREE, sources: [{ id: "s1", name: "навык-s1" }], files: [{ path: "SKILL.md", kind: "reference" }] });
    expect(calls).toEqual(["listSkills:", "listSkillFiles:s1", "getSkillFileContent:s1,SKILL.md"]);
  });

  it("(6) файлы под scripts/ помечены script и только читаются", async () => {
    const calls: string[] = [];
    const [entry] = await read([skill("s1", { "SKILL.md": "a", "scripts/run.sh": "rm -rf /", "tools/Scripts/x.py": "b", "docs/scripts.md": "c", scripts: "d" })], calls);
    expect(entry && "files" in entry && entry.files).toEqual([
      { path: "SKILL.md", kind: "reference" },
      { path: "scripts/run.sh", kind: "script" },
      { path: "tools/Scripts/x.py", kind: "script" },
      { path: "docs/scripts.md", kind: "reference" },
      { path: "scripts", kind: "reference" },
    ]);
    expect(calls.filter((c) => !/^(listSkills|listSkillFiles|getSkillFileContent):/.test(c))).toEqual([]);
  });

  it("одинаковые байты схлопываются в одну запись с обоими источниками; разные — различаются", async () => {
    const entries = await read([skill("s2", { "SKILL.md": "# Отладка\n" }), skill("s1", { "SKILL.md": "# Отладка\n" }), skill("s3", { "SKILL.md": "другое" })]);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ tree_hash: DEBUG_TREE, sources: [{ id: "s1", name: "навык-s1" }, { id: "s2", name: "навык-s2" }], files: [{ path: "SKILL.md", kind: "reference" }] });
    expect(entries[1]?.sources).toEqual([{ id: "s3", name: "навык-s3" }]);
  });

  it("отказ перечня навыков возвращается как есть, каталога нет", async () => {
    const failing = { listSkills: async () => refused } as unknown as CatalogPort;
    expect(await readSkillCatalog(failing)).toEqual(refused);
  });

  it("исключение перечня — AdapterUnavailable без текста хоста", async () => {
    const throwing = { listSkills: async () => { throw new Error("секретный путь"); } } as unknown as CatalogPort;
    const r = await readSkillCatalog(throwing);
    expect(!r.ok && [r.error.code, r.error.message.includes("секретный")]).toEqual(["AdapterUnavailable", false]);
  });
});

describe("каталог: содержимое недоступно — без хэша", () => {
  it("list_truncated: список урезан — файлы не читаются", async () => {
    const calls: string[] = [];
    expect(await read([skill("s1", { "SKILL.md": "a" }, { truncated: true })], calls)).toEqual([unavailable("list_truncated")]);
    expect(calls).toEqual(["listSkills:", "listSkillFiles:s1"]);
  });

  it("too_many_files: ровно 200 путей", async () => {
    expect(await read([skill("s1", paths(200))])).toEqual([unavailable("too_many_files")]);
  });

  it("199 путей — хэш посчитан", async () => {
    const [entry] = await read([skill("s1", paths(199))]);
    expect(entry && "tree_hash" in entry && entry.tree_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(entry && "files" in entry && entry.files).toHaveLength(199);
  });

  it("file_truncated: срез хотя бы одного файла", async () => {
    const files = { "SKILL.md": "a", "big.md": ok({ content: "b", truncated: true }) };
    expect(await read([skill("s1", files)])).toEqual([unavailable("file_truncated")]);
  });

  it("not_text: U+FFFD в содержимом", async () => {
    expect(await read([skill("s1", { "SKILL.md": "A\uFFFD" })])).toEqual([unavailable("not_text")]);
  });

  it("not_text: одинокий суррогат — отпечаток сделал бы разные строки одинаковыми", async () => {
    for (const content of ["x\uD800", "x\uD801", "\uDC00x", "x\uDE42\uD83D"]) {
      expect(await read([skill("s1", { "SKILL.md": content })])).toEqual([unavailable("not_text")]);
    }
  });

  it("парный суррогат — обычный знак, хэш считается", async () => {
    const [entry] = await read([skill("s1", { "SKILL.md": "x🙂" })]);
    expect(entry && "tree_hash" in entry && entry.tree_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("read_failed: отказ чтения второго файла из трёх, третий не читается", async () => {
    const calls: string[] = [];
    expect(await read([skill("s1", { "a.md": "a", "b.md": refused, "c.md": "c" })], calls)).toEqual([unavailable("read_failed")]);
    expect(calls).toEqual(["listSkills:", "listSkillFiles:s1", "getSkillFileContent:s1,a.md", "getSkillFileContent:s1,b.md"]);
  });

  const BROKEN: [string, Skill][] = [
    ["отказ списка файлов", skill("s1", {}, { list: refused })],
    ["пустой список файлов", skill("s1", {})],
    ["путь вне дерева", skill("s1", { "../x": "a" })],
    ["содержимое не строка", skill("s1", { "SKILL.md": ok({ content: 1, truncated: false }) })],
    ["ответ без значения", skill("s1", { "SKILL.md": ok(undefined) })],
    ["ответ списка не по форме", skill("s1", {}, { list: ok({ files: "SKILL.md", truncated: false }) })],
  ];
  it.each(BROKEN)("read_failed: %s", async (_name, broken) => {
    expect(await read([broken])).toEqual([unavailable("read_failed")]);
  });

  it("порт без чтения по пути (до P3C-05d) — read_failed, основной файл вместо дерева не хэшируется", async () => {
    const calls: string[] = [];
    const old = {
      listSkills: async () => ok([{ id: "s1", name: "навык-s1" }]),
      listSkillFiles: async () => ok({ files: ["SKILL.md"], truncated: false }),
      getSkillContent: async () => (calls.push("getSkillContent"), ok("a")),
    } as unknown as CatalogPort;
    const r = await readSkillCatalog(old);
    expect(r).toEqual(ok([unavailable("read_failed")]));
    expect(calls).toEqual([]);
  });

  it("признак усечения не boolean считается усечением", async () => {
    const files = { "SKILL.md": ok({ content: "a" }) };
    expect(await read([skill("s1", files)])).toEqual([unavailable("file_truncated")]);
    expect(await read([skill("s1", {}, { list: ok({ files: ["SKILL.md"] }) })])).toEqual([unavailable("list_truncated")]);
  });

  it("недоступный навык не мешает остальным и не схлопывается с другим недоступным", async () => {
    const entries = await read([skill("s2", { "SKILL.md": "A\uFFFD" }), skill("s1", { "SKILL.md": "A\uFFFD" }), skill("s3", { "SKILL.md": "ok" })]);
    expect(entries.map((e) => [e.sources[0]?.id, "tree_hash" in e])).toEqual([["s1", false], ["s2", false], ["s3", true]]);
  });
});
