// P8-07: русские руководства. Здесь проверяется форма (разделы, язык, запретные имена, примеры вызовов по схемам).
// Смысл текста, полноту по матрице и соответствие коду проверяет вычитка; примеры по схеме — ещё не доступные команды.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CLI_PAYLOADS } from "../../src/core/application/transports/cli-schemas.ts";
import { RPC_PAYLOADS } from "../../src/core/application/transports/rpc-schemas.ts";

const GUIDES = fileURLToPath(new URL("../../docs/guides/", import.meta.url));
const FILES = [
  "admin.md", "user.md", "cluster.md", "builder.md", "mcp.md", "assassinorum.md", "troubleshooting.md", "glossary.md",
];
const REQUIRED = [
  ["user.md", "Режимы автономности"], ["user.md", "Модели"], ["user.md", "Лимиты"], ["user.md", "Пауза и отзыв"],
  ["admin.md", "Резервные копии"], ["admin.md", "Восстановление"], ["admin.md", "Обновления"], ["admin.md", "Сторонние компоненты"],
  ["cluster.md", "Регистрация, вывод и отзыв узлов"], ["cluster.md", "Перенос управляющего узла"],
  ["builder.md", "Конструктор агентов и навыки"],
  ["mcp.md", "Подключения MCP по stdio и HTTP"], ["mcp.md", "Профили безопасности"],
  ["assassinorum.md", "Официо Ассасинорум"],
  ["troubleshooting.md", "Ошибки и частичные отказы"], ["troubleshooting.md", "Известные ограничения"],
] as const;
const INSTALL_SECTION = "Что не обеспечивает установка клиента";
const ENTITIES = [
  "Самостоятельный BB-сервер", "Подключённый execution host", "Клиент", "Внешняя удалённая машина/MCP endpoint",
];

const read = (file: string): string => (existsSync(GUIDES + file) ? readFileSync(GUIDES + file, "utf8") : "");

const FENCE = /^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm;

/** Непустые строки раздела с заголовком `title` уровня `level`, до следующего заголовка того же или старшего уровня. */
function section(markdown: string, level: 2 | 3, title: string): string[] {
  const lines = markdown.replace(FENCE, "код").split("\n");
  const start = lines.indexOf(`${"#".repeat(level)} ${title}`);
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => new RegExp(`^#{1,${level}} `).test(line));
  return rest.slice(0, end === -1 ? rest.length : end).filter((line) => line.trim() !== "" && !line.startsWith("#"));
}

/** Проза без блоков и строк кода и без адресов ссылок. */
const prose = (markdown: string): string => markdown
  .replace(FENCE, " ")
  .replace(/`[^`\n]*`/g, " ")
  .replace(/\]\([^)\n]*\)/g, "]")
  .replace(/https?:\/\/\S+/g, " ");

const russian = (markdown: string): boolean => {
  const letters = prose(markdown).match(/\p{L}/gu) ?? [];
  const cyrillic = letters.filter((letter) => /\p{Script=Cyrillic}/u.test(letter));
  return letters.length > 0 && cyrillic.length / letters.length > 0.6;
};

const forbidden = (markdown: string): boolean => /guild|гильди/iu.test(markdown);

/** Почему блок `json` не годится примером вызова; `undefined` — годится. */
function exampleProblem(source: string): string | undefined {
  let call: unknown;
  try {
    call = JSON.parse(source);
  } catch {
    return "не JSON";
  }
  if (typeof call !== "object" || call === null || Object.keys(call).sort().join() !== "name,payload,transport") {
    return "нужны ровно transport, name, payload";
  }
  const { transport, name, payload } = call as { transport: unknown; name: unknown; payload: unknown };
  const table = transport === "rpc" ? RPC_PAYLOADS : transport === "cli" ? CLI_PAYLOADS : undefined;
  if (table === undefined) return "неизвестный transport";
  if (typeof name !== "string" || !Object.hasOwn(table, name)) return "у транспорта нет схемы этой операции";
  return table[name]!.safeParse(payload).success ? undefined : "тело не проходит схему";
}

const examples = (markdown: string): string[] => [...markdown.matchAll(/^```json[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]!);
const call = (transport: string, name: string, payload: unknown) => JSON.stringify({ transport, name, payload });

