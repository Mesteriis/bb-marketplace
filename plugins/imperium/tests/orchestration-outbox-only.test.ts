// P3D-01 (T123, F2, R-03); лежит в tests/: в src/core тесты не импортируют node:fs (tests/architecture.test.ts).
// Изменяющие методы портов в src/core/orchestration вызываются только из dispatcher/dispatcher.ts. Проверка не по форме вызова
// (`.метод(` обходится деструктуризацией, `x["метод"]`, `.call/.apply/.bind`, присваиванием), а по упоминанию: имена методов
// (как идентификатор и как строковый литерал) и типы портов `ThreadsPort`/`FederationOut` вне dispatcher.ts запрещены.
// Предел: имя, собранное в рантайме из частей, по тексту не видно; получить порт без типа `ThreadsPort`/`FederationOut` нельзя.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DRIVER = "src/core/orchestration/dispatcher/dispatcher.ts";
const FORBIDDEN = /\b(spawnThread|sendToThread|stopThread|archiveThread|sendToNode|ThreadsPort|FederationOut)\b/;

const stripComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

/** Файлы (путь → текст) вне драйвера, где упомянуто запрещённое имя. */
export const outsideDriver = (tree: Readonly<Record<string, string>>): string[] =>
  Object.entries(tree)
    .filter(([path, source]) => path.startsWith("src/core/orchestration/") && path.endsWith(".ts") && !path.endsWith(".test.ts") && path !== DRIVER)
    .filter(([, source]) => FORBIDDEN.test(stripComments(source)))
    .map(([path]) => path)
    .sort();

const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

describe("мутирующие порты: только dispatcher.ts", () => {
  it("в реальном дереве вне драйвера упоминаний нет", () => {
    const tree: Record<string, string> = {};
    for (const f of walk(join(root, "src/core/orchestration"))) if (f.endsWith(".ts")) tree[relative(root, f).split(sep).join("/")] = readFileSync(f, "utf8");
    expect(outsideDriver(tree)).toEqual([]);
    expect(DRIVER in tree).toBe(true);
    expect(FORBIDDEN.test(stripComments(tree[DRIVER] ?? ""))).toBe(true);
  });

  it("фикстуры обходов ловятся: деструктуризация, ['метод'], call/apply/bind, присваивание, тип порта", () => {
    const bypass = (name: string, body: string): Record<string, string> => ({ [`src/core/orchestration/stop/${name}.ts`]: body });
    const cases: [string, string][] = [
      ["destructure", "const { stopThread } = threads; await stopThread({ threadId: 'a' });"],
      ["computed", "await threads['archiveThread']({ threadId: 'a' });"],
      ["call", "await threads.spawnThread.call(threads, req);"],
      ["apply", "await threads.sendToThread.apply(threads, [req]);"],
      ["bind", "const f = threads.stopThread.bind(threads); await f(req);"],
      ["assign", "const f = threads.archiveThread; await f(req);"],
      ["federation", "await federation.sendToNode('n', env);"],
      ["typed", "export const run = async (t: ThreadsPort) => t;"],
      ["typed-federation", "export const run = async (f: FederationOut) => f;"],
    ];
    for (const [name, body] of cases) expect(outsideDriver(bypass(name, body)), name).toEqual([`src/core/orchestration/stop/${name}.ts`]);
  });

  it("ложных срабатываний нет: комментарии, тесты, сам драйвер и похожие слова", () => {
    expect(outsideDriver({
      "src/core/orchestration/stop/c.ts": "// stopThread вызывает только диспетчер\n/* sendToNode */ export const x = 1;",
      "src/core/orchestration/stop/c.test.ts": "stopThread(1)",
      "src/core/orchestration/dispatcher/dispatcher.ts": "threads.stopThread()",
      "src/core/orchestration/stop/d.ts": "export const stopThreadsCount = 1; export const MyThreadsPorts = 2;",
    })).toEqual([]);
  });
});

describe("R-11 (P3D-03e): порт только чтения ThreadReadPort", () => {
  const source = (path: string): string => stripComments(readFileSync(join(root, path), "utf8"));

  it("объявлен в ports как Pick четырёх методов чтения; в duplicate-guard.ts своего объявления нет", () => {
    expect(source("src/core/ports/threads.ts")).toContain('export type ThreadReadPort = Pick<ThreadsPort, "getThread" | "listThreads" | "listThreadEvents" | "listQueuedMessages">;');
    expect(source("src/core/orchestration/dispatch/duplicate-guard.ts")).not.toMatch(/(interface|type) ThreadReadPort\b/);
    for (const file of ["duplicate-guard.ts", "reconcile.ts", "message-correlation.ts"]) {
      expect(source(`src/core/orchestration/dispatch/${file}`)).toMatch(/import type \{[^}]*\bThreadReadPort\b[^}]*\} from "\.\.\/\.\.\/ports\//);
    }
  });

  it("ThreadReadPort вне диспетчера разрешён, ThreadsPort — нет", () => {
    expect(outsideDriver({
      "src/core/orchestration/stop/read.ts": "export const run = async (t: ThreadReadPort) => t;",
      "src/core/orchestration/stop/write.ts": "export const run = async (t: Pick<ThreadsPort, 'getThread'>) => t;",
    })).toEqual(["src/core/orchestration/stop/write.ts"]);
  });
});
