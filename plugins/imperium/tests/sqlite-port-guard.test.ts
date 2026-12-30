// D1 (T099): в тестовой реализации порта выражения готовятся ТОЛЬКО функцией `prepareRetained`, а база создаётся ТОЛЬКО
// `openRetained`: обе удерживают объекты, пока хранилище открыто (D835). Нативный объект сборки better-sqlite3 из исходников,
// оставленный сборщику мусора, ронял воркер под Node 24 (SIGABRT в `Statement::~Statement`/`Database::~Database`); ворота
// остаются: незакрытое хранилище не должно зависеть от того, какой сборкой модуля прогнан набор.
// Тест разбирает файл порта синтаксическим деревом и краснеет на прямом `prepare`/`exec`/`pragma`/`transaction`/`iterate` вне ворот.
// Драйвер разрешён только двум портам в tests/support (R-5, T117, F-4, T138, D84).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Единственные ворота создания базы: удерживают объект, пока хранилище открыто (ADR-0002 §5а). */
const DB_GATE = "openRetained";
const FORBIDDEN = ["prepare", "exec", "pragma", "transaction", "backup", "function", "aggregate", "table", "loadExtension", "serialize", "iterate"];
const GATE = "prepareRetained";
/** Единственное место, где снимается образ базы; выражений оно не создаёт. */
const IMAGE_GATE = "imageOf";

/** Нарушения: вызов `x.<запрещённое>(…)` вне GATE; в GATE разрешён только `prepare`. Плюс открытие не `":memory:"`. */
export function scanPortSource(source: string): string[] {
  const file = ts.createSourceFile("sqlite-port.ts", source, ts.ScriptTarget.ES2023, true);
  const found: string[] = [];
  const line = (n: ts.Node) => file.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const insideFunction = (n: ts.Node, fname: string): boolean => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (ts.isFunctionDeclaration(p) && p.name?.text === fname) return true;
    }
    return false;
  };
  const insideGate = (n: ts.Node): boolean => insideFunction(n, GATE);
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const name = n.expression.name.text;
      if (FORBIDDEN.includes(name) && !(name === "prepare" && insideGate(n)) && !(name === "serialize" && insideFunction(n, IMAGE_GATE))) {
        found.push(`строка ${line(n)}: вызов .${name}(…) вне ${GATE}`);
      }
    }
    checkOpening(n);
    checkAccess(n);
    ts.forEachChild(n, visit);
  };
  /** Образ из памяти: `Buffer.from(…)` не бывает путём к файлу. */
  const inMemory = (arg: ts.Expression): boolean => ts.isStringLiteralLike(arg) ? arg.text === ":memory:"
    : ts.isCallExpression(arg) && arg.expression.getText(file) === "Buffer.from";
  function checkOpening(n: ts.Node): void {
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Database") {
      const arg = n.arguments?.[0];
      if (n.arguments?.length !== 1 || !arg || !inMemory(arg)) {
        found.push(`строка ${line(n)}: базу можно открывать только new Database(":memory:") или new Database(Buffer.from(образ))`);
      }
      if (!insideFunction(n, DB_GATE)) found.push(`строка ${line(n)}: new Database вне ${DB_GATE}`);
    }
  }
  const checkAccess = (n: ts.Node): void => {
    // Обход через db["prepare"](…) и деструктуризацию const { prepare } = db.
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && FORBIDDEN.includes(n.argumentExpression.text)) {
      found.push(`строка ${line(n)}: доступ ["${n.argumentExpression.text}"] в обход вызова`);
    }
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
      const key = n.propertyName ?? n.name;
      if ((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && FORBIDDEN.includes(key.text)) {
        found.push(`строка ${line(n)}: деструктуризация ${key.text} в обход вызова`);
      }
    }
  };
  visit(file);
  return found;
}

const isDriverModule = (name: string): boolean =>
  name === "better-sqlite3" || name.startsWith("better-sqlite3/") || name === "node:sqlite" || name === "sqlite";

