import { existsSync, readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AbortSignalLike, CallOptions } from "../../src/core/ports/index.ts";
import { checkTree, importSpecifiers, loadTree } from "./arch-fixtures.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("ports module boundaries (C-PORTS-1, ADR-0001, ADR-0007)", () => {
  it("negative: @get-bb/* in src/core/ports is a violation", () => {
    expect(checkTree({ "src/core/ports/x.ts": 'import { b } from "@get-bb/plugin-sdk";\nexport const x = b;' })).toEqual([
      'src/core/ports/x.ts: layer: "@get-bb/plugin-sdk" is not allowed in src/core',
    ]);
  });
  it("negative: ports may depend on domain only", () => {
    expect(checkTree({ "src/core/ports/x.ts": 'import { s } from "../storage/self";\nexport const x = s;' })).toEqual([
      "src/core/ports/x.ts: module-graph: ports -> storage",
    ]);
    expect(checkTree({ "src/core/ports/y.ts": 'import { d } from "../domain/ids";\nexport const y = d;' })).toEqual([]);
  });
  it("the real tree, with the new ports directory, has no violations", () => {
    expect(Object.keys(loadTree(root))).toContain("src/core/ports/threads.ts");
    expect(checkTree(loadTree(root))).toEqual([]);
  }, 60_000); // P3A-02g: a test that walks the real tree gets testTimeout >= 60 000 ms
});

