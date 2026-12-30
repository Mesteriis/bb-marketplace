// Отдельный процесс. Загружаем определения сканеров без регистрации чужих наборов Vitest.
// Наблюдаем обращения перед кэшем выражений, включая повторные, не создавая нативных объектов.
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

let trace = [];
globalThis.record = (name, value) => (trace.push(name), value);
function scanner(source, names) {
  const start = source.indexOf("const ", source.indexOf('from "vitest"'));
  const body = source.slice(start, source.indexOf("describe("));
  return 'import ts from "typescript";\n' + body.replaceAll("ts.forEachChild(", 'record(n.pos, ts.forEachChild)(') + "\nexport { " + names + " };";
}
registerHooks({
  load(url, context, next) {
    if (url.endsWith("/backup-files.ts")) {
      const source = readFileSync(new URL(url), "utf8")
        .replaceAll(/\b(lstatSync|readFileSync|existsSync)\(path/g, '$1(record("$1", path)');
      return { format: "module-typescript", source, shortCircuit: true };
    }
    if (!url.endsWith("-guard.test.ts") && !url.endsWith("/sqlite-port.ts")) return next(url, context);
    const source = readFileSync(new URL(url), "utf8");
    const result = url.endsWith("-guard.test.ts")
      ? scanner(source, url.endsWith("host-guard.test.ts") ? "scanDouble, scanTest" : "")
      : source.replace("=> prepareRetained(db, cache, sql)", "=> prepareRetained(db, cache, record(sql, sql))")
          .replaceAll("db.inTransaction", 'record("inTransaction", db.inTransaction)')
          .replace("db.close();", 'record("close"); db.close();');
    return { format: "module-typescript", source: result, shortCircuit: true };
  },
});
const { createTestStorage } = await import("../support/sqlite-port.ts");
const { createTestBackupFiles, makeTempDir, removeTempDirs, writeBytes } = await import("../support/backup-files.ts");
const { scanPortSource, importsDriver } = await import("../sqlite-port-guard.test.ts");
const { scanDouble, scanTest } = await import("../storage-host-guard.test.ts");

function attempt(fn) {
  try {
    return { result: fn() };
  } catch (e) {
    return { error: e.constructor.name, message: e.message, code: e.code, kind: e.kind };
  }
}

const create = "CREATE TABLE t(x INTEGER PRIMARY KEY)";
const insert = "INSERT INTO t VALUES (1)";
function migrations(mask) {
  const { host, close } = createTestStorage();
  trace = [];
  try {
    const initial = mask & 1 ? [create, insert] : [];
    const next = [mask & 2 ? "bad" : create, mask & 4 ? "invalid" : insert];
    if (mask & 8) next.length = 1;
    if (mask & 16) next.length = 0;
    const counts = [host.appliedCount(), host.apply(initial), host.appliedCount()];
    const applied = attempt(() => host.apply(next));
    return { mask, counts, applied, count: host.appliedCount(), trace };
  } finally {
    close();
  }
}

function transactions(mask) {
  trace = [];
  const { port, close } = createTestStorage();
  try {
    port.run(create);
    port.run(insert);
    const work = () => {
      if (mask & 1) trace.push(attempt(() => port.run("INSERT OR ROLLBACK INTO t VALUES (1)")));
      if (mask & 2) trace.push(close());
      if (mask & 4) throw new RangeError("stop");
      if (mask & 8) return port.get("SELECT x FROM t");
      return 1;
    };
    const outcome = attempt(() => port.transaction(() => mask & 16 ? port.transaction(work) : work()));
    return { mask, outcome, rows: attempt(() => port.all("SELECT x FROM t")), close: close(), again: close(), trace };
  } finally {
    close();
  }
}

function sqlCase(sql) {
  trace = [];
  const { port, close } = createTestStorage();
  try {
    port.run(create);
    port.run(insert);
    const outcome = attempt(() => port.transaction(() => port.run(sql)));
    return { sql, outcome, trace };
  } finally {
    close();
  }
}

function refusal(mode) {
  trace = [];
  const { port, close } = createTestStorage();
  try {
    port.run(create);
    if (mode === "readonly") port.run("PRAGMA query_only=ON");
    if (mode === "commit") {
      port.run("PRAGMA foreign_keys=ON");
      port.run("CREATE TABLE c(y REFERENCES t(x) DEFERRABLE INITIALLY DEFERRED)");
    }
    const outcome = attempt(() => port.transaction(() => {
      if (mode === "release") return port.transaction(() => port.run("RELEASE sp1"));
      return port.run(mode === "commit" ? "INSERT INTO c VALUES(1)" : insert);
    }));
    return { mode, outcome, trace };
  } finally {
    close();
  }
}

function fileCase(name) {
  const dir = makeTempDir();
  writeBytes(dir + "/A", "1");
  writeBytes(dir + "/a", "1");
  trace = [];
  const result = createTestBackupFiles().caseInsensitive(dir + "/" + name);
  return { name, result, trace };
}

function files(mask) {
  const f = createTestBackupFiles();
  const path = makeTempDir() + "/1";
  trace = [];
  if (mask & 1) writeBytes(path, mask & 2 ? "Я" : "");
  const id = mask & 4 ? "wrong" : f.inspect(path).identity;
  const needles = mask & 8 ? ["", "Я", "x", "Я"] : [];
  const op = mask & 16 ? "sha256" : "scan";
  trace.push(op);
  const outcome = attempt(() => f[op](path, id, needles));
  if (outcome.message) outcome.message = outcome.message.replaceAll(path, "<file>");
  return { mask, outcome, trace };
}

function guards(mask) {
  const parts = ["new Database(path)", "db.prepare()", 'db["exec"]()', "const { pragma } = db",
    "const port = ((h['database']() as D)!)", "port.transaction(f)"];
  const source = parts.filter((_, i) => mask & (1 << i)).join(";\n");
  return scan(source);
}
function scan(source) {
  trace = [];
  const outputs = [scanPortSource, importsDriver, scanDouble, scanTest].map(fn => {
    trace.push(fn.name);
    return fn(source);
  });
  return [source, outputs, trace];
}
const samples = ["openRetained()", "h.database()", "h[x]()", "h['other']()", "other()", "x", "1", "h.port"]
  .flatMap(expr => [`const port = ${expr};`, `let port; port = ${expr};`, `const {port} = ${expr};`])
  .map(s => scan(s + "\nport.transaction(f)"));
const imports = ["sqlite", "node:sqlite", "better-sqlite3", "better-sqlite3/x", "./sqlite"]
  .flatMap(name => [`import "${name}"`, `export * from "${name}"`, `import x = require("${name}")`, `require("${name}")`, `import("${name}")`])
  .map(scan);
function longStorage(length) {
  trace = [];
  const { port, host, close } = createTestStorage();
  try {
    const statements = [create, ...Array(length).fill("INSERT INTO t DEFAULT VALUES")];
    host.apply(statements);
    host.apply(statements);
    return { count: host.appliedCount(), rows: port.get("SELECT count(*) AS n FROM t"), trace };
  } finally {
    close();
  }
}

function longFile(length) {
  const path = makeTempDir() + "/long";
  writeBytes(path, "Я".repeat(length) + "!");
  trace = [];
  const f = createTestBackupFiles();
  const needles = ["", ...Array(length).fill("x"), "Я!"];
  return { hits: f.scan(path, f.inspect(path).identity, needles), trace };
}

function deep(depth) {
  const chain = "a" + ".b".repeat(depth) + ".prepare()";
  const raw = "const port = h.database()" + "!".repeat(depth) + "; port.transaction(f)";
  return { depth, chain: scan(chain), raw: scan(raw), storage: longStorage(depth), file: longFile(depth) };
}

const cases = (fn, length = 32) => Array.from({ length }, (_, i) => fn(i));
try {
  console.log(JSON.stringify({
    deep: [2300, 4600].map(deep),
    transactions: cases(transactions), migrations: cases(migrations), files: cases(files),
    failures: ["readonly", "release", "commit"].map(refusal),
    names: ["A", "a", "1", "missing"].map(fileCase),
    gates: ["function openRetained(){new Database(':memory:')}", "new Database()", "new Database(':memory:', opts)",
      "function prepareRetained(){db.prepare();db.exec()}", "function retainTransaction(){db.transaction(f)}",
      "function retainStatement(){db.prepare()}", "const { 'exec': x } = db", "db[key]()", "require(x)", "import(x)"].map(scan),
    sql: [insert, "ROLLBACK", "BEGIN", "PRAGMA query_only=ON", "INSERT INTO t VALUES (2)"].map(sqlCase),
    guards: cases(guards, 64), samples, imports,
  }));
} finally {
  removeTempDirs();
}