/** Импортирует ли файл драйвер (`better-sqlite3`, его подпути, `node:sqlite`): import, export from, import =, динамический import, require. */
export function importsDriver(source: string): boolean {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.ES2023, true);
  let found = false;
  const visit = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteralLike(n.moduleSpecifier) && isDriverModule(n.moduleSpecifier.text)) found = true;
    checkAlias(n);
    checkCall(n);
    ts.forEachChild(n, visit);
  };
  function checkAlias(n: ts.Node): void {
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteralLike(n.moduleReference.expression) && isDriverModule(n.moduleReference.expression.text)) found = true;
  }
  const checkCall = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      const arg = n.arguments[0];
      if (arg && ts.isStringLiteralLike(arg) && isDriverModule(arg.text)) found = true;
    }
  };
  visit(file);
  return found;
}

/** Все исходные файлы каталога рекурсивно, кроме `node_modules`. */
export function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "node_modules" ? [] : listSourceFiles(join(dir, e.name))) : /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

describe("сканер порта: фикстуры", () => {
  it("R-5: iterate (держит открытый курсор и выражение) вне ворот — нарушение", () => {
    expect(scanPortSource("for (const r of db.prepare('x').iterate()) {}")).toEqual([
      "строка 1: вызов .iterate(…) вне prepareRetained",
      "строка 1: вызов .prepare(…) вне prepareRetained",
    ]);
    expect(scanPortSource("const r = s['iterate']();")).toEqual(['строка 1: доступ ["iterate"] в обход вызова']);
  });
  it("R-5: распознаётся импорт драйвера всеми способами; посторонний модуль — нет", () => {
    expect(importsDriver('import Database from "better-sqlite3";')).toBe(true);
    expect(importsDriver('import type { Database } from "better-sqlite3";')).toBe(true);
    expect(importsDriver('const D = require("better-sqlite3");')).toBe(true);
    expect(importsDriver('const D = await import("better-sqlite3");')).toBe(true);
    expect(importsDriver('import x = require("better-sqlite3");')).toBe(true);
    expect(importsDriver('export { default } from "better-sqlite3";')).toBe(true);
    expect(importsDriver('import Database from "better-sqlite3/lib/database";')).toBe(true);
    expect(importsDriver('import { DatabaseSync } from "node:sqlite";')).toBe(true);
    expect(importsDriver('const s = require("node:sqlite");')).toBe(true);
    expect(importsDriver('import { x } from "./better-sqlite3-helper.ts"; const s = "better-sqlite3";')).toBe(false);
  });
  const gate = "function prepareRetained(db: D, c: M, sql: string) { return db.prepare(sql); }\n";
  it("prepare внутри prepareRetained допустим", () => {
    expect(scanPortSource(gate + 'function openRetained() { return new Database(":memory:"); }')).toEqual([]);
  });
  it("образ открывается только через Buffer.from, имя переменной может оказаться путём", () => {
    const open = (arg: string) => scanPortSource(`${gate}function openRetained(image: Buffer) { return new Database(${arg}); }`);
    expect(open("Buffer.from(image)")).toEqual([]);
    expect(open("image")).toEqual(['строка 2: базу можно открывать только new Database(":memory:") или new Database(Buffer.from(образ))']);
  });
  it("образ снимает только imageOf", () => {
    expect(scanPortSource("function imageOf(db: D) { return db.serialize(); }")).toEqual([]);
    expect(scanPortSource("const image = db.serialize();")).toEqual(["строка 1: вызов .serialize(…) вне prepareRetained"]);
  });
  it("прямой prepare вне функции — нарушение", () => {
    expect(scanPortSource(gate + "const has = db.prepare('SELECT 1').get();")).toEqual(["строка 2: вызов .prepare(…) вне prepareRetained"]);
  });
  it("exec, pragma, transaction вне функции — нарушения", () => {
    expect(scanPortSource("db.exec('x');\ndb.pragma('y');\nconst t = db.transaction(fn);")).toEqual([
      "строка 1: вызов .exec(…) вне prepareRetained",
      "строка 2: вызов .pragma(…) вне prepareRetained",
      "строка 3: вызов .transaction(…) вне prepareRetained",
    ]);
  });
  it("exec внутри prepareRetained — тоже нарушение: там разрешён только prepare", () => {
    expect(scanPortSource("function prepareRetained(db: D) { db.exec('x'); }")).toEqual(["строка 1: вызов .exec(…) вне prepareRetained"]);
  });
  it("prepare в стрелочной функции с другим именем — нарушение", () => {
    expect(scanPortSource("const prepareRetained2 = (db: D) => db.prepare('x');")).toEqual(["строка 1: вызов .prepare(…) вне prepareRetained"]);
  });
  it("файловая база и динамический путь — нарушения (и вне ворот тоже)", () => {
    expect(scanPortSource('const a = new Database("/tmp/x.db");\nconst b = new Database(path);\nconst c = new Database();')).toEqual([
      'строка 1: базу можно открывать только new Database(":memory:") или new Database(Buffer.from(образ))',
      "строка 1: new Database вне openRetained",
      'строка 2: базу можно открывать только new Database(":memory:") или new Database(Buffer.from(образ))',
      "строка 2: new Database вне openRetained",
      'строка 3: базу можно открывать только new Database(":memory:") или new Database(Buffer.from(образ))',
      "строка 3: new Database вне openRetained",
    ]);
  });
  it("new Database внутри openRetained допустим, снаружи — нарушение", () => {
    expect(scanPortSource('function openRetained() { return new Database(":memory:"); }')).toEqual([]);
    expect(scanPortSource('function other() { return new Database(":memory:"); }')).toEqual(["строка 1: new Database вне openRetained"]);
  });
  it("db[\"prepare\"](…) и деструктуризация — обход вызова", () => {
    expect(scanPortSource('const s = db["prepare"]("x");\nconst { exec } = db;\nconst { prepare: p } = db;')).toEqual([
      'строка 1: доступ ["prepare"] в обход вызова',
      "строка 2: деструктуризация exec в обход вызова",
      "строка 3: деструктуризация prepare в обход вызова",
    ]);
  });
  it("локальная функция transaction(fn) и свойство transaction: — не вызовы метода", () => {
    expect(scanPortSource("const transaction = (f: F) => f();\nconst port = { transaction: (f: F) => transaction(f) };")).toEqual([]);
  });
});