/** Имена членов всех интерфейсов в файлах ports (по синтаксическому дереву, не по тексту). */
function interfaceMembers(file: string): Record<string, string[]> {
  const text = readFileSync(resolve(root, "src/core/ports", file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const out: Record<string, string[]> = {};
  source.forEachChild((node) => {
    if (!ts.isInterfaceDeclaration(node)) return;
    out[node.name.text] = node.members
      .map((m) => (m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) ? m.name.text : ""))
      .filter((n) => n !== "");
  });
  return out;
}

describe("mutating port methods have unique names (ADR-0007 §3 п.4 (i))", () => {
  it("ThreadsPort has exactly these members; spawnThread and sendToThread are among them", () => {
    expect(interfaceMembers("threads.ts")["ThreadsPort"]?.slice().sort()).toEqual([
      "archiveThread", "getThread", "getThreadMetadata", "listQueuedMessages", "listThreadEvents", "listThreads",
      "sendToThread", "spawnThread", "stopThread",
    ]);
  });
  it("FederationOut has exactly sendToNode", () => {
    expect(interfaceMembers("federation-out.ts")["FederationOut"]).toEqual(["sendToNode"]);
  });
  it("no port interface has a member named spawn or send, however it is spelled", () => {
    const files = readdirSync(resolve(root, "src/core/ports")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(10);
    const bare: string[] = [];
    for (const f of files) {
      for (const [iface, members] of Object.entries(interfaceMembers(f))) {
        for (const m of members) if (m === "spawn" || m === "send") bare.push(`${f}:${iface}.${m}`);
      }
    }
    expect(bare).toEqual([]);
  });
});

/**
 * Приведения типов в двойнике — по конструкции, не по списку имён (QA-T091-04): нарушение — любое `x as T`, где T не `const`,
 * и любое `<T>x`. Типы SDK двойник проверяет через `satisfies`, а не через приведения.
 */
export function findBypassCasts(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true);
  const offenders: string[] = [];
  const line = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isAsExpression(node)) {
      const isConst = ts.isTypeReferenceNode(node.type) && node.type.typeName.getText(source) === "const";
      if (!isConst) offenders.push(`${line(node)}: as ${node.type.getText(source)}`);
    }
    if (ts.isTypeAssertionExpression(node)) offenders.push(`${line(node)}: <${node.type.getText(source)}>`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return offenders;
}

describe("fake-bb never bypasses the SDK types (F-21, F-34, ADR-0004 §2а.6 п.1)", () => {
  const text = readFileSync(resolve(root, "tests/support/fake-bb.ts"), "utf8");

  it("the guard catches every bypass form and lets `as const` through", () => {
    expect(findBypassCasts("t.ts", "const a = x as unknown as T;")).toEqual(["1: as T", "1: as unknown"]);
    expect(findBypassCasts("t.ts", "const a = x as any;")).toEqual(["1: as any"]);
    expect(findBypassCasts("t.ts", "const a = <ThreadResponse>x;")).toEqual(["1: <ThreadResponse>"]);
    expect(findBypassCasts("t.ts", "const a = x as ThreadResponse;")).toEqual(["1: as ThreadResponse"]);
    expect(findBypassCasts("t.ts", 'const a = x as Awaited<ReturnType<T["stop"]>>;')).toHaveLength(1);
    expect(findBypassCasts("t.ts", 'const a = { k: "v" as const };')).toEqual([]);
    for (const cast of ["x as never", "x as PluginBbSdk", 'x as Threads', "x as QueueRow[]", 'x as Parameters<T["send"]>[0]', 'x as Pick<T, "a">', "x as { a?: string }", "x as string"]) {
      expect(findBypassCasts("t.ts", `const a = ${cast};`), cast).toHaveLength(1);
    }
    expect(findBypassCasts("t.ts", "const a = <Threads>x;")).toEqual(["1: <Threads>"]);
    expect(findBypassCasts("t.ts", 'const a = { b: 1 } satisfies Pick<T, "b">;')).toEqual([]);
  });

  it("the double has no `as unknown`, `as any`, `<T>x` and no cast of a whole SDK object", () => {
    expect(findBypassCasts("fake-bb.ts", text)).toEqual([]);
  });

  it("every ASSUMPTION mark points to the live check P3C-07 on the same line", () => {
    const marks = text.split("\n").filter((l) => l.includes("ASSUMPTION"));
    expect(marks.length).toBeGreaterThan(10);
    expect(marks.filter((l) => !l.includes("P3C-07"))).toEqual([]);
  });
});

describe("AbortSignalLike is satisfied by the real AbortSignal", () => {
  it("compiles and carries the minimal surface", () => {
    const signal: AbortSignalLike = new AbortController().signal;
    const options: CallOptions = { signal, timeoutMs: 10 };
    expect(options.signal?.aborted).toBe(false);
  });
});

/**
 * Утечки тестовых средств в продукт. (1) Двойник хоста fake-bb не упоминается нигде в src/ и в точках входа
 * (ни в коде, ни в тестах ядра: он нужен адаптерным тестам вне src). (2) Не-тестовый файл не импортирует ничего
 * из tests/ (по импортам, а не по подстроке: комментарий не считается; тесты ядра по правилу теста границ
 * вправе пользоваться tests/support, например sqlite-port.ts).
 */
/** Признак тестового файла — тот же, что в тесте границ (arch-fixtures: /\.test\.tsx?$/); совпадение проверяется ниже. */
const TEST_FILE = /\.test\.tsx?$/;

export function findTestToolLeaks(tree: Record<string, string>): string[] {
  const leaks: string[] = [];
  for (const [path, text] of Object.entries(tree)) {
    // ADR-0007 (правило N-1): тест внутри src вправе пользоваться помощниками tests/support, в том числе fake-bb.
    if (TEST_FILE.test(path)) continue;
    if (/fake-bb/.test(text)) leaks.push(`${path}: mentions fake-bb`);
    for (const { specifier } of importSpecifiers(path, text)) {
      if (/(^|\/)tests\//.test(specifier)) leaks.push(`${path}: product code imports "${specifier}"`);
    }
  }
  return leaks.sort();
}

describe("the leak guard and the boundary test agree on what a test file is (QA-T091-05)", () => {
  const names = ["a.test.ts", "a.test.tsx", "a.test.mts", "a.test.cts", "a.test.js", "a.test.jsx", "a.test.mjs", "a.test.cjs", "a.spec.ts", "atest.ts", "a.test.ts.bak", "test.ts"];
  it.each(names)("%s", (name) => {
    const path = `src/core/domain/${name}`;
    const importsSupport = checkTree({ [path]: 'import { s } from "../../../tests/support/sqlite-port.ts";\nexport const x = s;' });
    const boundaryTreatsAsTest = importsSupport.length === 0; // any verdict (test-import, file-type) means "not a test file the boundary accepts"
    expect(TEST_FILE.test(path), name).toBe(boundaryTreatsAsTest);
  });
});

describe("fake-bb is a test tool, not part of the product", () => {
  it("the guard: a product file that imports fake-bb or tests/ is a leak; a storage test using tests/support is not (D-A1)", () => {
    const tree: Record<string, string> = {
      "src/core/storage/migrate.test.ts": 'import { createTestStorage } from "../../../tests/support/sqlite-port.ts";\nexport const m = createTestStorage;',
      "src/core/storage/sql-port.ts": "// боевая реализация — адаптер, тестовая — tests/support/sqlite-port.ts.\nexport interface SqlPort { x: 1 }",
      "src/adapters/bb/leak.ts": 'import { createFakeBb } from "../../../tests/support/fake-bb.ts";\nexport const l = createFakeBb;',
      "src/adapters/bb/leak2.ts": 'import { createTestStorage } from "../../../tests/support/sqlite-port.ts";\nexport const l = createTestStorage;',
      "src/core/domain/uses-fake.test.ts": 'import { createFakeBb } from "../../../tests/support/fake-bb.ts";\nexport const l = createFakeBb;',
      "src/adapters/bb/threads.test.ts": 'import { createFakeBb } from "../../../tests/support/fake-bb.ts";\nexport const t = createFakeBb;',
    };
    expect(findTestToolLeaks(tree)).toEqual([
      'src/adapters/bb/leak.ts: mentions fake-bb',
      'src/adapters/bb/leak.ts: product code imports "../../../tests/support/fake-bb.ts"',
      'src/adapters/bb/leak2.ts: product code imports "../../../tests/support/sqlite-port.ts"',
    ].sort());
    const clean = { "src/core/storage/migrate.test.ts": tree["src/core/storage/migrate.test.ts"] ?? "", "src/core/storage/sql-port.ts": tree["src/core/storage/sql-port.ts"] ?? "" };
    expect(findTestToolLeaks(clean)).toEqual([]);
    expect(findTestToolLeaks({ "src/adapters/bb/x.test.ts": tree["src/adapters/bb/threads.test.ts"] ?? "" })).toEqual([]);
    expect(findTestToolLeaks({ "server.ts": 'import { createFakeBb } from "./tests/support/fake-bb.ts";\\nexport default createFakeBb;' })).toEqual([
      "server.ts: mentions fake-bb",
      'server.ts: product code imports "./tests/support/fake-bb.ts"',
    ]);
  });
  it("the real src/ tree and both entry points have no leak", () => {
    const tree = loadTree(root);
    for (const entry of ["server.ts", "app.tsx", "host.ts"]) if (existsSync(resolve(root, entry))) tree[entry] = readFileSync(resolve(root, entry), "utf8");
    expect(findTestToolLeaks(tree)).toEqual([]);
  });
  it("states in its header that it is a host double", () => {
    expect(readFileSync(resolve(root, "tests/support/fake-bb.ts"), "utf8").split("\n")[0]).toBe(
      "// Тестовый двойник ХОСТА BB (`bb.sdk.*`, `bb.events`), а не интеграция с BB (P3C-01).",
    );
  });
});