describe("руководства: разделы", () => {
  it("обязательных разделов шестнадцать", () => expect(REQUIRED).toHaveLength(16));

  it.each(REQUIRED)("%s: раздел «%s» есть и не пуст", (file, title) => {
    expect(section(read(file), 2, title)).not.toEqual([]);
  });

  it("admin.md: сказано, что установка клиента не даёт круглосуточной работы", () => {
    expect(section(read("admin.md"), 2, INSTALL_SECTION).join(" ")).toMatch(/не даёт круглосуточного выполнения/);
  });

  it.each(ENTITIES)("admin.md: подраздел «%s» есть и не пуст", (title) => {
    expect(section(read("admin.md"), 3, title)).not.toEqual([]);
  });

  it("заголовок внутри блока кода разделом не считается, пустой раздел пуст", () => {
    expect(section("```\n## Модели\nтекст\n```", 2, "Модели")).toEqual([]);
    expect(section("## Модели\n\n## Лимиты\nтекст", 2, "Модели")).toEqual([]);
  });
});

describe("руководства: язык", () => {
  it.each(FILES)("%s: проза русская", (file) => expect(russian(read(file))).toBe(true));

  it.each(FILES)("%s: запретных имён нет", (file) => expect(forbidden(read(file))).toBe(false));

  it("порог: три кириллические буквы из пяти — отказ, четыре из пяти — успех", () => {
    expect(russian("абв de")).toBe(false);
    expect(russian("абвг d")).toBe(true);
  });

  it("код и адреса ссылок в долю не входят", () => {
    expect(russian("абвг d `long_code_name`\n```\nmore latin code\n```\n[д](https://example.invalid/latin/path)")).toBe(true);
  });

  it("запретные имена ловятся в любом регистре", () => {
    expect(forbidden("the GUILD")).toBe(true);
    expect(forbidden("ГИЛЬДИЯ")).toBe(true);
    expect(forbidden("ведомство")).toBe(false);
  });
});

describe("руководства: примеры вызовов", () => {
  it.each(FILES)("%s: каждый блок json проходит схему своего транспорта", (file) => {
    expect(examples(read(file)).map(exampleProblem).filter((problem) => problem !== undefined)).toEqual([]);
  });

  it("хотя бы один пример есть: проверка не пустая", () => {
    expect(FILES.flatMap((file) => examples(read(file))).length).toBeGreaterThan(0);
  });

  it("rpc task.create: непустой заголовок принят, лишнее поле — отказ", () => {
    expect(exampleProblem(call("rpc", "task.create", { title: "Задача" }))).toBeUndefined();
    expect(exampleProblem(call("rpc", "task.create", { title: "Задача", extra: 1 }))).toBe("тело не проходит схему");
    expect(exampleProblem(call("rpc", "task.create", { title: "" }))).toBe("тело не проходит схему");
  });

  it.each([["rpc", "task.pause"], ["cli", "campaign.pause"], ["rpc", "task.resume"]])(
    "%s %s в 06-1 закрыта: примером рабочего вызова не служит", (transport, name) => {
      expect(exampleProblem(call(transport, name, {}))).toBe("у транспорта нет схемы этой операции");
    });

  it("change.create требует непустой текст; чужой транспорт и лишний ключ — отказ", () => {
    expect(exampleProblem(call("rpc", "change.create", { text: "Добавь Android" }))).toBeUndefined();
    expect(exampleProblem(call("rpc", "change.create", {}))).toBe("тело не проходит схему");
    expect(exampleProblem(call("cli", "task.resume", {}))).toBe("у транспорта нет схемы этой операции");
    expect(exampleProblem(call("http", "task.pause", {}))).toBe("неизвестный transport");
    expect(exampleProblem('{"transport":"rpc","name":"task.pause","payload":{},"id":1}')).toBe("нужны ровно transport, name, payload");
  });
});
