// Охрана удержания нативных объектов better-sqlite3 в тестах P3C-04 (ADR-0002 §5а, D1; ревью T175 B-01).
// Сборка из исходников под Node 24.20.0 падает (SIGABRT), когда сборщик мусора уничтожает любой Statement/Database.
// Правила, которые проверяются разбором синтаксического дерева:
//  1) в двойнике хоста `tests/support/fake-storage-host.ts` `.prepare(` вызывается только внутри `retainStatement`, `.transaction(` —
//     только внутри `retainTransaction`; `.pragma/.iterate/.backup/.function/.aggregate/.table/.loadExtension/.serialize` и
//     `new Database` запрещены (базу двойник получает из ворот `openRetained`);
//  2) файлы тестов P3C-04 хэндл БД не трогают: никаких `.prepare/.exec/.pragma/.transaction/.iterate` — чтение только через порт.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { createStorageHost, disposeStorageHosts, retainedNativeCount } from "./support/fake-storage-host.ts";

afterAll(() => disposeStorageHosts());

const ALWAYS_FORBIDDEN = ["pragma", "iterate", "backup", "function", "aggregate", "table", "loadExtension", "serialize"];
const HANDLE_CALLS = ["prepare", "exec", "pragma", "transaction", "iterate"];

function callsOf(source: string, names: readonly string[], gates: Readonly<Record<string, string>> = {}): string[] {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.ES2023, true);
  const found: string[] = [];
  const line = (n: ts.Node) => file.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const insideFunction = (n: ts.Node, fname: string): boolean => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (ts.isFunctionDeclaration(p) && p.name?.text === fname) return true;
    }
    return false;
  };
  // Известное ограничение (T213-M2): хэндл в свойстве объекта (`{ port: db }`) и в параметре функции (`g(db)`) не отслеживается;
  // удержание обеспечивает прокси двойника, а не сканер. Обходы существовали и до F-1.
  // F-1: имена, в которые попал сырой хэндл (`x = …database()`, `x = openRetained()`, `y = x`, `{ port } = x`), — до неподвижной
  // точки. Для них исключение «`.port.transaction` — метод SqlPort» не действует: решает не имя, а происхождение.
  // D-02: имя привязано к области видимости (ближайшая функция либо файл). Параметр или объявление во внутренней функции
  // перекрывают одноимённый сырой хэндл внешней области; присваивание без объявления относится к объявившей области.
  const scopeOf = (n: ts.Node): ts.Node => {
    for (let p: ts.Node = n.parent; p; p = p.parent) if (ts.isSourceFile(p) || ts.isFunctionLike(p)) return p;
    return file;
  };
  const declared = new Map<ts.Node, Set<string>>();
  const rawHandle = new Map<ts.Node, Set<string>>();
  const add = (m: Map<ts.Node, Set<string>>, scope: ts.Node, name: string): boolean => {
    const set = m.get(scope) ?? new Set<string>();
    m.set(scope, set);
    const had = set.has(name);
    set.add(name);
    return !had;
  };
  const eachName = (name: ts.BindingName, fn: (id: string) => void): void => {
    if (ts.isIdentifier(name)) fn(name.text);
    else for (const element of name.elements) if (ts.isBindingElement(element)) eachName(element.name, fn);
  };
  const declare = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n)) eachName(n.name, (id) => add(declared, scopeOf(n), id));
    if (ts.isParameter(n)) eachName(n.name, (id) => add(declared, scopeOf(n), id));
    ts.forEachChild(n, declare);
  };
  declare(file);
  const resolve = (name: string, from: ts.Node): ts.Node => {
    let scope = scopeOf(from);
    for (;;) {
      if (declared.get(scope)?.has(name)) return scope;
      if (ts.isSourceFile(scope)) return scope;
      scope = scopeOf(scope);
    }
  };
  const isRawName = (id: ts.Identifier): boolean => rawHandle.get(resolve(id.text, id))?.has(id.text) ?? false;
  const isRaw = (e: ts.Expression | undefined): boolean => {
    if (!e) return false;
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return isRaw(e.expression);
    if (ts.isIdentifier(e)) return isRawName(e);
    return isRawCall(e);
  };
  const isRawCall = (e: ts.Expression): boolean => {
    if (ts.isCallExpression(e)) {
      const callee = e.expression;
      if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "database";
      if (ts.isElementAccessExpression(callee)) return ts.isStringLiteralLike(callee.argumentExpression) && callee.argumentExpression.text === "database";
      return ts.isIdentifier(callee) && callee.text === "openRetained";
    }
    return false;
  };
  const rawSize = (): number => [...rawHandle.values()].reduce((sum, set) => sum + set.size, 0);
  for (let grown = true; grown; ) {
    const before = rawSize();
    const collect = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && isRaw(n.initializer)) eachName(n.name, (id) => add(rawHandle, scopeOf(n), id));
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && isRaw(n.right)) {
        add(rawHandle, resolve(n.left.text, n.left), n.left.text);
      }
      ts.forEachChild(n, collect);
    };
    collect(file);
    grown = rawSize() > before;
  }
  const rootIdentifier = (e: ts.Expression): ts.Identifier | undefined => {
    let cur: ts.Expression = e;
    while (ts.isPropertyAccessExpression(cur) || ts.isParenthesizedExpression(cur)) cur = cur.expression;
    return ts.isIdentifier(cur) ? cur : undefined;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const name = n.expression.name.text;
      const gate = gates[name];
      // `x.port.transaction(…)` — метод SqlPort, а не хэндла БД; но не для переменной, в которую попал сырой хэндл (F-1).
      const receiver = n.expression.expression;
      const root = rootIdentifier(receiver);
      const onPort = /(^|\.)port$/.test(receiver.getText(file)) && !(root !== undefined && isRawName(root));
      if (names.includes(name) && !(onPort && name === "transaction") && !(gate !== undefined && insideFunction(n, gate))) found.push(`строка ${line(n)}: .${name}(…)`);
    }
    checkAccess(n);
    ts.forEachChild(n, visit);
  };
  const checkAccess = (n: ts.Node): void => {
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && names.includes(n.argumentExpression.text)) {
      found.push(`строка ${line(n)}: ["${n.argumentExpression.text}"]`);
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Database") found.push(`строка ${line(n)}: new Database`);
  };
  visit(file);
  return found;
}