describe("tests/support/sqlite-port.ts", () => {
  it("все выражения готовятся только через prepareRetained, база только в памяти", () => {
    const source = readFileSync(new URL("./support/sqlite-port.ts", import.meta.url), "utf8");
    expect(scanPortSource(source)).toEqual([]);
    expect(source).toContain("function prepareRetained(");
    expect(source).toContain("function openRetained(");
    expect(source).toMatch(/retainedDatabases\.push\(/);
  });
});

describe("перечень файлов охраны", () => {
  it("M18: обход рекурсивный (вложенные каталоги), node_modules пропускается", () => {
    const root = mkdtempSync(join(tmpdir(), "guard-list-"));
    try {
      mkdirSync(join(root, "a", "b"), { recursive: true });
      mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
      writeFileSync(join(root, "top.ts"), "");
      writeFileSync(join(root, "a", "b", "deep.ts"), "");
      writeFileSync(join(root, "a", "note.md"), "");
      writeFileSync(join(root, "node_modules", "pkg", "x.ts"), "");
      expect(listSourceFiles(root).map((f) => relative(root, f)).sort()).toEqual(["a/b/deep.ts", "top.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function unsafeOpening(path: string, source: string): boolean {
  if (path === "tests/support/sqlite-port.ts") return scanPortSource(source).length > 0;
  const helper = path === "tests/support/sqlite-file-port.ts";
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2023, true);
  const openings: string[] = [];
  const directories: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isNewExpression(node) && node.expression.getText() === "Database") openings.push(node.getText());
    if (helper && ts.isVariableDeclaration(node) && node.name.getText() === "dir") {
      directories.push(node.initializer?.getText() ?? "");
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!helper) return openings.length !== 0;
  return openings.length !== 1 || openings[0] !== 'new Database(join(checkedDirectory(dir), "graph.db"))'
    || directories.length !== 3 || directories[0] !== 'mkdtempSync(join(tmpdir(), "imperium-sqlite-"))'
    || directories.slice(1).some(value => value !== "createDirectory()");
}

describe("D84: файловая база только во временном каталоге теста", () => {
  const helper = "tests/support/sqlite-file-port.ts";
  const root = fileURLToPath(new URL("../", import.meta.url));
  const source = readFileSync(join(root, helper), "utf8");

  it.each(["tests/foo.test.ts", "src/foo.ts"])("посторонний конструктор в %s", path => {
    expect(unsafeOpening(path, 'new Database("/tmp/x.db")')).toBe(true);
  });

  it("подмена пути конструктора или каталога в помощнике", () => {
    expect(unsafeOpening(helper, source.replace(/new Database\(.*\);/, 'new Database("./x.db");'))).toBe(true);
    expect(unsafeOpening(helper, source.replace('mkdtempSync(join(tmpdir(), "imperium-sqlite-"))', '"/tmp"'))).toBe(true);
  });

  it("проверены все конструкторы в src и tests", () => {
    const files = ["src", "tests"].flatMap(dir => listSourceFiles(join(root, dir)));
    const unsafe = files.filter(path => unsafeOpening(relative(root, path), readFileSync(path, "utf8")));
    expect(unsafe).toEqual([]);
  });
});

describe("tests/**", () => {
  it("F-4: драйвер импортируют только два порта SQLite (весь каталог tests, вложенные тоже)", () => {
    const root = fileURLToPath(new URL("./", import.meta.url));
    const files = listSourceFiles(root).map((f) => relative(root, f));
    expect(files).toContain("support/sqlite-port.ts");
    const importers = files.filter((f) => importsDriver(readFileSync(join(root, f), "utf8"))).sort();
    expect(importers).toEqual(["support/sqlite-file-port.ts", "support/sqlite-port.ts"]);
  });
});

it("T722-01: оба обхода порта сохраняют диагностику на глубине 2300", () => {
  const source = "a" + ".b".repeat(2300) + ".prepare();";
  expect(scanPortSource(source)).toEqual(["строка 1: вызов .prepare(…) вне prepareRetained"]);
  expect(importsDriver(source + 'require("sqlite")')).toBe(true);
});

it.each(["prepare", "exec", "pragma", "transaction", "backup", "function", "aggregate", "table", "loadExtension", "serialize", "iterate"])(
  "T721 порт %s — вызов, индекс и деструктуризация вне ворот", (name) => {
    expect(scanPortSource(`db.${name}(); db["${name}"](); const { ${name}: alias } = db;`)).toEqual([
      `строка 1: вызов .${name}(…) вне prepareRetained`,
      `строка 1: доступ ["${name}"] в обход вызова`,
      `строка 1: деструктуризация ${name} в обход вызова`,
    ]);
  },
);

it.each(["better-sqlite3", "better-sqlite3/lib", "node:sqlite", "sqlite"])("T721 импорт %s", (name) => {
  expect(importsDriver(`import "${name}";`)).toBe(true);
});

it("T721 БД путь — лишний аргумент даже внутри ворот", () => {
  expect(scanPortSource('function openRetained(){ new Database(":memory:", {}); }')).toEqual([
    'строка 1: базу можно открывать только new Database(":memory:") или new Database(Buffer.from(образ))',
  ]);
});

it("T721 БД функция — открытие вне ворот", () => {
  expect(scanPortSource('new Database(":memory:")')).toEqual(["строка 1: new Database вне openRetained"]);
});