const scanDouble = (source: string): string[] =>
  callsOf(source, ["prepare", "transaction", ...ALWAYS_FORBIDDEN], { prepare: "retainStatement", transaction: "retainTransaction" });
const scanTest = (source: string): string[] => callsOf(source, HANDLE_CALLS);

describe("сканер: фикстуры", () => {
  it("prepare вне ворот и в чужой функции — нарушение; в retainStatement — нет", () => {
    expect(scanDouble("function retainStatement(db: D, s: string) { return db.prepare(s); }")).toEqual([]);
    expect(scanDouble("const x = db.prepare('a');")).toEqual(["строка 1: .prepare(…)"]);
    expect(scanDouble("function other(db: D) { return db.prepare('a'); }")).toEqual(["строка 1: .prepare(…)"]);
    expect(scanDouble("const x = db['prepare']('a');")).toEqual(['строка 1: ["prepare"]']);
  });
  it("transaction и pragma: ворота только для transaction; new Database запрещён", () => {
    expect(scanDouble("function retainTransaction(db: D, f: F) { return db.transaction(f); }")).toEqual([]);
    expect(scanDouble("const t = db.transaction(f);\ndb.pragma('x');\nnew Database(':memory:');")).toEqual([
      "строка 1: .transaction(…)",
      "строка 2: .pragma(…)",
      "строка 3: new Database",
    ]);
  });
  it("в тестах любой вызов методов хэндла — нарушение", () => {
    expect(scanTest("h.storage.database().prepare('x').get();\nd.exec('y');")).toEqual(["строка 1: .prepare(…)", "строка 2: .exec(…)"]);
    expect(scanTest("sql.port.get('SELECT 1');")).toEqual([]);
    expect(scanTest("sql.port.transaction(() => 1);\nport.transaction(f);")).toEqual([]);
    expect(scanTest("h.storage.database().transaction(f);")).toEqual(["строка 1: .transaction(…)"]);
  });
  it("F-1: сырой хэндл в переменной с любым именем, в том числе port, ловится", () => {
    expect(scanTest("const port = h.storage.database();\nport.transaction(f);")).toEqual(["строка 2: .transaction(…)"]);
    expect(scanTest("const db = h.storage.database();\nconst port = db;\nport.transaction(f);")).toEqual([
      "строка 3: .transaction(…)",
    ]);
    expect(scanTest("const port = openRetained();\nport.prepare('x');")).toEqual(["строка 2: .prepare(…)"]);
    expect(scanTest("const { port } = h.storage.database();\nport.exec('x');")).toEqual(["строка 2: .exec(…)"]);
    expect(scanTest("let h2;\nh2 = h.storage.database();\nh2.pragma('x');")).toEqual(["строка 3: .pragma(…)"]);
  });
  it("T213-M3: присваивание раньше объявления источника — неподвижная точка находит хэндл", () => {
    expect(scanTest("let a;\nfunction k(){ a = b; }\nconst b = h.storage.database();\na.port.transaction(f);")).toEqual(["строка 4: .transaction(…)"]);
  });
  it("D-01: доступ к database через строковый элемент — тоже источник сырого хэндла", () => {
    expect(scanTest('const port = h.storage["database"]();\nport.transaction(f);')).toEqual(["строка 2: .transaction(…)"]);
  });
  it("D-02: область видимости — хэндл в функции a не делает параметр port функции b сырым", () => {
    const source = [
      "function a() {",
      "  const port = h.storage.database();",
      "  port.transaction(f);",
      "}",
      "function b(port: P) {",
      "  port.transaction(f);",
      "}",
    ].join("\n");
    expect(scanTest(source)).toEqual(["строка 3: .transaction(…)"]);
    expect(scanTest("function a() { const port = h.storage.database(); }\nfunction b() { const port = createHostSql(s).port; port.transaction(f); }")).toEqual([]);
  });
  it("D-02: сырой хэндл внешней области виден во вложенной функции, параметр с тем же именем его перекрывает", () => {
    expect(scanTest("const port = h.storage.database();\nfunction c() { port.transaction(f); }")).toEqual(["строка 2: .transaction(…)"]);
    expect(scanTest("const port = h.storage.database();\nfunction d(port: P) { port.transaction(f); }")).toEqual([]);
  });
  it("M21: .transaction на port из openRetained() ловится", () => {
    expect(scanTest("const port = openRetained();\nport.transaction(f);")).toEqual(["строка 2: .transaction(…)"]);
  });
  it("M22: .transaction на port из деструктуризации сырого хэндла ловится", () => {
    expect(scanTest("const { port } = h.storage.database();\nport.transaction(f);")).toEqual(["строка 2: .transaction(…)"]);
  });
  it("M23: .transaction на port после присваивания = ловится", () => {
    expect(scanTest("let port;\nport = h.storage.database();\nport.transaction(f);")).toEqual(["строка 3: .transaction(…)"]);
  });
  it("M26: as, ! и скобки разворачиваются при поиске источника хэндла", () => {
    expect(scanTest("const port = h.storage.database() as D;\nport.transaction(f);")).toEqual(["строка 2: .transaction(…)"]);
    expect(scanTest("const port = h.storage.database()!;\nport.transaction(f);")).toEqual(["строка 2: .transaction(…)"]);
    expect(scanTest("const port = (h.storage.database());\nport.transaction(f);")).toEqual(["строка 2: .transaction(…)"]);
    expect(scanTest("const port = ((h.storage.database() as D)!);\nport.transaction(f);")).toEqual(["строка 2: .transaction(…)"]);
  });
  it("F-1: настоящий порт в переменной port не нарушение", () => {
    expect(scanTest("const port = createHostSql(h.storage).port;\nport.transaction(f);")).toEqual([]);
    expect(scanTest("const { port } = createHostSql(h.storage);\nport.transaction(f);")).toEqual([]);
    expect(scanTest("const sql = createHostSql(h.storage);\nsql.port.transaction(f);")).toEqual([]);
  });
});

describe("файлы P3C-04", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  it("двойник хоста удерживает каждое выражение и функцию транзакции через ворота", () => {
    const source = read("./support/fake-storage-host.ts");
    expect(scanDouble(source)).toEqual([]);
    expect(source).toMatch(/function retainStatement\b/);
    expect(source).toMatch(/function retainTransaction\b/);
  });
  it("тесты P3C-04 не обращаются к хэндлу БД", () => {
    for (const rel of [
      "../src/adapters/bb/storage.test.ts",
      "../src/adapters/bb/storage-start.test.ts",
      "../src/adapters/bb/artifact-dir.test.ts",
      "../src/adapters/bb/credential-store.test.ts",
      "./composition-storage.test.ts",
    ]) {
      expect(scanTest(read(rel)), rel).toEqual([]);
    }
  });
});

describe("двойник хоста: поведение", () => {
  it("настоящая миграция хоста готовит выражения, и все они удержаны (счётчик растёт)", () => {
    const h = createStorageHost();
    const before = retainedNativeCount();
    h.storage.migrate(h.storage.database(), ["CREATE TABLE a (x TEXT)"]);
    h.storage.migrate(h.storage.database(), ["CREATE TABLE a (x TEXT)", "CREATE TABLE b (x TEXT)"]);
    // На каждый вызов migrate хост готовит 4 выражения (table_info, список, adopt, record) и одну функцию транзакции: 5 за вызов.
    expect(retainedNativeCount() - before).toBeGreaterThanOrEqual(10);
  });

  it("R2-M6: pragma присваивания проходит через run, чтение — через all; обе формы удержаны", () => {
    const h = createStorageHost();
    const db = h.storage.database() as unknown as { pragma(source: string): unknown };
    const before = retainedNativeCount();
    expect(() => db.pragma("user_version = 7")).not.toThrow();
    expect(db.pragma("user_version")).toEqual([{ user_version: 7 }]);
    expect(retainedNativeCount() - before).toBe(2);
  });

  it("R2-M5: один вызов migrate готовит 4 выражения (table_info, список, adopt, record) и 1 функцию транзакции — 5 удержанных объектов (измерено)", () => {
    const h = createStorageHost();
    const before = retainedNativeCount();
    h.storage.migrate(h.storage.database(), ["CREATE TABLE only_one (x TEXT)"]);
    expect(retainedNativeCount() - before).toBe(5);
  });
});

it.each([2300])("T722-01: цепочка свойств глубины %i", (depth) => {
  expect(scanTest("a" + ".b".repeat(depth) + ".prepare()")).toEqual(["строка 1: .prepare(…)"]);
});

it.each(["prepare", "transaction", "pragma", "iterate", "backup", "function", "aggregate", "table", "loadExtension", "serialize"])(
  "T721 двойник %s — вызов и индекс вне ворот", (name) => {
    expect(scanDouble(`db.${name}(); db["${name}"]();`)).toEqual([
      `строка 1: .${name}(…)`, `строка 1: ["${name}"]`,
    ]);
  },
);

it.each(["prepare", "exec", "pragma", "transaction", "iterate"])("T721 тест %s — вызов и индекс", (name) => {
  expect(scanTest(`db.${name}(); db["${name}"]();`)).toEqual([
    `строка 1: .${name}(…)`, `строка 1: ["${name}"]`,
  ]);
});

it("T721 БД new — конструктор запрещён в обоих режимах", () => {
  expect(scanTest("new Database()")).toEqual(["строка 1: new Database"]);
  expect(scanDouble("new Database()")).toEqual(["строка 1: new Database"]);
});
