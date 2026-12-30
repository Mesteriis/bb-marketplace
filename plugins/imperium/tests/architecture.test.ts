// C-BND-1: layer boundaries (ADR-0007) and the core module graph (ADR-0001).
//
// CONTRACT: this test is never weakened to let an import pass. A violation is
// fixed with a port in src/core and an adapter in src/adapters/bb. A new module,
// a new edge or a new allowed package changes the ADR first, then the literals
// pinned below (GRAPH, the package lists, the file lists) and the scanner in
// tests/support/arch-fixtures.ts. A diff that loosens a rule, removes an
// expectation or edits a pinned literal without a matching ADR change is
// rejected in review.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import {
  CHILD_PROCESS_FILES,
  CHILD_PROCESS_SPECIFIERS,
  HOST_DRIVER_METHODS,
  HOST_METHODS,
  HOST_OTHER_MUTATING_METHODS,
  HOST_PENDING_CLASSIFICATION,
  HOST_READ_METHODS,
  HOST_SINGLE_FILE_READS,
  HOST_UNNAMED_READ_METHODS,
  HOST_THREADS_FILES,
  CORE_PACKAGES,
  MODULE_GRAPH,
  NON_CODE_FILE_TYPES,
  FORBIDDEN_PROPERTIES,
  GLOBAL_OBJECTS,
  OS_JUNK_FILES,
  PORT_METHODS,
  ROOT_FILES,
  SOURCE_EXTENSIONS,
  SQLITE_DRIVERS,
  TEST_SUPPORT_DIR,
  TEST_TOOL_PACKAGES,
  THREADS_PORT_FILE,
  THREADS_PORT_TEST_FILE,
  UI_CORE_MODULES,
  UI_PACKAGES,
  UI_SCOPED_PACKAGES,
  WASM_ARTIFACT_PATHS,
  WASM_LOADER_FILES,
  checkTree,
  graphCycle,
  importSpecifiers,
  loadTree,
  type Tree,
} from "./support/arch-fixtures.ts";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** ADR-0001, machine-readable form, copied by hand. */
const GRAPH = {
  domain: [],
  i18n: [],
  ports: ["domain"],
  storage: ["domain", "ports"],
  application: ["domain", "i18n", "ports", "storage"],
  organization: ["domain", "i18n", "ports", "storage"],
  capabilities: ["domain", "i18n", "ports", "storage", "organization"],
  mcp: ["domain", "i18n", "ports", "storage", "capabilities"],
  planning: ["domain", "i18n", "ports", "storage"],
  context: ["domain", "i18n", "ports", "storage"],
  quality: ["domain", "i18n", "ports", "storage"],
  orchestration: ["domain", "i18n", "ports", "storage", "organization", "capabilities", "context"],
  federation: ["domain", "i18n", "ports", "storage"],
  supervision: ["domain", "i18n", "ports", "storage", "orchestration"],
  observability: ["domain", "i18n", "ports", "storage"],
  upstreams: ["domain", "i18n", "ports", "storage"],
  retention: ["domain", "ports", "storage", "context", "quality"],
} as const;

const one = (path: string, source: string): Tree => ({ [path]: source });

describe("pinned literals (ADR-0001, ADR-0007)", () => {
  it("module graph equals the ADR-0001 table", () => {
    expect(MODULE_GRAPH).toEqual(GRAPH);
  });
  it("is acyclic, and a synthetic cycle is found", () => {
    expect(graphCycle(MODULE_GRAPH)).toBeNull();
    expect(graphCycle({ a: ["b"], b: ["c"], c: ["a"] })).toEqual(["a", "b", "c", "a"]);
  });
  it("package and file allowlists are exactly these", () => {
    expect(CORE_PACKAGES).toEqual(["zod"]);
    expect(UI_PACKAGES).toEqual(["react", "@/components", "@/lib", "@/hooks"]);
    expect(UI_SCOPED_PACKAGES).toEqual({ "@noble/hashes": "src/ui/owner", "@noble/curves": "src/ui/owner" });
    expect(UI_CORE_MODULES).toEqual(["domain", "application", "i18n"]);
    expect(SQLITE_DRIVERS).toEqual(["better-sqlite3", "node:sqlite", "sqlite3", "bun:sqlite", "sql.js"]);
    expect(CHILD_PROCESS_FILES).toEqual(["src/adapters/bb/mcp-stdio.ts"]);
    expect(THREADS_PORT_FILE).toBe("src/adapters/bb/threads.ts");
    expect(TEST_TOOL_PACKAGES).toEqual(["vitest", "fast-check"]);
    expect(CHILD_PROCESS_SPECIFIERS).toEqual(["child_process", "node:child_process"]);
    expect(THREADS_PORT_TEST_FILE).toBe("src/adapters/bb/threads.test.ts");
    expect(TEST_SUPPORT_DIR).toBe("tests/support");
    expect(ROOT_FILES).toEqual(["server.ts", "app.tsx"]);
    expect(SOURCE_EXTENSIONS).toEqual([".ts", ".tsx"]);
    expect(NON_CODE_FILE_TYPES).toEqual([".json", ".css", ".svg", ".gitkeep"]);
    expect(OS_JUNK_FILES).toEqual([".DS_Store"]);
    expect(PORT_METHODS).toEqual(["spawnThread", "sendToThread", "stopThread", "archiveThread", "sendToNode"]);
    expect(HOST_METHODS).toEqual(["spawn", "send", "stop", "archive"]);
    expect(HOST_THREADS_FILES).toEqual(["src/adapters/bb/threads.ts", "src/adapters/bb/threads.test.ts"]);
  });
});

describe("import scanner (syntax tree)", () => {
  it("finds static, side-effect, dynamic, re-export, require and import-type forms", () => {
    const source = [
      'import { a } from "pkg-a";',
      "import type { B } from './b.ts';",
      'export * from "pkg-c";',
      'import "pkg-d";',
      'const e = await import ("pkg-e");',
      'const f = require ("pkg-f");',
      'export type { G } from "pkg-g";',
      'import { type H, type I } from "pkg-h";',
      'import { type J, K } from "pkg-j";',
      'import fs = require("pkg-l");',
      'type M = import("pkg-m").M;',
    ].join("\n");
    expect(importSpecifiers("x.ts", source)).toEqual([
      { specifier: "pkg-a", typeOnly: false },
      { specifier: "./b.ts", typeOnly: true },
      { specifier: "pkg-c", typeOnly: false },
      { specifier: "pkg-d", typeOnly: false },
      { specifier: "pkg-e", typeOnly: false },
      { specifier: "pkg-f", typeOnly: false },
      { specifier: "pkg-g", typeOnly: true },
      { specifier: "pkg-h", typeOnly: true },
      { specifier: "pkg-j", typeOnly: false },
      { specifier: "pkg-l", typeOnly: false },
      { specifier: "pkg-m", typeOnly: true },
    ]);
  });
  it("ignores specifiers in comments and strings", () => {
    const source = ['// import x from "commented-line";', '/* import y from "commented-block"; */', 'const s = "import z from \\"in-string\\"";', 'import z from "real";'].join("\n");
    expect(importSpecifiers("x.ts", source)).toEqual([{ specifier: "real", typeOnly: false }]);
  });
});

describe("(1)-(7) rules of the card, on fixture trees", () => {
  it("(1) domain -> orchestration", () => {
    expect(checkTree(one("src/core/domain/a.ts", 'import { b } from "../orchestration/b";\nexport const a = b;'))).toEqual([
      "src/core/domain/a.ts: module-graph: domain -> orchestration",
    ]);
  });
  it("(2) @get-bb/plugin-sdk in core", () => {
    expect(checkTree(one("src/core/orchestration/x.ts", 'import { d } from "@get-bb/plugin-sdk";\nexport const x = d;'))).toEqual([
      'src/core/orchestration/x.ts: layer: "@get-bb/plugin-sdk" is not allowed in src/core',
    ]);
  });
  it("(3) node:fs in core and ui", () => {
    const tree: Tree = {
      "src/core/storage/f.ts": 'import { r } from "node:fs";\nexport const f = r;',
      "src/ui/g.tsx": 'import { r } from "node:fs";\nexport const g = r;',
    };
    expect(checkTree(tree)).toEqual([
      'src/core/storage/f.ts: layer: "node:fs" is not allowed in src/core',
      'src/ui/g.tsx: layer: "node:fs" is not allowed in src/ui',
    ]);
  });
  it("(4) ui -> adapters, by relative and by root path; ui -> core beyond domain, application, i18n", () => {
    const tree: Tree = {
      "src/ui/y.tsx": 'import { z } from "../adapters/bb/z";\nexport const y = z;',
      "src/ui/w.tsx": 'import { z } from "src/adapters/bb/z";\nexport const w = z;',
      "src/ui/q.tsx": 'import { z } from "../core/orchestration/queue";\nexport const q = z;',
      "src/ui/r.tsx": 'import { z } from "../core/storage/repo";\nexport const r = z;',
      "src/ui/ok.tsx": 'import { k } from "../core/i18n/keys";\nimport { d } from "../core/domain/ids";\nimport { a } from "../core/application/rpc";\nexport const ok = [k, d, a];',
    };
    expect(checkTree(tree)).toEqual([
      'src/ui/q.tsx: layer: "../core/orchestration/queue" is not allowed in src/ui',
      'src/ui/r.tsx: layer: "../core/storage/repo" is not allowed in src/ui',
      'src/ui/w.tsx: layer: "src/adapters/bb/z" is not allowed in src/ui',
      'src/ui/y.tsx: layer: "../adapters/bb/z" is not allowed in src/ui',
    ]);
  });
  it("(4a) primitives of the owner key: allowed only inside src/ui/owner (D854)", () => {
    const use = 'import { sha256 } from "@noble/hashes/sha2";\nimport { ed25519 } from "@noble/curves/ed25519";\nexport const x = [sha256, ed25519];';
    expect(checkTree({ "src/ui/owner/crypto.ts": use, "src/ui/owner/deep/more.ts": use })).toEqual([]);
    for (const file of ["src/ui/shell/x.tsx", "src/ui/ownership/x.ts", "src/ui/owner.ts", "src/core/application/x.ts"]) {
      expect(checkTree(one(file, use)), file).toEqual([
        `${file}: layer: "@noble/curves/ed25519" is not allowed in ${file.startsWith("src/ui") ? "src/ui" : "src/core"}`,
        `${file}: layer: "@noble/hashes/sha2" is not allowed in ${file.startsWith("src/ui") ? "src/ui" : "src/core"}`,
      ]);
    }
    expect(checkTree(one("src/ui/owner/x.ts", 'import { z } from "zod";\nexport const x = z;'))).toEqual([
      'src/ui/owner/x.ts: layer: "zod" is not allowed in src/ui',
    ]);
  });
  it("(5) SQLite drivers: value import anywhere in src, `import type` only in adapters, tests/support free", () => {
    const tree: Tree = {
      "src/adapters/bb/db.ts": 'import Database from "better-sqlite3";\nexport const d = Database;',
      "src/adapters/bb/n.ts": 'import { DatabaseSync } from "node:sqlite";\nexport const n = DatabaseSync;',
      "src/core/storage/c.ts": 'import Database from "better-sqlite3";\nexport const c = Database;',
      "src/core/storage/t.ts": 'import type Database from "better-sqlite3";\nexport type T = Database;',
      "src/adapters/bb/types.ts": 'import type Database from "better-sqlite3";\nimport { type D } from "node:sqlite";\nexport type X = [Database, D];',
      "src/adapters/bb/mixed.ts": 'import { type A, B } from "better-sqlite3";\nexport const m = [B];\nexport type M = A;',
      "tests/support/sqlite-port.ts": 'import Database from "better-sqlite3";\nexport const p = Database;',
    };
    const msg = (f: string, s: string) => `${f}: sqlite-driver: "${s}" may not be opened by plugin code; use bb.storage.database()`;
    expect(checkTree(tree)).toEqual([
      msg("src/adapters/bb/db.ts", "better-sqlite3"),
      msg("src/adapters/bb/mixed.ts", "better-sqlite3"),
      msg("src/adapters/bb/n.ts", "node:sqlite"),
      msg("src/core/storage/c.ts", "better-sqlite3"),
      msg("src/core/storage/t.ts", "better-sqlite3"),
    ]);
  });
  it("(6) port methods: only orchestration and threads.test.ts may call them", () => {
    const call = "export const s = (t: any) => t.spawnThread({});";
    const tree: Tree = {
      "src/core/planning/s.ts": call,
      "src/adapters/bb/cli/c.ts": call,
      "src/adapters/bb/threads.ts": call,
      "src/adapters/bb/threads-helper.ts": call,
      "src/ui/s.tsx": call,
      "src/core/orchestration/ok.ts": call + "\nexport const q = (t: any) => [t.sendToThread({}), t.sendToNode({})];",
      "src/core/orchestration/deep/ok.ts": call,
      "src/adapters/bb/threads.test.ts": call,
    };
    const m = (f: string) => `${f}: single-driver: spawnThread( outside src/core/orchestration; only src/adapters/bb/threads.test.ts is exempt`;
    expect(checkTree(tree)).toEqual([
      m("src/adapters/bb/cli/c.ts"),
      m("src/adapters/bb/threads-helper.ts"),
      m("src/adapters/bb/threads.ts"),
      m("src/core/planning/s.ts"),
      m("src/ui/s.tsx"),
    ]);
  });
  it("(6) stopThread and archiveThread: only orchestration and threads.test.ts may call them (P3A-02d)", () => {
    for (const method of ["stopThread", "archiveThread"]) {
      const call = `export const s = (t: any) => t.${method}({ threadId: "x" });`;
      const tree: Tree = {
        "src/core/planning/s.ts": call,
        "src/core/federation/f.ts": call,
        "src/adapters/bb/cli/c.ts": call,
        "src/core/orchestration/o.ts": call,
        "src/adapters/bb/threads.test.ts": call,
      };
      const m = (f: string) => `${f}: single-driver: ${method}( outside src/core/orchestration; only src/adapters/bb/threads.test.ts is exempt`;
      expect(checkTree(tree), method).toEqual([m("src/adapters/bb/cli/c.ts"), m("src/core/federation/f.ts"), m("src/core/planning/s.ts")]);
    }
  });
  it("(6) stopThread and archiveThread: every indirect form is caught outside orchestration, allowed inside (P3A-02d)", () => {
    const forms = (m: string): Record<string, string> => ({
      alias: `export const a = (t: any) => { const f = t.${m}; return f({}); };`,
      call: `export const a = (t: any) => t.${m}.call(t, {});`,
      apply: `export const a = (t: any) => t.${m}.apply(t, [{}]);`,
      bind: `export const a = (t: any) => t.${m}.bind(t)();`,
      key: `export const a = (t: any) => t["${m}"]({});`,
      destructure: `export const a = (t: any) => { const { ${m} } = t; return ${m}({}); };`,
    });
    for (const method of ["stopThread", "archiveThread"]) {
      for (const [name, source] of Object.entries(forms(method))) {
        for (const dir of ["src/core/planning", "src/core/federation", "src/adapters/bb/cli"]) {
          const file = `${dir}/${name}.ts`;
          expect(checkTree(one(file, source)), `${method} ${dir} ${name}`).toEqual([
            `${file}: single-driver: ${method}( outside src/core/orchestration; only src/adapters/bb/threads.test.ts is exempt`,
          ]);
        }
        expect(checkTree(one(`src/core/orchestration/${name}.ts`, source)), `${method} orchestration ${name}`).toEqual([]);
        expect(checkTree(one("src/adapters/bb/threads.test.ts", source)), `${method} threads.test ${name}`).toEqual([]);
      }
    }
  });
  it("(6) stopThread and archiveThread: an implementation in threads.ts is a declaration, not a call (P3A-02d)", () => {
    const impl = [
      "export const port = {",
      "  stopThread(r: unknown) { return r; },",
      "  archiveThread(r: unknown) { return r; },",
      "};",
      "export class C { stopThread(r: unknown) { return r; } archiveThread(r: unknown) { return r; } }",
    ].join("\n");
    expect(checkTree(one("src/adapters/bb/threads.ts", impl))).toEqual([]);
  });
  it("(6) host chain …threads.spawn|send: only the two literal files, in every zone", () => {
    const host = "export const s = (bb: any) => bb.sdk.threads.spawn({});";
    const tree: Tree = {
      "src/core/planning/s.ts": host,
      "src/core/orchestration/o.ts": host,
      "src/adapters/bb/cli/c.ts": host,
      "src/adapters/bb/threads-helper.ts": host,
      "src/adapters/bb/threads/t.ts": host,
      "src/adapters/bb/threads.tsx": host,
      "src/adapters/bb/other/threads.ts": host,
      "src/ui/s.tsx": host,
      "src/adapters/bb/threads.ts": host + "\nexport const q = (bb: any) => bb.sdk.threads.send({});",
      "src/adapters/bb/threads.test.ts": host,
    };
    const m = (f: string) => `${f}: single-driver: threads.spawn( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`;
    expect(checkTree(tree)).toEqual(
      ["src/adapters/bb/cli/c.ts", "src/adapters/bb/other/threads.ts", "src/adapters/bb/threads-helper.ts", "src/adapters/bb/threads.tsx", "src/adapters/bb/threads/t.ts", "src/core/orchestration/o.ts", "src/core/planning/s.ts", "src/ui/s.tsx"].map(m),
    );
  });
  it("(6) host chain …threads.stop|archive: only the two literal files, in every zone (P3A-02e)", () => {
    for (const method of ["stop", "archive"]) {
      const host = `export const s = (bb: any) => bb.sdk.threads.${method}({ threadId: "x" });`;
      const tree: Tree = {
        "src/core/planning/x.ts": host,
        "src/core/orchestration/o.ts": host,
        "src/core/federation/f.ts": host,
        "src/adapters/bb/cli/c.ts": host,
        "src/adapters/bb/threads-helper.ts": host,
        "src/ui/s.tsx": host,
        "src/adapters/bb/threads.ts": host,
        "src/adapters/bb/threads.test.ts": host,
      };
      const m = (f: string) => `${f}: single-driver: threads.${method}( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`;
      expect(checkTree(tree), method).toEqual(
        ["src/adapters/bb/cli/c.ts", "src/adapters/bb/threads-helper.ts", "src/core/federation/f.ts", "src/core/orchestration/o.ts", "src/core/planning/x.ts", "src/ui/s.tsx"].map(m),
      );
    }
  });
  it("(6) a chain with a `threads` segment and no `sdk` is a violation for any receiver (P3A-02f, ADR-0007 §3.4 (ii))", () => {
    const m = (f: string, name: string) => `${f}: single-driver: threads.${name}( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`;
    expect(checkTree(one("src/core/orchestration/o.ts", "export const a = (deps: any) => deps.threads.stop({});"))).toEqual([
      m("src/core/orchestration/o.ts", "stop"),
    ]);
    expect(checkTree(one("src/ui/u.tsx", "export const a = (state: any) => state.threads.archive();"))).toEqual([m("src/ui/u.tsx", "archive")]);
    expect(checkTree(one("src/core/planning/p.ts", "export const a = (x: any) => x.y.threads.spawn({});"))).toEqual([m("src/core/planning/p.ts", "spawn")]);
    expect(checkTree(one("src/composition/c.ts", "export const a = (x: any) => x.threads.send({});"))).toEqual([m("src/composition/c.ts", "send")]);
    // Same chains inside the two literal files are allowed.
    const call = "export const a = (deps: any) => deps.threads.stop({});";
    expect(checkTree({ "src/adapters/bb/threads.ts": call, "src/adapters/bb/threads.test.ts": call })).toEqual([]);
    // Not host methods, or no `threads` segment: no violation.
    expect(checkTree(one("src/core/orchestration/o.ts", "export const a = (deps: any) => deps.threads.get({});"))).toEqual([]);
    expect(checkTree(one("src/ui/u.tsx", "export const a = (timer: any) => timer.stop();"))).toEqual([]);
    expect(checkTree(one("src/core/planning/z.ts", "export const a = (zip: any) => zip.archive();"))).toEqual([]);
  });
  it("(6) host stop|archive: every indirect form is caught outside the two files, allowed inside (P3A-02e)", () => {
    const forms: Record<string, string> = {
      element: 'bb.sdk.threads["M"]({})',
      "key-const": '{ const k = "M"; return bb.sdk.threads[k]({}); }',
      call: "bb.sdk.threads.M.call(null, {})",
      apply: "bb.sdk.threads.M.apply(null, [{}])",
      bind: "bb.sdk.threads.M.bind(null)()",
      alias: "{ const f = bb.sdk.threads.M; return f; }",
      destructure: "{ const { M } = bb.sdk.threads; return M; }",
      optional: "bb?.sdk?.threads?.M?.({})",
      reflect: "Reflect.apply(bb.sdk.threads.M, null, [])",
    };
    for (const method of ["stop", "archive"]) {
      for (const [name, body] of Object.entries(forms)) {
        const source = `export const a = (bb: any) => ${body.startsWith("{") ? `(() => ${body})()` : body};`.replaceAll("M", method);
        for (const dir of ["src/core/planning", "src/adapters/bb/cli"]) {
          const file = `${dir}/${method}-${name}.ts`;
          expect(checkTree(one(file, source)), `${dir} ${method} ${name}`).toEqual([
            `${file}: single-driver: threads.${method}( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
          ]);
        }
        for (const file of HOST_THREADS_FILES) expect(checkTree(one(file, source)), `${file} ${method} ${name}`).toEqual([]);
      }
    }
  });
  it("(6) an unrelated .stop() or .archive() is not touched (P3A-02e)", () => {
    const tree: Tree = {
      "src/core/planning/t.ts": "export const a = (timer: any, zip: any) => [timer.stop(), zip.archive(), timer?.stop?.(), zip['archive']({})];",
      "src/adapters/bb/cli/c.ts": "export const a = (server: any, job: any) => { const { stop } = server; return [stop, job.archive.call(job)]; };",
      "src/core/federation/f.ts": "export const a = (deps: any) => deps.stop({});",
    };
    expect(checkTree(tree)).toEqual([]);
  });
  it("(6) unrelated send/spawn calls are not touched", () => {
    const tree: Tree = {
      "src/adapters/bb/ws.ts": "export const a = (socket: any) => socket.send({});",
      "src/adapters/bb/mcp-host-entry.ts": "export const a = (transport: any) => transport.send({});",
      "src/core/federation/f.ts": "export const a = (p: any) => [p.send({}), p.spawn({})];",
      "src/core/planning/o.ts": "const send = 1;\nexport const o = { send };\nexport const t = (x: any) => x?.send?.(1);",
    };
    expect(checkTree(tree)).toEqual([]);
  });  it("(6) every indirect form of a port method or of the host chain is caught", () => {
    const forms: Record<string, [string, string]> = {
      optional: ["export const a = (t: any) => t?.spawnThread?.({});", "spawnThread"],
      element: ['export const a = (t: any) => t["sendToThread"]({});', "sendToThread"],
      template: ["export const a = (t: any) => t[`sendToNode`]({});", "sendToNode"],
      generic: ["export const a = (t: any) => t.spawnThread<number>({});", "spawnThread"],
      destructure: ["export const a = (t: any) => { const { spawnThread } = t; return spawnThread({}); };", "spawnThread"],
      rename: ["export const a = (t: any) => { const { sendToNode: go } = t; return go({}); };", "sendToNode"],
      param: ["export const a = ({ spawnThread }: any) => spawnThread({});", "spawnThread"],
      assign: ["let sendToThread: any;\nexport const a = (t: any) => { ({ sendToThread } = t); };", "sendToThread"],
      alias: ["export const a = (t: any) => { const f = t.spawnThread; return f({}); };", "spawnThread"],
      call: ["export const a = (t: any) => t.spawnThread.call(t, {});", "spawnThread"],
      apply: ["export const a = (t: any) => t.sendToNode.apply(t, [{}]);", "sendToNode"],
      bind: ["export const a = (t: any) => t.sendToThread.bind(t)();", "sendToThread"],
      reflect: ["export const a = (t: any) => Reflect.apply(t.spawnThread, t, []);", "spawnThread"],
      pass: ["export const a = (t: any) => run(t.sendToNode);", "sendToNode"],
      array: ["export const a = (t: any) => { const [s] = [t.spawnThread]; return s; };", "spawnThread"],
      "key-const": ['export const a = (t: any) => { const k = "sendToThread"; return t[k]({}); };', "sendToThread"],
      "key-concat": ['export const a = (t: any) => t["spawn" + "Thread"]({});', "spawnThread"],
      "new-expr": ["export const a = (t: any) => new t.spawnThread({});", "spawnThread"],
      "computed-binding": ['export const a = (t: any) => { const { ["sendToNode"]: s } = t; return s; };', "sendToNode"],
    };
    for (const [name, [source, method]] of Object.entries(forms)) {
      for (const dir of ["src/core/planning", "src/adapters/bb/cli"]) {
        const file = `${dir}/${name}.ts`;
        expect(checkTree(one(file, source)), `${dir} ${name}`).toEqual([
          `${file}: single-driver: ${method}( outside src/core/orchestration; only src/adapters/bb/threads.test.ts is exempt`,
        ]);
      }
    }
    const host: Record<string, [string, string]> = {
      call: ["export const a = (bb: any) => bb.sdk.threads.spawn.call(null, {});", "spawn"],
      alias: ["export const a = (bb: any) => { const f = bb.sdk.threads.send; return f; };", "send"],
      element: ['export const a = (bb: any) => bb.sdk.threads["spawn"]({});', "spawn"],
      key: ['export const a = (bb: any) => { const k = "send"; return bb.threads[k]({}); };', "send"],
      "key-unresolved": ["export const a = (bb: any, k: string) => bb.sdk.threads[k]({});", "computed"],
      "key-template": ["export const a = (bb: any, x: string) => bb.sdk.threads[`s${x}`]({});", "computed"],
      destructure: ["export const a = (bb: any) => { const { spawn } = bb.sdk.threads; return spawn; };", "spawn"],
      optional: ["export const a = (bb: any) => bb?.sdk?.threads?.send?.({});", "send"],
      reflect: ["export const a = (bb: any) => Reflect.apply(bb.sdk.threads.spawn, null, []);", "spawn"],
      "new-expr": ["export const a = (bb: any) => new bb.sdk.threads.spawn({});", "spawn"],
    };
    for (const [name, [source, method]] of Object.entries(host)) {
      for (const dir of ["src/core/planning", "src/adapters/bb/cli"]) {
        const file = `${dir}/${name}.ts`;
        expect(checkTree(one(file, source)), `${dir} ${name}`).toEqual([
          `${file}: single-driver: threads.${method}( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
        ]);
      }
    }
  });
  it("(6) an unresolvable index on an unrelated receiver is not a violation", () => {
    expect(checkTree(one("src/core/domain/ok.ts", "export const a = (xs: number[], i: number) => xs[i];"))).toEqual([]);
    expect(checkTree(one("src/core/domain/ok2.ts", "export const a = (t: any, k: string) => t[k];"))).toEqual([]);
  });
  it("(6) child_process.spawn is not the thread port, and child_process is confined to the listed file", () => {
    const tree: Tree = {
      "src/adapters/bb/mcp-stdio.ts": 'import * as cp from "node:child_process";\nimport { spawn } from "child_process";\nexport const a = [cp.spawn("x"), spawn("y")];',
      "src/adapters/bb/other.ts": 'import * as cp from "node:child_process";\nexport const a = cp.spawn("x");',
      "src/core/mcp/c.ts": 'import { spawn } from "node:child_process";\nexport const c = spawn;',
    };
    expect(checkTree(tree)).toEqual([
      'src/adapters/bb/other.ts: child-process: "node:child_process" is allowed only in src/adapters/bb/mcp-stdio.ts',
      'src/core/mcp/c.ts: child-process: "node:child_process" is allowed only in src/adapters/bb/mcp-stdio.ts',
      'src/core/mcp/c.ts: layer: "node:child_process" is not allowed in src/core',
    ]);
  });
  it("(7) federation -> orchestration", () => {
    expect(checkTree(one("src/core/federation/f.ts", 'import { q } from "../orchestration/queue";\nexport const f = q;'))).toEqual([
      "src/core/federation/f.ts: module-graph: federation -> orchestration",
    ]);
  });
  it("(8) unknown zone, and the composition layer", () => {
    const tree: Tree = {
      "src/foo/x.ts": 'import { r } from "node:fs";\nexport const x = r;',
      "src/adapters/other/y.ts": "export const y = 1;",
      "src/composition/ok.ts": 'import { d } from "../core/domain/ids";\nimport { a } from "../adapters/bb/threads";\nimport type { S } from "@get-bb/plugin-sdk";\nexport const ok = [d, a];\nexport type K = S;',
      "src/composition/ui.ts": 'import { r } from "../ui/root";\nexport const u = r;',
      "src/composition/if.ts": "export const i = (x: boolean) => { if (x) return 1; return 2; };",
      "src/composition/for.ts": "export const f = () => { for (const a of [1]) void a; };",
      "src/composition/while.ts": "export const w = () => { while (false) { /* */ } };",
      "src/composition/switch.ts": "export const s = (x: number) => { switch (x) { default: return 1; } };",
      "src/composition/try.ts": "export const t = () => { try { return 1; } catch { return 2; } };",
      "src/adapters/bb/to-composition.ts": 'import { ok } from "../../composition/ok";\nexport const c = ok;',
      "src/adapters/bb/to-ui.ts": 'import { r } from "../../ui/root";\nexport const c = r;',
      "src/core/domain/to-adapters.ts": 'import { r } from "../../adapters/bb/threads";\nexport const c = r;',
      "src/core/domain/to-ui.ts": 'import { r } from "../../ui/root";\nexport const c = r;',
      "src/core/domain/to-composition.ts": 'import { r } from "../../composition/ok";\nexport const c = r;',
    };
    expect(checkTree(tree)).toEqual([
      'src/adapters/bb/to-composition.ts: composition-import: "../../composition/ok" is imported only by server.ts',
      'src/adapters/bb/to-composition.ts: layer: "../../composition/ok" is not allowed in src/adapters/bb',
      'src/adapters/bb/to-ui.ts: layer: "../../ui/root" is not allowed in src/adapters/bb',
      "src/adapters/other/y.ts: layer: unknown zone",
      'src/composition/for.ts: composition: "for" statement is not allowed; registrations only',
      'src/composition/if.ts: composition: "if" statement is not allowed; registrations only',
      'src/composition/switch.ts: composition: "switch" statement is not allowed; registrations only',
      'src/composition/try.ts: composition: "try" statement is not allowed; registrations only',
      'src/composition/ui.ts: layer: "../ui/root" is not allowed in src/composition',
      'src/composition/while.ts: composition: "while" statement is not allowed; registrations only',
      "src/foo/x.ts: layer: unknown zone",
      'src/core/domain/to-adapters.ts: layer: "../../adapters/bb/threads" is not allowed in src/core',
      'src/core/domain/to-composition.ts: composition-import: "../../composition/ok" is imported only by server.ts',
      'src/core/domain/to-composition.ts: layer: "../../composition/ok" is not allowed in src/core',
      'src/core/domain/to-ui.ts: layer: "../../ui/root" is not allowed in src/core',
    ].sort());
  });
  it("positive: every edge of the pinned graph plus the permitted layer imports gives no violations", () => {
    const tree: Tree = {};
    for (const [from, targets] of Object.entries(GRAPH)) {
      tree[`src/core/${from}/self.ts`] = 'import { z } from "zod";\nexport const self = z;';
      for (const to of targets) tree[`src/core/${from}/to-${to}.ts`] = `import { v } from "../${to}/self";\nexport const x = v;`;
    }
    tree["src/ui/ok.tsx"] = 'import { useState } from "react";\nimport { B } from "@/components/button";\nimport { t } from "../core/domain/self";\nimport { u } from "./sib";\nexport const ok = [useState, B, t, u];';
    tree["src/adapters/bb/ok.ts"] = 'import { d } from "@get-bb/plugin-sdk";\nimport { r } from "node:fs";\nimport { z } from "../../core/storage/self";\nexport const ok = [d, r, z];';
    tree["src/core/orchestration/spawn.ts"] = "export const s = (t: any) => [t.spawnThread({}), t.sendToThread({}), t.sendToNode({})];";
    tree["src/core/domain/self.test.ts"] = 'import { it } from "vitest";\nimport fc from "fast-check";\nimport { self } from "./self";\nit("x", () => { void [fc, self]; });';
    expect(Object.keys(tree).length).toBeGreaterThan(40);
    expect(checkTree(tree)).toEqual([]);
  });
});

describe("hardening: bypasses found by QA and review", () => {
  const core = (name: string, source: string) => one(`src/core/domain/${name}.ts`, source);
  const layerNodeFs = (name: string) => [`src/core/domain/${name}.ts: layer: "node:fs" is not allowed in src/core`];
  const dynamic = (name: string) => [`src/core/domain/${name}.ts: dynamic-import: module specifier is not a string literal`];

  it("catches literal specifiers however they are written", () => {
    expect(checkTree(core("a", 'export const a = await import ("node:fs");'))).toEqual(layerNodeFs("a"));
    expect(checkTree(core("b", 'export const b = require ("node:fs");'))).toEqual(layerNodeFs("b"));
    expect(checkTree(core("c", "export const c = await import(`node:fs`);"))).toEqual(layerNodeFs("c"));
    expect(checkTree(core("d", 'export const d = require(`node:fs`);'))).toEqual(layerNodeFs("d"));
    expect(checkTree(core("e", 'import fs = require("node:fs");\nexport const e = fs;'))).toEqual(layerNodeFs("e"));
    expect(checkTree(core("f", 'import { "a-b" as c } from "node:fs";\nexport const f = c;'))).toEqual(layerNodeFs("f"));
    expect(checkTree(core("g", 'const s = "/*";\nimport fs from "node:fs";\nexport const g = [s, fs];'))).toEqual(layerNodeFs("g"));
    expect(checkTree(core("h", "export type H = import(\"node:fs\").Stats;"))).toEqual(layerNodeFs("h"));
    expect(checkTree(core("i", 'export const i = await import("zod", { with: { type: "json" } });'))).toEqual([]);
  });
  it("treats a computed specifier as a violation", () => {
    expect(checkTree(core("a", 'export const a = await import("node:" + "fs");'))).toEqual(dynamic("a"));
    expect(checkTree(core("b", "export const b = await import(p);"))).toEqual(dynamic("b"));
    expect(checkTree(core("c", "export const c = await import(`node:${n}`);"))).toEqual(dynamic("c"));
    expect(checkTree(core("d", "export const d = require(p);"))).toEqual(dynamic("d"));
    expect(checkTree(one("src/adapters/bb/e.ts", "export const e = await import(p);"))).toEqual([
      "src/adapters/bb/e.ts: dynamic-import: module specifier is not a string literal",
    ]);
  });
  it("catches host modules reached without an import", () => {
    expect(checkTree(core("a", 'export const a = process.getBuiltinModule("node:sqlite");'))).toEqual([
      'src/core/domain/a.ts: sqlite-driver: "node:sqlite" may not be opened by plugin code; use bb.storage.database()',
    ]);
    expect(checkTree(core("b", "export const b = process.getBuiltinModule('node:fs');"))).toEqual(layerNodeFs("b"));
    expect(checkTree(core("c", "export const c = process.getBuiltinModule(n);"))).toEqual(dynamic("c"));
    expect(checkTree(core("d", 'export const d = createRequire("/x")("node:fs");'))).toEqual([
      "src/core/domain/d.ts: dynamic-import: createRequire is not allowed",
    ]);
    expect(checkTree(one("src/adapters/bb/e.ts", 'export const e = createRequire("/x")("better-sqlite3");'))).toEqual([
      "src/adapters/bb/e.ts: dynamic-import: createRequire is not allowed",
    ]);
  });
  it("applies the rules to *.test.ts inside src, except the test tooling packages", () => {
    const tree: Tree = {
      "src/core/storage/x.test.ts": 'import { DatabaseSync } from "node:sqlite";\nexport const x = DatabaseSync;',
      "src/core/domain/evil.test.ts": 'import fs from "node:fs";\nexport const e = fs;',
      "src/core/domain/g.test.ts": 'import { b } from "../orchestration/b";\nexport const g = b;',
      "src/core/domain/s.test.ts": "export const s = (t: any) => t.spawnThread({});",
      "src/core/domain/p.test.ts": 'import { x } from "../../../../taskboard/x";\nexport const p = x;',
      "src/core/domain/ok.test.ts": 'import { it } from "vitest";\nimport fc from "fast-check";\nit("x", () => void fc);',
      "src/ui/ok.test.tsx": 'import { it } from "vitest";\nimport { useState } from "react";\nit("x", () => void useState);',
    };
    expect(checkTree(tree)).toEqual([
      'src/core/domain/evil.test.ts: layer: "node:fs" is not allowed in src/core',
      "src/core/domain/g.test.ts: module-graph: domain -> orchestration",
      'src/core/domain/p.test.ts: cross-plugin: "../../../../taskboard/x" leaves the plugin directory',
      "src/core/domain/s.test.ts: single-driver: spawnThread( outside src/core/orchestration; only src/adapters/bb/threads.test.ts is exempt",
      'src/core/storage/x.test.ts: sqlite-driver: "node:sqlite" may not be opened by plugin code; use bb.storage.database()',
    ]);
  });
  it("a code file of another extension is an unknown file type, never silently skipped", () => {
    const tree: Tree = {};
    for (const ext of ["mts", "cts", "js", "jsx", "mjs", "cjs"]) tree[`src/core/domain/x.${ext}`] = 'import fs from "node:fs";\nexport const f = fs;';
    expect(checkTree(tree)).toEqual(
      ["mts", "cts", "js", "jsx", "mjs", "cjs"].map((ext) => `src/core/domain/x.${ext}: file-type: unknown file type`).sort(),
    );
  });  it("(A-10) catches cross-plugin imports by absolute path, file URL, package name and plugins/ path", () => {
    const specs = ["/Users/x/plugins/taskboard/src/a", "file:///Users/x/plugins/taskboard/a", "bb-plugin-taskboard", "plugins/taskboard/src/a", "../../../../taskboard/src/a"];
    const tree: Tree = {};
    specs.forEach((spec, i) => (tree[`src/adapters/bb/p${i}.ts`] = `import { x } from "${spec}";\nexport const p = x;`));
    expect(checkTree(tree)).toEqual(
      specs.map((spec, i) => `src/adapters/bb/p${i}.ts: cross-plugin: "${spec}" leaves the plugin directory`),
    );
  });
  it("catches the surviving mutations of the first version", () => {
    const tree: Tree = {
      "src/ui/sdk.tsx": 'import { d } from "@get-bb/plugin-sdk";\nexport const s = d;',
      "src/core/domain/to-misc.ts": 'import { m } from "../misc/m";\nexport const t = m;',
      "src/core/quality/to-mcp.ts": 'import { m } from "../mcp/self";\nexport const q = m;',
      "src/core/planning/to-orchestration.ts": 'import { m } from "../orchestration/self";\nexport const p = m;',
    };
    expect(checkTree(tree)).toEqual([
      "src/core/domain/to-misc.ts: module-graph: unknown module misc",
      "src/core/planning/to-orchestration.ts: module-graph: planning -> orchestration",
      "src/core/quality/to-mcp.ts: module-graph: quality -> mcp",
      'src/ui/sdk.tsx: layer: "@get-bb/plugin-sdk" is not allowed in src/ui',
    ]);
  });
  it("a core module outside the table, and a core file outside any module, are violations", () => {
    expect(checkTree(one("src/core/misc/m.ts", "export const m = 1;"))).toEqual(["src/core/misc/m.ts: module-graph: unknown module misc"]);
    expect(checkTree(one("src/core/index.ts", "export const m = 1;"))).toEqual(["src/core/index.ts: module-graph: unknown module index"]);
  });
});

describe("P3A-02b: remaining review and QA findings", () => {
  const v = (file: string, rest: string) => `${file}: ${rest}`;
  const sd = (file: string, name: string) =>
    v(file, `single-driver: ${name}( outside src/core/orchestration; only src/adapters/bb/threads.test.ts is exempt`);
  const dyn = (file: string, what: string) => v(file, `dynamic-import: ${what} is not allowed`);

  it("N-1: a *.test.* file in src may import tests/support, production files may not", () => {
    const tree: Tree = {
      "src/core/storage/migrate.test.ts": 'import { p } from "../../../tests/support/sqlite-port";\nexport const t = p;',
      "src/core/orchestration/o.test.ts": 'import { f } from "../../../tests/support/fake-bb";\nexport const t = f;',
      "src/ui/x.test.tsx": 'import { f } from "../../tests/support/fake-bb";\nexport const t = f;',
      "src/core/storage/migrate.ts": 'import { p } from "../../../tests/support/sqlite-port";\nexport const t = p;',
      "src/adapters/bb/a.ts": 'import { p } from "../../../tests/support/sqlite-port";\nexport const t = p;',
      "src/core/storage/other.test.ts": 'import { p } from "../../../tests/live/x";\nexport const t = p;',
    };
    const msg = (f: string, s: string) => v(f, `test-import: "${s}" reaches tests/; only *.test.* files may import tests/support`);
    expect(checkTree(tree)).toEqual([
      msg("src/adapters/bb/a.ts", "../../../tests/support/sqlite-port"),
      msg("src/core/storage/migrate.ts", "../../../tests/support/sqlite-port"),
      msg("src/core/storage/other.test.ts", "../../../tests/live/x"),
    ].sort());
  });

  it("N-7: a production file may not import a test file", () => {
    const tree: Tree = {
      "src/core/domain/a.ts": 'import { h } from "./h.test";\nexport const a = h;',
      "src/core/domain/b.ts": 'import { h } from "./h.test.ts";\nexport const b = h;',
      "src/core/domain/h.test.ts": "export const h = 1;",
      "src/core/domain/c.test.ts": 'import { h } from "./h.test";\nexport const c = h;',
    };
    expect(checkTree(tree)).toEqual([
      'src/core/domain/a.ts: test-import: "./h.test" is a test file',
      'src/core/domain/b.ts: test-import: "./h.test.ts" is a test file',
    ]);
  });

  it("N-7: vi.mock, vi.importActual and friends are imports", () => {
    const body = (call: string) => `import { vi } from "vitest";\nexport const t = async () => ${call};`;
    const tree: Tree = {
      "src/core/storage/a.test.ts": body('vi.importActual("node:sqlite")'),
      "src/core/storage/b.test.ts": body('vi.mock("node:fs")'),
      "src/core/storage/c.test.ts": body('vi.doMock("../orchestration/q")'),
      "src/core/storage/d.test.ts": body('vi.importMock("node:fs")'),
      "src/core/storage/e.test.ts": body('vi.importActual<typeof import("node:fs")>("node:fs")'),
      "src/core/storage/f.test.ts": "" + body("vi.importActual(p)"),
      "src/core/storage/g.test.ts": body('vi.mock("./x")'),
    };
    expect(checkTree(tree)).toEqual([
      v("src/core/storage/a.test.ts", 'sqlite-driver: "node:sqlite" may not be opened by plugin code; use bb.storage.database()'),
      v("src/core/storage/b.test.ts", 'layer: "node:fs" is not allowed in src/core'),
      v("src/core/storage/c.test.ts", "module-graph: storage -> orchestration"),
      v("src/core/storage/d.test.ts", 'layer: "node:fs" is not allowed in src/core'),
      v("src/core/storage/e.test.ts", 'layer: "node:fs" is not allowed in src/core'),
      v("src/core/storage/f.test.ts", "dynamic-import: module specifier is not a string literal"),
    ]);
  });

  it("(g) vitest and fast-check only in *.test.* files (mutation N9)", () => {
    const tree: Tree = {
      "src/core/domain/a.ts": 'import { it } from "vitest";\nexport const a = it;',
      "src/core/domain/b.ts": 'import fc from "fast-check";\nexport const b = fc;',
      "src/ui/c.tsx": 'import { it } from "vitest/config";\nexport const c = it;',
      "src/adapters/bb/d.ts": 'import { it } from "vitest";\nexport const d = it;',
      "src/composition/e.ts": 'import { it } from "vitest";\nexport const e = it;',
      "src/adapters/bb/ok.test.ts": 'import { it } from "vitest";\nexport const ok = it;',
      "src/composition/ok.test.ts": 'import { it } from "vitest";\nexport const ok = it;',
    };
    const m = (f: string, s: string) => v(f, `layer: "${s}" is allowed only in *.test.* files`);
    expect(checkTree(tree)).toEqual([
      m("src/adapters/bb/d.ts", "vitest"),
      m("src/composition/e.ts", "vitest"),
      m("src/core/domain/a.ts", "vitest"),
      m("src/core/domain/b.ts", "fast-check"),
      m("src/ui/c.tsx", "vitest/config"),
    ]);
  });

  it("(a) eval, Function constructor, require as a value, module.require and friends are violations", () => {
    const cases: Record<string, [string, string | string[]]> = {
      "eval-call": ["export const a = eval(\"1\");", v("src/core/domain/eval-call.ts", "dynamic-code: eval is not allowed")],
      "eval-global": ['export const a = globalThis["eval"]("1");', v("src/core/domain/eval-global.ts", "dynamic-code: eval is not allowed")],
      "eval-prop": ['export const a = (globalThis as any).eval("1");', v("src/core/domain/eval-prop.ts", "dynamic-code: eval is not allowed")],
      "new-function": ['export const a = new Function("return 1");', v("src/core/domain/new-function.ts", "dynamic-code: Function constructor is not allowed")],
      "function-call": ['export const a = Function("return 1");', v("src/core/domain/function-call.ts", "dynamic-code: Function constructor is not allowed")],
      "require-alias": ['const r = require;\nexport const a = r("node:fs");', dyn("src/core/domain/require-alias.ts", "require as a value")],
      "require-arg": ["export const a = [1].map(require);", dyn("src/core/domain/require-arg.ts", "require as a value")],
      "require-resolve": ['export const a = require.resolve("node:fs");', dyn("src/core/domain/require-resolve.ts", "require as a value")],
      "module-require": ['export const a = module.require("node:fs");', dyn("src/core/domain/module-require.ts", "module.require")],
      "main-module": ['export const a = (process as any).mainModule.require("node:fs");', dyn("src/core/domain/main-module.ts", "process.mainModule")],
      "binding": ['export const a = (process as any).binding("fs");', dyn("src/core/domain/binding.ts", "process.binding")],
      "builtin-alias": ['const g = process.getBuiltinModule;\nexport const a = g("node:fs");', dyn("src/core/domain/builtin-alias.ts", "getBuiltinModule as a value")],
      "create-require-import": ['import { createRequire } from "node:module";\nexport const a = createRequire;', [dyn("src/core/domain/create-require-import.ts", "createRequire"), v("src/core/domain/create-require-import.ts", 'layer: "node:module" is not allowed in src/core')]],
      "meta-resolve": ['export const a = import.meta.resolve("node:fs");', dyn("src/core/domain/meta-resolve.ts", "import.meta.resolve")],
      "meta-glob": ['export const a = (import.meta as any).glob("../orchestration/*.ts");', dyn("src/core/domain/meta-glob.ts", "import.meta.glob")],
    };
    for (const [name, [source, expected]] of Object.entries(cases)) {
      expect(checkTree(one(`src/core/domain/${name}.ts`, source)), name).toEqual([expected].flat().sort());
    }
  });

  it("(a) the same constructs are violations in every zone, including adapters", () => {
    expect(checkTree(one("src/adapters/bb/e.ts", 'export const a = eval("1");'))).toEqual([v("src/adapters/bb/e.ts", "dynamic-code: eval is not allowed")]);
    expect(checkTree(one("src/ui/e.tsx", 'export const a = new Function("return 1");'))).toEqual([
      v("src/ui/e.tsx", "dynamic-code: Function constructor is not allowed"),
    ]);
    expect(checkTree(one("src/adapters/bb/e.test.ts", 'export const a = eval("1");'))).toEqual([v("src/adapters/bb/e.test.ts", "dynamic-code: eval is not allowed")]);
  });

  it("(a) legitimate uses of these names are not violations", () => {
    const source = [
      "export type Fn = Function;",
      "export interface Port { eval(code: string): void; require: number }",
      "export const o = { eval: 1, require: 2 };",
      '',
      'export const a = require("zod");',
    ].join("\n");
    expect(checkTree(one("src/core/domain/ok.ts", source))).toEqual([]);
  });

  it("(a) /// <reference path> is a violation", () => {
    const tree: Tree = {
      "src/core/domain/a.ts": '/// <reference path="../orchestration/q.ts" />\nexport const a = 1;',
      "src/ui/b.tsx": '/// <reference path="../adapters/bb/z.ts" />\nexport const b = 1;',
    };
    expect(checkTree(tree)).toEqual([
      v("src/core/domain/a.ts", 'reference-directive: /// <reference path="../orchestration/q.ts" /> is not allowed'),
      v("src/ui/b.tsx", 'reference-directive: /// <reference path="../adapters/bb/z.ts" /> is not allowed'),
    ]);
  });
  it("S1: only the host handle `….sdk.threads` may not be stored; a `threads` field of dependencies may", () => {
    const tree: Tree = {
      "src/core/orchestration/d.ts": "export const d = (deps: any) => { const { threads } = deps; return threads.spawnThread({}); };",
      "src/core/orchestration/e.ts": "export class E { constructor(private deps: any) {} run() { const t = this.deps.threads; return t.sendToThread({}); } }",
      "src/composition/c.ts": "export const c = (a: any) => { const { threads } = a; return threads; };",
      "src/core/planning/a.ts": "export const a = (bb: any) => { const t = bb.sdk.threads; return t; };",
      "src/adapters/bb/b.ts": "export const b = (bb: any) => { const { threads } = bb.sdk; return threads; };",
      "src/core/planning/c.ts": "export const c = (bb: any) => { const { sdk: { threads: t } } = bb; return t; };",
      "src/adapters/bb/d.ts": 'export const d = (bb: any) => { const t = bb.sdk["threads"]; return t; };',
      "src/adapters/bb/e.ts": "export const e = (bb: any) => { let t: unknown; t = bb.sdk.threads; return t; };",
      "src/adapters/bb/f.ts": "export const f = (bb: any) => bb.sdk.threads.list();",
      "src/adapters/bb/threads.ts": "export const t = (bb: any) => { const th = bb.sdk.threads; return th; };",
      "src/adapters/bb/threads.test.ts": "export const t = (bb: any) => { const th = bb.sdk.threads; return th; };",
    };
    const m = (f: string) => v(f, "single-driver: host threads handle is aliased outside src/adapters/bb/threads.ts");
    expect(checkTree(tree)).toEqual(
      ["src/adapters/bb/b.ts", "src/adapters/bb/d.ts", "src/adapters/bb/e.ts", "src/core/planning/a.ts", "src/core/planning/c.ts"].map(m),
    );
  });
  it("(c) only .ts, .tsx and the listed non-code file types may live in src", () => {
    const ok: Tree = {
      "src/ui/styles.css": "",
      "src/ui/logo.svg": "",
      "src/core/domain/data.json": "",
      "src/core/domain/.gitkeep": "",
      "src/core/domain/x.ts": "export const x = 1;",
      "src/ui/y.tsx": "export const y = 1;",
    };
    expect(checkTree(ok)).toEqual([]);
    const bad = ["x.mjs", "x.js", "x.jsx", "x.cjs", "x.mts", "x.cts", "x.node", "x.vue", "x.wasm", "x.md", ".DS_Store", "Makefile", "Y.TS", "z.PNG"];
    const tree: Tree = {};
    for (const name of bad) tree[`src/core/domain/${name}`] = 'import fs from "node:fs";';
    expect(checkTree(tree)).toEqual(bad.map((name) => v(`src/core/domain/${name}`, "file-type: unknown file type")).sort());
  });  it("(e) composition imports no node:* and no value import from @get-bb/*", () => {
    const tree: Tree = {
      "src/composition/a.ts": 'import { r } from "node:fs";\nexport const a = r;',
      "src/composition/b.ts": 'import { r } from "fs";\nexport const b = r;',
      "src/composition/c.ts": 'import { d } from "@get-bb/plugin-sdk";\nexport const c = d;',
      "src/composition/d.ts": 'import type { D } from "@get-bb/plugin-sdk";\nimport { z } from "zod";\nexport type K = D;\nexport const d = z;',
      "src/composition/e.ts": 'import { x } from "node:sqlite";\nexport const e = x;',
    };
    expect(checkTree(tree)).toEqual([
      v("src/composition/a.ts", 'layer: "node:fs" is not allowed in src/composition'),
      v("src/composition/b.ts", 'layer: "fs" is not allowed in src/composition'),
      v("src/composition/c.ts", 'layer: "@get-bb/plugin-sdk" is not allowed in src/composition'),
      v("src/composition/e.ts", 'sqlite-driver: "node:sqlite" may not be opened by plugin code; use bb.storage.database()'),
    ]);
  });

  it("N-8: server.ts and app.tsx are scanned", () => {
    const tree: Tree = {
      "server.ts": 'import type { B } from "@get-bb/plugin-sdk";\nimport { r } from "./src/composition/a.ts";\nexport type K = B;\nexport const s = [r];',
      "app.tsx": 'import { definePluginApp } from "@get-bb/plugin-sdk/app";\nimport { Root } from "./src/ui/root.tsx";\nexport default [definePluginApp, Root];',
      "tests/ignored.ts": 'import fs from "node:fs";\nexport const i = fs;',
    };
    expect(checkTree(tree)).toEqual([]);
    const bad: Tree = {
      "server.ts": 'import { x } from "node:sqlite";\nimport { o } from "./src/core/orchestration/q";\nimport { u } from "./src/ui/root";\nexport const s = [x, o, u];',
      "app.tsx": 'import { a } from "./src/adapters/bb/x";\nimport { c } from "./src/composition/y";\nimport { d } from "./src/core/domain/ids";\nexport const p = [a, c, d];',
    };
    expect(checkTree(bad)).toEqual([
      v("app.tsx", 'layer: "./src/adapters/bb/x" is not allowed in app.tsx'),
      v("app.tsx", 'layer: "./src/composition/y" is not allowed in app.tsx'),
      v("app.tsx", 'composition-import: "./src/composition/y" is imported only by server.ts'),
      v("server.ts", 'layer: "./src/core/orchestration/q" is not allowed in server.ts'),
      v("server.ts", 'layer: "./src/ui/root" is not allowed in server.ts'),
      v("server.ts", 'sqlite-driver: "node:sqlite" may not be opened by plugin code; use bb.storage.database()'),
    ].sort());
  });

  it("N-8: the host rules apply to the root files too", () => {
    const tree: Tree = {
      "server.ts": 'import { cp } from "node:child_process";\nexport const s = (t: any) => [cp, t.spawnThread({}), eval("1")];',
      "app.tsx": 'export const a = import(p);\nexport const b = import("../taskboard/x");',
    };
    expect(checkTree(tree)).toEqual([
      v("app.tsx", 'cross-plugin: "../taskboard/x" leaves the plugin directory'),
      v("app.tsx", "dynamic-import: module specifier is not a string literal"),
      v("server.ts", 'child-process: "node:child_process" is allowed only in src/adapters/bb/mcp-stdio.ts'),
      v("server.ts", 'layer: "node:child_process" is not allowed in server.ts'),
      v("server.ts", "dynamic-code: eval is not allowed"),
      sd("server.ts", "spawnThread"),
    ].sort());
  });

  it("N-8: loadTree reads the root files when present", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-root-"));
    try {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "server.ts"), "export {};");
      writeFileSync(join(root, "app.tsx"), "export {};");
      writeFileSync(join(root, "vitest.config.ts"), "export {};");
      expect(Object.keys(loadTree(root)).sort()).toEqual(["app.tsx", "server.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("ADR-0007 §3.9: the conditional expression is a mechanical composition violation", () => {
    expect(checkTree(one("src/composition/n.ts", "export const n = (x: boolean) => (x ? 1 : 2);"))).toEqual([
      v("src/composition/n.ts", 'composition: "?:" statement is not allowed; registrations only'),
    ]);
    expect(checkTree(one("src/composition/ok.ts", "export const n = [1].map((x) => x && 2);"))).toEqual([]);
  });

  it("ADR-0007 §3.12: all five SQLite drivers are forbidden as values", () => {
    const tree: Tree = {};
    for (const d of ["better-sqlite3", "node:sqlite", "sqlite3", "bun:sqlite", "sql.js"]) tree[`src/adapters/bb/${d.replace(/[:.]/g, "-")}.ts`] = `import x from "${d}";\nexport const a = x;`;
    expect(checkTree(tree)).toEqual(
      ["better-sqlite3", "node:sqlite", "sqlite3", "bun:sqlite", "sql.js"]
        .map((d) => v(`src/adapters/bb/${d.replace(/[:.]/g, "-")}.ts`, `sqlite-driver: "${d}" may not be opened by plugin code; use bb.storage.database()`))
        .sort(),
    );
  });

  it("ADR-0007 §3.6: string timers, computed Worker URL and globalThis[\"require\"]", () => {
    const cases: Record<string, [string, string]> = {
      timeout: ['export const a = setTimeout("x()", 1);', "dynamic-code: setTimeout with a string is not allowed"],
      interval: ['export const a = setInterval("x()", 1);', "dynamic-code: setInterval with a string is not allowed"],
      worker: ["export const a = new Worker(u);", "dynamic-code: Worker with a computed URL is not allowed"],
      "global-require": ['export const a = (globalThis as any)["require"]("node:fs");', "dynamic-import: require as a value is not allowed"],
    };
    for (const [name, [source, expected]] of Object.entries(cases)) {
      expect(checkTree(one(`src/core/domain/${name}.ts`, source)), name).toContain(`src/core/domain/${name}.ts: ${expected}`);
    }
    const ok = 'export const a = [new Worker("w.js"), new Worker(new URL("./w.js", import.meta.url)), setTimeout(() => 1, 1)];';
    expect(checkTree(one("src/ui/ok.tsx", ok))).toEqual([]);
  });

  it("legitimate code of P3A-03 and P3A-08 passes", () => {
    const tree: Tree = {
      "src/core/domain/ids.ts": 'import { z } from "zod";\nexport const Id = z.string().length(26);',
      "src/core/domain/ids.test.ts": 'import { describe, expect, it } from "vitest";\nimport fc from "fast-check";\nimport { Id } from "./ids";\nit("x", () => { expect(Id).toBeDefined(); void fc; void describe; });',
      "src/core/domain/task-machine.test.ts": 'import { it } from "vitest";\nimport { x } from "../../../tests/support/helpers";\nit("x", () => void x);',
      "src/core/i18n/keys/tasks.ts": 'export const TASK_KEYS = ["task.title"] as const;',
      "src/core/i18n/index.ts": 'export * from "./keys/tasks";',
      "src/ui/i18n/ru.ts": 'import { TASK_KEYS } from "../../core/i18n/keys/tasks";\nexport const ru = TASK_KEYS;',
      "src/core/ports/threads.ts": 'import { z } from "zod";\nexport interface ThreadsPort { spawnThread(a: unknown): Promise<void>; sendToThread(a: unknown): Promise<void> }\nexport interface FederationOut { sendToNode(a: unknown): Promise<void> }\nexport const Spawn = z.object({});',
    };
    expect(checkTree(tree)).toEqual([]);
  });
});

describe("P3A-02b final: arch-fix-5 (B1, S1-S3, D1-D7, QA survivors)", () => {
  const v = (file: string, rest: string) => `${file}: ${rest}`;

  it("B1/D4: app.tsx takes only @get-bb/plugin-sdk/app from the SDK and no Node; server.ts takes no Node, and a registration loop is fine", () => {
    const tree: Tree = {
      "app.tsx": 'import fs from "node:fs";\nimport { p } from "path";\nimport { d } from "@get-bb/plugin-sdk";\nimport { o } from "@get-bb/other";\nimport { a } from "@get-bb/plugin-sdk/app";\nimport type { T } from "@get-bb/plugin-sdk";\nexport const x = [fs, p, d, o, a];\nexport type K = T;',
      "server.ts": 'import fs from "node:fs";\nimport { p } from "path";\nimport { d } from "@get-bb/plugin-sdk";\nexport const x = [fs, p, d];',
    };
    expect(checkTree(tree)).toEqual([
      v("app.tsx", 'layer: "@get-bb/other" is not allowed in app.tsx'),
      v("app.tsx", 'layer: "@get-bb/plugin-sdk" is not allowed in app.tsx'),
      v("app.tsx", 'layer: "node:fs" is not allowed in app.tsx'),
      v("app.tsx", 'layer: "path" is not allowed in app.tsx'),
      v("server.ts", 'layer: "node:fs" is not allowed in server.ts'),
      v("server.ts", 'layer: "path" is not allowed in server.ts'),
    ]);
    const loop = 'import type { B } from "@get-bb/plugin-sdk";\nimport { r } from "./src/composition/a.ts";\nexport default async function plugin(bb: B) { for (const register of [r]) await register(bb); }';
    expect(checkTree({ "server.ts": loop })).toEqual([]);
    expect(checkTree({ "app.tsx": 'import { definePluginApp } from "@get-bb/plugin-sdk/app";\nexport default definePluginApp;' })).toEqual([]);
  });

  it("S2: eval and Function in value position, and string timers through globalThis", () => {
    const cases: Record<string, [string, string]> = {
      "eval-value": ['export const e = eval;', "dynamic-code: eval is not allowed"],
      "eval-comma": ['export const a = (0, eval)("1");', "dynamic-code: eval is not allowed"],
      "eval-array": ['export const a = [eval][0]("1");', "dynamic-code: eval is not allowed"],
      "function-value": ["export const F = Function;", "dynamic-code: Function constructor is not allowed"],
      "function-reflect": ['export const a = Reflect.construct(Function, ["return 1"]);', "dynamic-code: Function constructor is not allowed"],
      "function-global": ['export const a = (globalThis as any).Function("return 1");', "dynamic-code: Function constructor is not allowed"],
      "function-global-value": ["export const a = (globalThis as any).Function;", "dynamic-code: Function constructor is not allowed"],
      "timeout-global": ['export const a = (globalThis as any).setTimeout("x()", 1);', "dynamic-code: setTimeout with a string is not allowed"],
      "interval-window": ['export const a = (window as any).setInterval("x()", 1);', "dynamic-code: setInterval with a string is not allowed"],
    };
    for (const [name, [source, message]] of Object.entries(cases)) {
      const file = `src/core/domain/${name}.ts`;
      expect(checkTree(one(file, `${source}`)), name).toEqual([v(file, message)]);
    }
    const ok = "export type F = Function;\nexport const a = (x: unknown) => typeof x === \"function\";\nexport const o = { eval: 1 };";
    expect(checkTree(one("src/core/domain/ok.ts", ok))).toEqual([]);
  });

  it("S3: dangerouslySetInnerHTML is a violation everywhere, as a JSX attribute and as an object property", () => {
    const tree: Tree = {
      "src/ui/x.tsx": "export const x = (h: string) => <div dangerouslySetInnerHTML={{ __html: h }} />;",
      "src/ui/y.tsx": "export const y = (h: string) => createElement(\"div\", { dangerouslySetInnerHTML: { __html: h } });",
      "src/ui/z.tsx": 'export const z = (h: string) => createElement("div", { "dangerouslySetInnerHTML": { __html: h } });',
      "src/ui/w.tsx": "export const w = (dangerouslySetInnerHTML: unknown) => createElement(\"div\", { dangerouslySetInnerHTML });",
      "src/core/domain/d.ts": "export const d = { dangerouslySetInnerHTML: 1 };",
      "src/ui/ok.tsx": "export const ok = () => <div className=\"a\" />;",
    };
    const m = (f: string) => v(f, "dynamic-code: dangerouslySetInnerHTML is not allowed");
    expect(checkTree(tree)).toEqual(["src/core/domain/d.ts", "src/ui/w.tsx", "src/ui/x.tsx", "src/ui/y.tsx", "src/ui/z.tsx"].map(m));
  });

  it("D7/m2: the zone is checked before the file type; OS junk is skipped only when reading the real tree", () => {
    expect(checkTree({ "src/foo/x.json": "" })).toEqual(["src/foo/x.json: layer: unknown zone"]);
    expect(checkTree({ "src/foo/x.js": "export {};" })).toEqual(["src/foo/x.js: file-type: unknown file type", "src/foo/x.js: layer: unknown zone"]);
    expect(checkTree({ "src/core/domain/.DS_Store": "" })).toEqual(["src/core/domain/.DS_Store: file-type: unknown file type"]);
    expect(checkTree({ "src/core/domain/foo.gitkeep": "" })).toEqual(["src/core/domain/foo.gitkeep: file-type: unknown file type"]);
    expect(checkTree({ "src/core/domain/X.JSON": "" })).toEqual(["src/core/domain/X.JSON: file-type: unknown file type"]);
  });

  it("D3: forms the document names, in other notations", () => {
    const g = (source: string, file: string) => checkTree(one(file, source));
    expect(g('export const a = (import.meta as any)["glob"]("../x/*.ts");', "src/core/domain/a.ts")).toEqual(["src/core/domain/a.ts: dynamic-import: import.meta.glob is not allowed"]);
    expect(g('export const a = (import.meta as any).globEager("../x/*.ts");', "src/core/domain/b.ts")).toEqual(["src/core/domain/b.ts: dynamic-import: import.meta.glob is not allowed"]);
    expect(g('export const a = (import.meta as any)["resolve"]("x");', "src/core/domain/c.ts")).toEqual(["src/core/domain/c.ts: dynamic-import: import.meta.resolve is not allowed"]);
    expect(g('export const a = (globalThis as any).require("zod");', "src/core/domain/d.ts")).toEqual(["src/core/domain/d.ts: dynamic-import: require as a value is not allowed"]);
    expect(g('export const a = (global as any).require("zod");', "src/core/domain/e.ts")).toEqual(["src/core/domain/e.ts: dynamic-import: require as a value is not allowed"]);
    expect(g('export const a = (process as any)["binding"]("fs");', "src/core/domain/f.ts")).toEqual(["src/core/domain/f.ts: dynamic-import: process.binding is not allowed"]);
    expect(g('export const a = (globalThis as any).process.binding("fs");', "src/core/domain/g.ts")).toEqual(["src/core/domain/g.ts: dynamic-import: process.binding is not allowed"]);
  });

  it("QA survivors: composition loops of every kind", () => {
    const tree: Tree = {
      "src/composition/a.ts": "export const a = () => { for (;;) { break; } };",
      "src/composition/b.ts": "export const b = (o: object) => { for (const k in o) void k; };",
      "src/composition/c.ts": "export const c = () => { for (const k of [1]) void k; };",
      "src/composition/d.ts": "export const d = () => { while (false) { /* */ } };",
    };
    expect(checkTree(tree)).toEqual(
      ["a", "b", "c"].map((n) => v(`src/composition/${n}.ts`, 'composition: "for" statement is not allowed; registrations only')).concat([
        v("src/composition/d.ts", 'composition: "while" statement is not allowed; registrations only'),
      ]),
    );
  });

  it("QA survivors: vi.unmock, vitest.mock, `.spec.ts` is not a test file", () => {
    const tree: Tree = {
      "src/core/storage/a.test.ts": 'import { vi } from "vitest";\nexport const a = () => vi.unmock("node:fs");',
      "src/core/storage/b.test.ts": 'import { vitest } from "vitest";\nexport const b = () => vitest.mock("node:fs");',
      "src/core/storage/c.test.ts": 'import { vi } from "vitest";\nexport const c = () => vi.doUnmock("node:fs");',
      "src/core/storage/d.spec.ts": 'import { it } from "vitest";\nexport const d = it;',
    };
    expect(checkTree(tree)).toEqual([
      v("src/core/storage/a.test.ts", 'layer: "node:fs" is not allowed in src/core'),
      v("src/core/storage/b.test.ts", 'layer: "node:fs" is not allowed in src/core'),
      v("src/core/storage/c.test.ts", 'layer: "node:fs" is not allowed in src/core'),
      v("src/core/storage/d.spec.ts", 'layer: "vitest" is allowed only in *.test.* files'),
    ]);
  });

  it("m3/D3: the federation module implements sendToNode but does not call it", () => {
    const tree: Tree = {
      "src/core/federation/dispatch/controller-outbox.ts": "export const outbox = { sendToNode(m: unknown) { return m; }, deliverToNode(m: unknown) { return m; } };\nexport class C { sendToNode(m: unknown) { return m; } }",
      "src/core/federation/dispatch/bad.ts": "export const b = (o: any) => o.sendToNode({});",
    };
    expect(checkTree(tree)).toEqual([
      "src/core/federation/dispatch/bad.ts: single-driver: sendToNode( outside src/core/orchestration; only src/adapters/bb/threads.test.ts is exempt",
    ]);
  });

  it("loadTree reads file contents and skips only OS junk", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-content-"));
    try {
      mkdirSync(join(root, "src/core/domain"), { recursive: true });
      writeFileSync(join(root, "src/core/domain/bad.ts"), 'import fs from "node:fs";\nexport const b = fs;');
      writeFileSync(join(root, "src/core/domain/.gitkeep"), "");
      writeFileSync(join(root, "src/core/domain/.DS_Store"), "junk");
      const tree = loadTree(root);
      expect(Object.keys(tree).sort()).toEqual(["src/core/domain/.gitkeep", "src/core/domain/bad.ts"]);
      expect(checkTree(tree)).toEqual(['src/core/domain/bad.ts: layer: "node:fs" is not allowed in src/core']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("P3A-02c: closed list (N1, constructor chains, dlopen, reference directives, d.ts, declare global)", () => {
  const v = (file: string, rest: string) => `${file}: ${rest}`;
  const one1 = (name: string, source: string, dir = "src/core/domain") => checkTree({ [`${dir}/${name}.ts`]: source });

  it("(1) destructuring of forbidden properties is a violation, whatever the local name", () => {
    const cases: Record<string, [string, string]> = {
      "builtin-rename": ['const { getBuiltinModule: g } = process;\nexport const a = g;', "dynamic-import: getBuiltinModule as a value is not allowed"],
      "builtin-short": ['const { getBuiltinModule } = process;\nexport const a = getBuiltinModule;', "dynamic-import: getBuiltinModule as a value is not allowed"],
      "binding": ["const { binding } = process;\nexport const a = binding;", "dynamic-import: process.binding is not allowed"],
      "main-module": ["const { mainModule: m } = process;\nexport const a = m;", "dynamic-import: process.mainModule is not allowed"],
      "dlopen": ["const { dlopen } = process;\nexport const a = dlopen;", "dynamic-import: process.dlopen is not allowed"],
      "eval-global": ["const { eval: e } = globalThis;\nexport const a = e;", "dynamic-code: eval is not allowed"],
      "function-global": ["const { Function: F } = globalThis;\nexport const a = F;", "dynamic-code: Function constructor is not allowed"],
      "require-global": ["const { require: r } = globalThis as any;\nexport const a = r;", "dynamic-import: require as a value is not allowed"],
      "require-module": ["const { require: r } = module;\nexport const a = r;", "dynamic-import: module.require is not allowed"],
      "resolve-meta": ["const { resolve } = import.meta as any;\nexport const a = resolve;", "dynamic-import: import.meta.resolve is not allowed"],
      "glob-meta": ["const { glob: g } = import.meta as any;\nexport const a = g;", "dynamic-import: import.meta.glob is not allowed"],
      "nested-process": ["const { process: { getBuiltinModule: g } } = globalThis as any;\nexport const a = g;", "dynamic-import: getBuiltinModule as a value is not allowed"],
      "assign-eval": ["let e: unknown;\nexport const a = () => { ({ eval: e } = globalThis as any); return e; };", "dynamic-code: eval is not allowed"],
      "string-key": ['const { "eval": e } = globalThis;\nexport const a = e;', "dynamic-code: eval is not allowed"],
    };
    for (const [name, [source, message]] of Object.entries(cases)) {
      expect(one1(name, source), name).toEqual([v(`src/core/domain/${name}.ts`, message)]);
    }
  });

  it("(1) destructuring other properties of those objects, or the same names elsewhere, is fine", () => {
    const source = [
      "const { argv, env } = process;",
      "const { Math: M } = globalThis;",
      "const { eval: e, require: r } = { eval: 1, require: 2 };",
      "const { url } = import.meta;",
      "export const a = [argv, env, M, e, r, url];",
    ].join("\n");
    expect(one1("ok", source)).toEqual([]);
  });

  it("(2) a .constructor(…) call with arguments and a .constructor.constructor chain are dynamic code", () => {
    const cases: Record<string, string> = {
      "fn-ctor": '(() => {}).constructor("return 1")();',
      "array-chain": '[].constructor.constructor("return process")();',
      "proto": 'Function.prototype.constructor("x");',
      "element": '(0 as any)["constructor"]("x");',
      "chain-only": "export const a = (x: any) => x.constructor.constructor;",
    };
    for (const [name, body] of Object.entries(cases)) {
      const out = one1(name, name === "chain-only" ? body : `export const a = ${body.replace(/;$/, "")};`);
      expect(out.map((l) => l.replace(/^[^:]+: /, "")).filter((l) => l.startsWith("dynamic-code: .constructor")), name).toEqual([
        "dynamic-code: .constructor call is not allowed",
      ]);
    }
    expect(one1("ok", "export class A { n() { return this.constructor.name; } m() { return new (this.constructor as any)(1); } k(x: object) { return x.constructor; } }")).toEqual([]);
    expect(one1("ok2", "export const a = (x: any) => x.constructor();")).toEqual([]);
  });

  it("(3) process.dlopen is a violation", () => {
    expect(one1("a", 'export const a = (process as any).dlopen({}, "x.node");')).toEqual(["src/core/domain/a.ts: dynamic-import: process.dlopen is not allowed"]);
    expect(one1("b", 'export const b = (process as any)["dlopen"]({}, "x.node");')).toEqual(["src/core/domain/b.ts: dynamic-import: process.dlopen is not allowed"]);
    expect(one1("c", 'export const c = (globalThis as any).process.dlopen;')).toEqual(["src/core/domain/c.ts: dynamic-import: process.dlopen is not allowed"]);
  });

  it("(4) every /// <reference …> directive in src is a violation", () => {
    const tree: Tree = {
      "src/core/domain/a.ts": '/// <reference types="node" />\nexport const a = 1;',
      "src/ui/b.tsx": '/// <reference lib="dom" />\nexport const b = 1;',
      "src/adapters/bb/c.ts": '/// <reference no-default-lib="true" />\nexport const c = 1;',
      "src/core/domain/d.ts": '/// <reference path="./x.ts" />\nexport const d = 1;',
      "src/composition/e.ts": "/// <reference types='vite/client' />\nexport const e = 1;",
      "src/core/domain/ok.ts": '// <reference types="node" /> is just a comment\nexport const ok = 1;',
    };
    expect(checkTree(tree)).toEqual([
      v("src/adapters/bb/c.ts", 'reference-directive: /// <reference no-default-lib="true" /> is not allowed'),
      v("src/composition/e.ts", 'reference-directive: /// <reference types="vite/client" /> is not allowed'),
      v("src/core/domain/a.ts", 'reference-directive: /// <reference types="node" /> is not allowed'),
      v("src/core/domain/d.ts", 'reference-directive: /// <reference path="./x.ts" /> is not allowed'),
      v("src/ui/b.tsx", 'reference-directive: /// <reference lib="dom" /> is not allowed'),
    ]);
  });

  it("(5) *.d.ts, declare global/const/function/var are violations in src/core only", () => {
    const tree: Tree = {
      "src/core/domain/g.d.ts": "export declare const x: number;",
      "src/core/ports/h.d.ts": "export {};",
      "src/core/domain/a.ts": "export {};\ndeclare global { var fetch: unknown; }",
      "src/core/domain/b.ts": "declare global { interface Array<T> { x: T } }\nexport {};",
      "src/core/domain/c.ts": "declare const process: unknown;\nexport const c = process;",
      "src/core/domain/d.ts": "export declare const z: number;",
      "src/core/domain/e.ts": "declare function foo(): void;\nexport const e = foo;",
      "src/core/domain/f.ts": "export declare function bar(): void;",
      "src/core/domain/g.ts": "declare var fetch: unknown;\nexport const g = fetch;",
      "src/core/domain/ok.ts": 'declare module "zod" {}\nexport const ok = 1;\nexport const f = (): void => {};',
      "src/ui/types.d.ts": "export declare const y: number;",
      "src/ui/c.tsx": "export {};\ndeclare global { interface Window { w: number } }\ndeclare const q: number;",
      "src/adapters/bb/x.ts": "declare const process: unknown;\ndeclare global { var fetch: unknown; }\nexport const x = process;",
    };
    const dg = (f: string, what: string) => v(f, `declare-global: "${what}" is not allowed in src/core`);
    expect(checkTree(tree)).toEqual([
      dg("src/core/domain/a.ts", "declare global"),
      dg("src/core/domain/b.ts", "declare global"),
      dg("src/core/domain/c.ts", "declare const"),
      dg("src/core/domain/d.ts", "declare const"),
      dg("src/core/domain/e.ts", "declare function"),
      dg("src/core/domain/f.ts", "declare function"),
      v("src/core/domain/g.d.ts", "declaration-file: *.d.ts is not allowed in src/core"),
      dg("src/core/domain/g.d.ts", "declare const"),
      dg("src/core/domain/g.ts", "declare var"),
      v("src/core/ports/h.d.ts", "declaration-file: *.d.ts is not allowed in src/core"),
    ].sort());
  });

  it("S-1/M14: destructuring in a default parameter, with a computed key, and a nested assignment pattern", () => {
    const cases: Record<string, [string, string]> = {
      "param-arrow": ["export const a = ({ getBuiltinModule: g } = process) => g;", "dynamic-import: getBuiltinModule as a value is not allowed"],
      "param-function": ["export function f({ eval: e }: any = globalThis) { return e; }", "dynamic-code: eval is not allowed"],
      "param-nested": ["export const a = ({ process: { dlopen: d } } = globalThis as any) => d;", "dynamic-import: process.dlopen is not allowed"],
      "element-default": ["export const a = ({ x: { eval: e } = globalThis } = {} as any) => e;", "dynamic-code: eval is not allowed"],
      "assign-computed": ['let e: unknown;\nexport const a = () => { ({ ["eval"]: e } = globalThis as any); return e; };', "dynamic-code: eval is not allowed"],
      "assign-nested": ["let g: unknown;\nexport const a = () => { ({ process: { getBuiltinModule: g } } = globalThis as any); return g; };", "dynamic-import: getBuiltinModule as a value is not allowed"],
      "declare-computed": ['const { ["Function"]: F } = globalThis;\nexport const a = F;', "dynamic-code: Function constructor is not allowed"],
      "window": ["const { eval: e } = window as any;\nexport const a = e;", "dynamic-code: eval is not allowed"],
      "self": ["const { eval: e } = self as any;\nexport const a = e;", "dynamic-code: eval is not allowed"],
      "glob-eager": ["const { globEager } = import.meta as any;\nexport const a = globEager;", "dynamic-import: import.meta.glob is not allowed"],
    };
    for (const [name, [source, message]] of Object.entries(cases)) {
      expect(checkTree(one(`src/core/domain/${name}.ts`, source)), name).toEqual([v(`src/core/domain/${name}.ts`, message)]);
    }
  });

  it("destructuring from an unrelated object is not a violation; but a name declared locally does not free the rule (ADR-0007 п.13)", () => {
    const source = [
      "export const a = (options: any) => {",
      "  const { eval: e } = options;",
      "  const { require: r } = options;",
      "  return [e, r];",
      "};",
      "export const b = ({ eval: e, require: r }: any = {}) => [e, r];",
    ].join("\n");
    expect(checkTree(one("src/core/domain/ok.ts", source))).toEqual([]);
    // As on the merged base ee4de420: the local name is not cleared; the code is renamed, not exempted.
    expect(checkTree(one("src/core/domain/local-require.ts", "export const a = (o: any) => { const { require } = o; return require; };"))).toEqual([
      v("src/core/domain/local-require.ts", "dynamic-import: require as a value is not allowed"),
    ]);
    expect(checkTree(one("src/core/domain/local-function.ts", "export const c = (Function: number) => Function;"))).toEqual([
      v("src/core/domain/local-function.ts", "dynamic-code: Function constructor is not allowed"),
    ]);
  });

  it("R3-1: a locally declared Function/require/eval/getBuiltinModule does not free the rule", () => {
    const cases: Record<string, [string, string]> = {
      "alias-destr-same-name": ['const g = globalThis;\nconst { Function } = g;\nexport const r = Function("return 1")();', "dynamic-code: Function constructor is not allowed"],
      "alias-destr-require": ['const m = module;\nconst { require } = m;\nexport const fs = require("fs");', 'layer: "fs" is not allowed in src/core'],
      "param-call-inside": ['export const run = (Function: any) => Function("return 1")();', "dynamic-code: Function constructor is not allowed"],
      "param-default-global": ['export const f = (require: any = globalThis.require) => require("zod");', "dynamic-import: require as a value is not allowed"],
      "fn-decl-named-require": ["function require(x: string) { return x; }\nexport const a = require;", "dynamic-import: require as a value is not allowed"],
      "plain-const-require": ["export const f = (o: any) => { const require = o.r; return require; };", "dynamic-import: require as a value is not allowed"],
      "for-of-destr": ["export const f = (xs: any[]) => { for (const { require } of xs) return require; return 0; };", "dynamic-import: require as a value is not allowed"],
      "catch-destr": ["export function f() { try { } catch ({ require }) { return require; } return 0; }", "dynamic-import: require as a value is not allowed"],
      "method-param": ['export class A { m(Function: any) { return Function; } n() { return Function("1")(); } }', "dynamic-code: Function constructor is not allowed"],
      "builtin-param": ["export const a = (getBuiltinModule: unknown) => getBuiltinModule;", "dynamic-import: getBuiltinModule as a value is not allowed"],
      "eval-destructured": ['export const f = (o: any) => { const { eval } = o; return eval; };', "dynamic-code: eval is not allowed"],
    };
    for (const [name, [source, message]] of Object.entries(cases)) {
      const out = checkTree(one(`src/core/domain/${name}.ts`, source));
      expect(out, name).toContain(`src/core/domain/${name}.ts: ${message}`);
    }
    expect(checkTree(one("src/core/domain/alias-destr-same-name.ts", cases["alias-destr-same-name"]?.[0] ?? ""))).toEqual([
      "src/core/domain/alias-destr-same-name.ts: dynamic-code: Function constructor is not allowed",
    ]);
  });
  it("R-2: `.process` of any receiver, in dot and bracket form, keeps process.binding and process.dlopen forbidden", () => {
    const cases: Record<string, [string, string]> = {
      "task-binding": ["export function f(task: any) { return task.process.binding; }", "dynamic-import: process.binding is not allowed"],
      "task-dlopen": ["export function f(task: any) { return task.process.dlopen; }", "dynamic-import: process.dlopen is not allowed"],
      "holder": ['const h = { process };\nexport const s = h.process.binding("fs");', "dynamic-import: process.binding is not allowed"],
      "bracket-any": ['export const s = (x: any) => x["process"].binding("fs");', "dynamic-import: process.binding is not allowed"],
      "destructure-any": ["export const s = (task: any) => { const { binding } = task.process; return binding; };", "dynamic-import: process.binding is not allowed"],
      "destructure-deps": ["export const s = (ctx: any) => { const { getBuiltinModule: g } = ctx.deps.process; return g; };", "dynamic-import: getBuiltinModule as a value is not allowed"],
    };
    for (const [name, [source, message]] of Object.entries(cases)) {
      expect(checkTree(one(`src/core/domain/${name}.ts`, source)), name).toEqual([v(`src/core/domain/${name}.ts`, message)]);
    }
  });

  it("m-5: a nested default inside a parameter pattern without its own default", () => {
    expect(checkTree(one("src/core/domain/m5.ts", "export function f({ p: { getBuiltinModule: g } = process }: any) { return g; }"))).toEqual([
      v("src/core/domain/m5.ts", "dynamic-import: getBuiltinModule as a value is not allowed"),
    ]);
  });
  it("S-2: the reference directive is recognised in any case", () => {
    const tree: Tree = {
      "src/core/domain/a.ts": '/// <REFERENCE types="node" />\nexport const a = 1;',
      "src/core/domain/b.ts": '/// <Reference lib="dom" />\nexport const b = 1;',
      "src/core/domain/c.ts": '/// <reference TYPES="node" />\nexport const c = 1;',
    };
    expect(checkTree(tree)).toEqual([
      v("src/core/domain/a.ts", 'reference-directive: /// <reference types="node" /> is not allowed'),
      v("src/core/domain/b.ts", 'reference-directive: /// <reference lib="dom" /> is not allowed'),
      v("src/core/domain/c.ts", 'reference-directive: /// <reference types="node" /> is not allowed'),
    ]);
  });

  it("S-3: process reached through a bracket access", () => {
    const cases: Record<string, [string, string]> = {
      "bracket-bracket": ['export const a = (globalThis as any)["process"]["dlopen"];', "dynamic-import: process.dlopen is not allowed"],
      "bracket-dot": ['export const a = (globalThis as any)["process"].dlopen({}, "x");', "dynamic-import: process.dlopen is not allowed"],
      "dot-bracket": ['export const a = (globalThis as any).process["dlopen"];', "dynamic-import: process.dlopen is not allowed"],
      "binding": ['export const a = (globalThis as any)["process"].binding("fs");', "dynamic-import: process.binding is not allowed"],
      "destructure": ['const { dlopen } = (globalThis as any)["process"];\nexport const a = dlopen;', "dynamic-import: process.dlopen is not allowed"],
    };
    for (const [name, [source, message]] of Object.entries(cases)) {
      expect(checkTree(one(`src/core/domain/${name}.ts`, source)), name).toEqual([v(`src/core/domain/${name}.ts`, message)]);
    }
  });

  it("(6) the list of forbidden destructured keys is pinned", () => {
    expect(GLOBAL_OBJECTS).toEqual(["globalThis", "global", "self", "window"]);
    expect(FORBIDDEN_PROPERTIES).toEqual({
      process: {
        getBuiltinModule: "dynamic-import: getBuiltinModule as a value",
        binding: "dynamic-import: process.binding",
        mainModule: "dynamic-import: process.mainModule",
        dlopen: "dynamic-import: process.dlopen",
      },
      global: {
        eval: "dynamic-code: eval",
        Function: "dynamic-code: Function constructor",
        require: "dynamic-import: require as a value",
      },
      module: { require: "dynamic-import: module.require" },
      meta: {
        resolve: "dynamic-import: import.meta.resolve",
        glob: "dynamic-import: import.meta.glob",
        globEager: "dynamic-import: import.meta.glob",
      },
    });
  });

});

describe("loadTree", () => {
  const dir = mkdtempSync(join(tmpdir(), "arch-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it("reads every source extension, follows symlinked directories, skips other files", () => {
    mkdirSync(join(dir, "src/core/domain"), { recursive: true });
    mkdirSync(join(dir, "elsewhere/inner"), { recursive: true });
    for (const ext of ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"]) writeFileSync(join(dir, `src/core/domain/x.${ext}`), "export {};");
    writeFileSync(join(dir, "src/core/domain/data.json"), "{}");
    writeFileSync(join(dir, "elsewhere/inner/linked.ts"), "export {};");
    symlinkSync(join(dir, "elsewhere"), join(dir, "src/core/domain/linkdir"));
    symlinkSync(join(dir, "src"), join(dir, "elsewhere/loop"));
    expect(Object.keys(loadTree(dir)).sort()).toEqual([
      "src/core/domain/data.json",
      "src/core/domain/linkdir/inner/linked.ts",
      "src/core/domain/x.cjs",
      "src/core/domain/x.cts",
      "src/core/domain/x.js",
      "src/core/domain/x.jsx",
      "src/core/domain/x.mjs",
      "src/core/domain/x.mts",
      "src/core/domain/x.ts",
      "src/core/domain/x.tsx",
    ]);
  });
});

// P3A-02g (D33, ADR-0007 §3.4 (iii), C-BND-1 v3): the host `….sdk.threads` object may not be passed
// by value outside the two literal files; only a non-mutating member call (`.get`, `.list`) is allowed.
describe("host threads object passed by value (P3A-02g)", () => {
  const VALUE_MSG = (f: string) =>
    `${f}: single-driver: host threads handle is passed as a value outside src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`;
  const ALIAS_MSG = (f: string) => `${f}: single-driver: host threads handle is aliased outside src/adapters/bb/threads.ts`;
  const DIRS = ["src/core/planning", "src/adapters/bb/cli", "src/composition", "src/ui"];
  const body = (expr: string) => `export const a = (bb: any, ok: boolean, x: any) => { ${expr} };`;
  const redOutside = (name: string, expr: string, expected: (f: string) => string[], dirs: string[] = DIRS) => {
    for (const dir of dirs) {
      const file = `${dir}/${name}.ts`;
      expect(checkTree(one(file, body(expr))), `${dir} ${expr}`).toEqual(expected(file));
    }
    for (const file of HOST_THREADS_FILES) expect(checkTree(one(file, body(expr))), `${file} ${expr}`).toEqual([]);
  };
  const value = (f: string) => [VALUE_MSG(f)];

  it("(1) a constructor argument object property", () => {
    redOutside("f1", "return new Planner({ t: bb.sdk.threads });", value);
  });
  it("(2) a call argument", () => {
    redOutside("f2", "return use(bb.sdk.threads);", value);
  });
  it("(3) an object spread", () => {
    redOutside("f3", "const o = { ...bb.sdk.threads }; return o;", value);
  });
  it("(4) a return value", () => {
    redOutside("f4", "return bb.sdk.threads;", value);
  });
  it("(5) a branch of a conditional", () => {
    // src/composition forbids `?:` on its own ("composition" rule), so the conditional is checked in the other zones.
    redOutside("f5", "const t = ok ? bb.sdk.threads : null; return t;", value, ["src/core/planning", "src/adapters/bb/cli", "src/ui"]);
  });
  it("(6) Reflect.get on the object", () => {
    redOutside("f6", 'return Reflect.get(bb.sdk.threads, "stop");', value);
  });
  it("(7) an array element", () => {
    redOutside("f7", "const a = [bb.sdk.threads]; return a;", value);
  });
  it("(8) destructuring: a host method name keeps the host message (already red before P3A-02g), any other name is a value", () => {
    redOutside("f8", "const { stop } = bb.sdk.threads; return stop;", (f) => [
      `${f}: single-driver: threads.stop( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
    ]);
    redOutside("f8b", "const { get } = bb.sdk.threads; return get;", value);
    redOutside("f8e", "const { stop, ...rest } = bb.sdk.threads; return rest;", (f) => [
      `${f}: single-driver: host threads handle is passed as a value outside src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
      `${f}: single-driver: threads.stop( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
    ]);
    // a rest element named like a host method is still a rest element: value + the host-name message of the older rule
    redOutside("f8f", "const { ...stop } = bb.sdk.threads; return stop;", (f) => [
      `${f}: single-driver: host threads handle is passed as a value outside src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
      `${f}: single-driver: threads.stop( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
    ]);
    redOutside("f8g", "let rest: any; ({ spawn, ...rest } = bb.sdk.threads); return rest;", (f) => [
      `${f}: single-driver: host threads handle is passed as a value outside src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
      `${f}: single-driver: threads.spawn( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
    ]);
    redOutside("f8c", "const { get, ...rest } = bb.sdk.threads; return rest;", value);
    redOutside("f8d", "const [first] = bb.sdk.threads; return first;", value);
  });
  it("(9) a named property of an object literal; a shorthand of an alias keeps the alias message", () => {
    redOutside("f9", "const o = { threads: bb.sdk.threads }; return o;", value);
    redOutside("f9b", "const threads = bb.sdk.threads; return { threads };", (f) => [ALIAS_MSG(f)]);
  });
  it("(10) an assignment to a member", () => {
    redOutside("f10", "x.t = bb.sdk.threads;", value);
  });
  it("(11) a spread argument", () => {
    redOutside("f11", "return f(...[bb.sdk.threads]);", (f) => [VALUE_MSG(f)]);
  });
  it("(12) string access `bb.sdk[\"threads\"]` as a value", () => {
    redOutside("f12", 'return use(bb.sdk["threads"]);', value);
    redOutside("f12b", 'const k = "threads"; return use(bb.sdk[k]);', value);
  });
  it("(12c) Reflect.get(bb.sdk, key) with the key \"threads\", folded or unresolved, is a value (review F2)", () => {
    redOutside("f12c", 'return use(Reflect.get(bb.sdk, "threads"));', value);
    redOutside("f12d", 'const k = "thr" + "eads"; return use(Reflect.get(bb.sdk, k));', value);
    redOutside("f12e", "return use(Reflect.get(bb.sdk, x.k));", value);
    // another key of `sdk` is not the threads object
    expect(checkTree(one("src/core/planning/ok.ts", body('return use(Reflect.get(bb.sdk, "storage"));')))).toEqual([]);
    expect(checkTree(one("src/core/planning/ok2.ts", body('return use(Reflect.get(x, "threads"));')))).toEqual([]);
  });
  it("QA T363: branches of the value rule pinned by literals (M6, M7, M8, M12-M14, M22)", () => {
    // M6/M7: a `!`, `satisfies` or `<T>` wrapper around the receiver of a read call is not a value
    for (const expr of ["return bb.sdk.threads!.get({});", "return (bb.sdk.threads satisfies any).get({});", "return (<any>bb.sdk.threads).get({});", "return ((bb.sdk.threads)).get({});"]) {
      expect(checkTree(one("src/adapters/bb/reader.ts", body(expr))), expr).toEqual([]);
    }
    // M8: the object in a key position is a value, not a receiver
    redOutside("q8", "return x[bb.sdk.threads];", value);
    // M12: a lone rest element is a value
    redOutside("q12", "const { ...r } = bb.sdk.threads; return r;", value);
    // M13: a key that is not static is a value (not a host name)
    redOutside("q13", "const { [x.k]: v } = bb.sdk.threads; return v;", value);
    // M14: a string-like computed key keeps only the older host message (it is a host name), no value message
    redOutside("q14", 'const { ["s" + x]: v } = bb.sdk.threads; return v;', (f) => [`${f}: single-driver: threads.computed( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`]);
    // M22: destructuring assignment — a read name is a value, a host name keeps the host message
    redOutside("q22a", "let g: any; ({ get: g } = bb.sdk.threads); return g;", value);
    redOutside("q22b", "let g: any; ({ get: g, stop: g } = bb.sdk.threads); return g;", (f) => [VALUE_MSG(f), `${f}: single-driver: threads.stop( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`]);
    redOutside("q22c", "let s: any; ({ stop: s } = bb.sdk.threads); return s;", (f) => [`${f}: single-driver: threads.stop( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`]);
  });
  const READ_MSG = (f: string, path: string) => `${f}: single-driver: threads.${path} is allowed only as a call of a read method in src/adapters/bb/**`;
  const ADAPTER_DIRS = ["src/adapters/bb", "src/adapters/bb/cli"];
  it("HOST_READ_METHODS is the closed literal of the architect (T380/T381)", () => {
    expect(HOST_READ_METHODS).toEqual(["get", "list", "count", "timeline", "listRunning", "getPluginMetadata", "experimental_listPluginMetadata", "defaultExecutionOptions", "events.list", "queue.list"]);
    expect(HOST_DRIVER_METHODS).toEqual(["spawn", "send", "stop", "archive", "archiveAll", "unarchive"]);
  });
  it("(17) retry and archiveAll in an adapter are violations", () => {
    redOutside("r17a", "return bb.sdk.threads.retry({});", (f) => [READ_MSG(f, "retry")], ADAPTER_DIRS);
    redOutside("r17b", "return bb.sdk.threads.archiveAll({});", (f) => [READ_MSG(f, "archiveAll")], ADAPTER_DIRS);
  });
  it("(18) a read call in core, ui and composition is a violation", () => {
    for (const method of HOST_READ_METHODS.filter((m) => !m.includes("."))) {
      redOutside("r18" + method, `return bb.sdk.threads.${method}({});`, (f) => [READ_MSG(f, method)], ["src/core/planning", "src/ui", "src/composition"]);
    }
    redOutside("r18e", "return bb.sdk.threads.events.list({});", (f) => [READ_MSG(f, "events.list")], ["src/core/planning", "src/ui", "src/composition"]);
    redOutside("r18q", "return bb.sdk.threads.queue.list({});", (f) => [READ_MSG(f, "queue.list")], ["src/core/planning", "src/ui", "src/composition"]);
  });
  it("(19) other mutating members in an adapter are violations", () => {
    redOutside("r19a", "return bb.sdk.threads.fork({});", (f) => [READ_MSG(f, "fork")], ADAPTER_DIRS);
    redOutside("r19b", "return bb.sdk.threads.delete({});", (f) => [READ_MSG(f, "delete")], ADAPTER_DIRS);
    redOutside("r19c", "return bb.sdk.threads.queuedMessages.sendNow({});", (f) => [READ_MSG(f, "queuedMessages")], ADAPTER_DIRS);
    redOutside("r19d", "return bb.sdk.threads.unarchive({});", (f) => [READ_MSG(f, "unarchive")], ADAPTER_DIRS);
    redOutside("r19e", 'return bb.sdk.threads["retry"]({});', (f) => [READ_MSG(f, "retry")], ADAPTER_DIRS);
    redOutside("r19f", "return bb.sdk.threads.queue.add({});", (f) => [READ_MSG(f, "queue.add")], ADAPTER_DIRS);
  });
  it("a read name that is not called, or an unknown member, is a violation even in an adapter (allow only the listed)", () => {
    redOutside("r20a", "const f = bb.sdk.threads.get; return f;", (f) => [READ_MSG(f, "get")], ADAPTER_DIRS);
    redOutside("r20b", "return bb.sdk.threads.get.call(null, {});", (f) => [READ_MSG(f, "get")], ADAPTER_DIRS);
    redOutside("r20c", "return bb.sdk.threads.events.wait({});", (f) => [READ_MSG(f, "events.wait")], ADAPTER_DIRS);
    redOutside("r20e", "return bb.sdk.threads.search({});", (f) => [READ_MSG(f, "search")], ADAPTER_DIRS);
    redOutside("r20f", "return bb.sdk.threads.notAMemberYet({});", (f) => [READ_MSG(f, "notAMemberYet")], ADAPTER_DIRS);
    redOutside("r20g", "return bb.sdk.threads.events;", (f) => [READ_MSG(f, "events")], ADAPTER_DIRS);
  });
  it("the listed read calls pass in an adapter, optional chaining included", () => {
    for (const call of ["get({})", "list()", "count()", "timeline({})", "listRunning()", "getPluginMetadata({})", "experimental_listPluginMetadata({})", "defaultExecutionOptions()", "events.list({})", "queue.list({})"]) {
      for (const file of ["src/adapters/bb/r.ts", "src/adapters/bb/cli/r.ts"]) {
        expect(checkTree(one(file, body(`return bb.sdk.threads.${call};`))), call).toEqual([]);
        expect(checkTree(one(file, body(`return bb?.sdk?.threads?.${call.replace("(", "?.(")};`))), call).toEqual([]);
      }
    }
  });
  it("completeness: every member of ThreadsArea (SDK installed in node_modules) is classified or pending the architect", () => {
    const file = join(pluginRoot, "node_modules/@get-bb/plugin-sdk/bundled-types/bb-plugin-sdk.d.ts");
    // Keys come from the type checker (`keyof ThreadsArea`, inherited and intersected members included), not from the syntax of the declaration.
    const program = ts.createProgram([file], { noEmit: true, skipLibCheck: true, types: [] });
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(file);
    if (source === undefined) throw new Error("SDK declarations not found");
    const declared = new Map<string, ts.Type>();
    for (const st of source.statements) {
      if (ts.isInterfaceDeclaration(st)) declared.set(st.name.text, checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(st.name) as ts.Symbol));
    }
    const area = declared.get("ThreadsArea");
    if (area === undefined) throw new Error("ThreadsArea not found");
    const keysOf = (type: ts.Type): string[] => checker.getPropertiesOfType(type).map((property) => property.name);
    const top = keysOf(area);
    expect(top).toContain("spawn");
    expect(top).toContain("events");
    const nestedType = (key: string): ts.Type => {
      const property = checker.getPropertyOfType(area, key) as ts.Symbol;
      return checker.getTypeOfSymbolAtLocation(property, property.valueDeclaration ?? source);
    };
    const nested: Record<string, string[]> = { events: keysOf(nestedType("events")), queue: keysOf(nestedType("queue")) };
    expect(nested.events).toContain("list");
    expect(nested.queue).toContain("list");
    const singleFile = HOST_SINGLE_FILE_READS.map(([read]) => read);
    const lists = [HOST_READ_METHODS, HOST_DRIVER_METHODS, HOST_OTHER_MUTATING_METHODS, HOST_UNNAMED_READ_METHODS, HOST_PENDING_CLASSIFICATION, singleFile];
    const paths = top.flatMap((k) => (nested[k] ? nested[k].map((n) => `${k}.${n}`) : [k]));
    for (const path of paths) {
      const explicit = lists.filter((l) => l.includes(path));
      const wildcard = lists.filter((l) => l.includes(path.split(".")[0] + ".*"));
      const count = explicit.length > 0 ? explicit.length : wildcard.length;
      expect(count, `${path} must be in exactly one classification list`).toBe(1);
    }
    // a classified name that the SDK no longer has is stale
    for (const entry of lists.flat()) {
      const key = entry.endsWith(".*") ? entry.slice(0, -2) : entry;
      expect(paths.some((p) => p === entry || p.split(".")[0] === key), `${entry} is not a member of ThreadsArea`).toBe(true);
    }
    // not decided by the architect yet: forbidden by default, reported (0.6.255 vs the 0.6.216 classification)
    expect(HOST_PENDING_CLASSIFICATION).toEqual(["sidebarPage", "experimental_environments", "events.wait"]);
}, 60_000);
  const SDK_MSG = (f: string) => `${f}: single-driver: bb.sdk by value`;
  const NON_ADAPTER = ["src/core/planning", "src/ui", "src/composition"];
  const FORMS_22: Array<[string, string]> = [
    ["use", "return use(bb.sdk);"],
    ["ret", "return bb.sdk;"],
    ["alias", "const s = bb.sdk; return s;"],
    ["alias-threads", "const s = bb.sdk; return use(s.threads);"],
    ["intermediate", "const s = bb.sdk; const { threads } = s; return threads;"],
    ["spread", "const o = { ...bb.sdk }; return o;"],
    ["array", "const a = [bb.sdk]; return a;"],
    ["prop", "const o = { s: bb.sdk }; return o;"],
    ["values", "return Object.values(bb.sdk);"],
    ["entries", "return Object.entries(bb.sdk);"],
    ["assign", "return Object.assign({}, bb.sdk);"],
    ["descriptor", 'return Object.getOwnPropertyDescriptor(bb.sdk, "threads");'],
    ["reflect", 'return Reflect.get(bb, "sdk");'],
    ["element", 'return use(bb["sdk"]);'],
    ["assignment", "x.s = bb.sdk;"],
    ["other-get", "return cache.get(bb.sdk);"],
    ["as-wrapped", "return use(bb.sdk as any);"],
    // review T391 R1: destructuring takes the same object out of `bb`
    ["destr-alias", "const { sdk: s } = bb; return s.threads.retry({});"],
    ["destr-plain", "const { sdk } = bb; return use(sdk);"],
    ["destr-default", "const { sdk = x } = bb; return use(sdk);"],
    ["destr-computed", 'const { ["sd" + "k"]: s } = bb; return s.threads.fork({});'],
    ["destr-nested-rest", "const { sdk: { ...r } } = bb; return r;"],
    ["destr-assign", "let s: any; ({ sdk: s } = bb); return s.threads.retry({});"],
    ["destr-assign-short", "let sdk: any; ({ sdk } = bb); return use(sdk);"],
    ["destr-param", "const f = ({ sdk: s }: any) => s.threads.retry({}); return f(bb);"],
    ["destr-param-short", "const f = ({ sdk }: any) => use(sdk); return f(bb);"],
    ["destr-param-default", "const f = ({ sdk }: any = bb) => use(sdk); return f();"],
  ];
  it.each(FORMS_22)("(22) `bb.sdk` as a value outside the adapters is a violation: %s", (name, expr) => {
    for (const dir of NON_ADAPTER) {
      const file = `${dir}/s22-${name}.ts`;
      expect(checkTree(one(file, body(expr))), `${dir} ${expr}`).toEqual([SDK_MSG(file)]);
    }
    // inside the adapters it is a residue (README §2.7), not caught
    expect(checkTree(one(`src/adapters/bb/s22-${name}.ts`, body(expr))), `adapter ${expr}`).toEqual([]);
  });
  it("(22) nested destructuring keeps the older alias message for threads; other members are allowed", () => {
    for (const dir of NON_ADAPTER) {
      const file = `${dir}/s22-nested.ts`;
      expect(checkTree(one(file, body("const { sdk: { threads } } = bb; return threads;"))), dir).toEqual([ALIAS_MSG(file)]);
      expect(checkTree(one(`${dir}/s22-nested-ok.ts`, body("const { sdk: { storage } } = bb; return storage;"))), dir).toEqual([]);
    }
  });
  it("(22) a wrapper around `.sdk` as a receiver is not a value (review M16)", () => {
    for (const dir of NON_ADAPTER) {
      for (const expr of ["return (bb.sdk as any).storage;", "return (bb.sdk)!.storage;", "return ((bb.sdk)).hosts.list();"]) {
        expect(checkTree(one(`${dir}/w.ts`, body(expr))), `${dir} ${expr}`).toEqual([]);
      }
    }
  });
  it("(22) a wrapper around a read call target is still that call (review M24)", () => {
    for (const expr of ["return (bb.sdk.threads.get)({});", "return (bb.sdk.threads.events).list({});", "return ((bb.sdk.threads.get as any))({});", "return (bb.sdk.threads.events.list)({});"]) {
      expect(checkTree(one("src/adapters/bb/p.ts", body(expr))), expr).toEqual([]);
    }
  });
  it("the three members the architect classified as forbidden are violations outside threads.ts (T380+)", () => {
    for (const [expr, path] of [
      ["return bb.sdk.threads.sidebarPage({});", "sidebarPage"],
      ["return bb.sdk.threads.events.wait({});", "events.wait"],
      ["return bb.sdk.threads.experimental_environments.create({});", "experimental_environments"],
    ] as const) {
      for (const dir of ["src/adapters/bb", "src/core/planning"]) {
        const file = `${dir}/x.ts`;
        expect(checkTree(one(file, body(expr))), `${dir} ${expr}`).toEqual([READ_MSG(file, path)]);
      }
    }
  });
  it("(23) `bb` as a whole is allowed in composition (the card names no other zone; core and ui are left to review §2.7)", () => {
    expect(checkTree(one("src/composition/ok4.ts", body("return use(bb);")))).toEqual([]);
  });
  it("(23) other members of `bb.sdk` are allowed", () => {
    for (const dir of NON_ADAPTER) {
      expect(checkTree(one(`${dir}/ok1.ts`, body("return bb.sdk.storage;"))), dir).toEqual([]);
      expect(checkTree(one(`${dir}/ok2.ts`, body("return bb.sdk.hosts.list();"))), dir).toEqual([]);
      expect(checkTree(one(`${dir}/ok3.ts`, body("return use(bb.sdk.storage);"))), dir).toEqual([]);
      expect(checkTree(one(`${dir}/ok5.ts`, body('return bb["sdk"].storage;'))), dir).toEqual([]);
      expect(checkTree(one(`${dir}/ok6.ts`, body('return Reflect.get(bb, "other");'))), dir).toEqual([]);
    }
  });
  it("(13)-(14) a non-mutating member call is allowed in an adapter", () => {
    expect(checkTree(one("src/adapters/bb/events.ts", body("return bb.sdk.threads.get({ id: 1 });")))).toEqual([]);
    expect(checkTree(one("src/adapters/bb/reader.ts", body("return bb.sdk.threads.list();")))).toEqual([]);
    expect(checkTree(one("src/adapters/bb/reader.ts", body("return bb?.sdk?.threads?.events?.list?.({});")))).toEqual([]);
    expect(checkTree(one("src/adapters/bb/reader.ts", body("return (bb.sdk.threads as any).get({});")))).toEqual([]);
  });
  it("(15) the forms (1)-(12) are allowed in the two literal files (covered by redOutside) and the alias form too", () => {
    for (const file of HOST_THREADS_FILES) {
      expect(checkTree(one(file, body("return use(bb.sdk.threads);"))), file).toEqual([]);
      expect(checkTree(one(file, body("const t = bb.sdk.threads; return t;"))), file).toEqual([]);
    }
  });
  it("(16) `bb` as a whole as a parameter of a composition function is allowed", () => {
    expect(checkTree(one("src/composition/c.ts", "export const c = (bb: any) => registerX(bb);"))).toEqual([]);
    expect(checkTree(one("src/composition/c.ts", "export const c = (bb: any) => ({ bb });"))).toEqual([]);
  });
  it("a `threads` field of dependencies and unrelated `.threads` values are not the host object", () => {
    expect(checkTree(one("src/core/orchestration/o.ts", "export const o = (deps: any) => use(deps.threads);"))).toEqual([]);
    expect(checkTree(one("src/core/orchestration/o.ts", "export const o = (deps: any) => use(deps.sdkX.threads);"))).toEqual([]);
  });
});

// P3A-02h (T455, review T421 N1, QA T420 D-1..D-4): the host `sdk` / `sdk.threads` taken out of `bb` by a destructuring that
// P3A-02g did not see: an assignment pattern in an array or a loop head, a pattern in a loop declaration without an initializer,
// a function parameter and a nested pattern of any depth. A non-static key (`({ [k]: s } = bb)`) is a residue for review (README §2.7).
describe("one file may call one host read: threads.context (P3A-02i, ADR-0007 §3.4(ii-а))", () => {
  const PROBE = "src/adapters/bb/context-probe.ts";
  const probeBody = (statements: string) => `export const a = async (bb: any, threadId: any) => { ${statements} };`;
  const found = (file: string, statements: string) => checkTree(one(file, probeBody(statements)));
  const CALL = "await bb.sdk.threads.context({ threadId });";
  const ONLY_PROBE = (f: string) => `${f}: single-driver: threads.context is allowed only as a call in src/adapters/bb/context-probe.ts (HOST_SINGLE_FILE_READS)`;
  const AS_VALUE = (f: string) =>
    `${f}: single-driver: host threads handle is passed as a value outside src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`;
  const AS_ALIAS = (f: string) => `${f}: single-driver: host threads handle is aliased outside src/adapters/bb/threads.ts`;
  const UNNAMED = (f: string, path: string) => `${f}: single-driver: threads.${path} is allowed only as a call of a read method in src/adapters/bb/**`;
  const redAt = (files: string[]) => {
    for (const file of files) expect(found(file, CALL), file).toEqual([ONLY_PROBE(file)]);
  };

  it("право одного файла имеют ровно два чтения", () => {
    expect(HOST_SINGLE_FILE_READS).toEqual([
      ["context", "src/adapters/bb/context-probe.ts"],
      ["experimental_listCascade", "src/adapters/bb/pipeline-tidy.ts"],
    ]);
  });
  it("неназванных чтений осталось четырнадцать", () => {
    expect(HOST_UNNAMED_READ_METHODS).toEqual([
      "childSummary", "conversationOutline", "search", "output", "promptHistory", "storageFiles", "storageLocation", "storagePaths",
      "timelineTurnSummaryDetails", "resolveMentions", "wait", "experimental_listAncestors", "experimental_listDescendants",
      "experimental_headState",
    ]);
  });
  it("context did not become a read of every adapter: the ten names are unchanged", () => {
    expect(HOST_READ_METHODS).toEqual(["get", "list", "count", "timeline", "listRunning", "getPluginMetadata", "experimental_listPluginMetadata", "defaultExecutionOptions", "events.list", "queue.list"]);
  });

  it("(1) a neighbour adapter", () => {
    redAt(["src/adapters/bb/x.ts"]);
  });
  it("(2) a similar name at another path", () => {
    // the third path ends with the whole pair path: a suffix match is not the exact path
    redAt(["src/adapters/bb/context-probe-extra.ts", "src/adapters/bb/sub/context-probe.ts", "src/adapters/bb/sub/src/adapters/bb/context-probe.ts"]);
  });
  it("(3) the test of the file", () => {
    redAt(["src/adapters/bb/context-probe.test.ts"]);
  });
  it("(4) core, ui and composition", () => {
    redAt(["src/core/context/measure/x.ts", "src/ui/x.ts", "src/composition/x.ts"]);
  });
  it("(5) the method as a value in the pair file", () => {
    expect(found(PROBE, "const f = bb.sdk.threads.context; f({ threadId });")).toEqual([ONLY_PROBE(PROBE)]);
  });
  it("(6) bind, call and destructuring of the method in the pair file", () => {
    expect(found(PROBE, "bb.sdk.threads.context.bind(bb.sdk.threads);")).toEqual([AS_VALUE(PROBE), ONLY_PROBE(PROBE)]);
    expect(found(PROBE, "await bb.sdk.threads.context.call(null, { threadId });")).toEqual([ONLY_PROBE(PROBE)]);
    expect(found(PROBE, "const { context } = bb.sdk.threads; return context;")).toEqual([AS_VALUE(PROBE)]);
  });
  it("(7) the host object under another name in the pair file", () => {
    expect(found(PROBE, "const t = bb.sdk.threads; await t.context({ threadId });")).toEqual([AS_ALIAS(PROBE)]);
  });
  it("(8) another unnamed read in the pair file", () => {
    expect(found(PROBE, "await bb.sdk.threads.search({});")).toEqual([UNNAMED(PROBE, "search")]);
  });
  it("(8a) a name that only starts with the listed read is not that read", () => {
    expect(found(PROBE, "await bb.sdk.threads.contextual({});")).toEqual([UNNAMED(PROBE, "contextual")]);
  });
  it("(9) control and mutation of a thread in the pair file", () => {
    expect(found(PROBE, "await bb.sdk.threads.send({});")).toEqual([
      `${PROBE}: single-driver: threads.send( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
    ]);
    expect(found(PROBE, "await bb.sdk.threads.clearContext({});")).toEqual([UNNAMED(PROBE, "clearContext")]);
  });
  it("(10) the call in the pair file passes", () => {
    expect(found(PROBE, CALL)).toEqual([]);
  });
  it("(11) a listed read passes in the pair file as in any adapter", () => {
    expect(found(PROBE, "await bb.sdk.threads.get({ threadId });")).toEqual([]);
  });
  it("(12) the threads port keeps its right", () => {
    expect(found("src/adapters/bb/threads.ts", CALL)).toEqual([]);
  });
});

describe("чтение каскада разрешено одному адаптеру (P3A-02j)", () => {
  const TIDY = "src/adapters/bb/pipeline-tidy.ts";
  const PROBE = "src/adapters/bb/context-probe.ts";
  const call = 'await bb.sdk.threads.experimental_listCascade({ threadIds, action: "archive" });';
  const found = (file: string, statements: string) => checkTree(one(file,
    `export const a = async (bb: any, threadIds: any, threadId: any, args: any) => { ${statements} };`));
  const onlyTidy = (file: string) => `${file}: single-driver: threads.experimental_listCascade is allowed only as a call in src/adapters/bb/pipeline-tidy.ts (HOST_SINGLE_FILE_READS)`;
  const asValue = `${TIDY}: single-driver: host threads handle is passed as a value outside src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`;

  it.each([
    ["(1) соседний адаптер", ["src/adapters/bb/x.ts"]],
    ["(2) похожее имя файла", ["src/adapters/bb/pipeline-tidy-extra.ts", "src/adapters/bb/sub/pipeline-tidy.ts"]],
    ["(3) тест адаптера", ["src/adapters/bb/pipeline-tidy.test.ts"]],
    ["(4) ядро, вид и композиция", ["src/core/orchestration/pipeline/tidy.ts", "src/core/storage/pipeline-tidy.ts", "src/ui/x.ts", "src/composition/x.ts"]],
  ])("%s", (_name, files) => {
    for (const file of files) expect(found(file, call), file).toEqual([onlyTidy(file)]);
  });
  it("(5) метод значением", () => {
    expect(found(TIDY, "const f = bb.sdk.threads.experimental_listCascade; f(args);")).toEqual([onlyTidy(TIDY)]);
  });
  it("(6) привязка и извлечение метода", () => {
    expect(found(TIDY, "bb.sdk.threads.experimental_listCascade.bind(bb.sdk.threads);")).toEqual([asValue, onlyTidy(TIDY)]);
    expect(found(TIDY, "const { experimental_listCascade } = bb.sdk.threads;")).toEqual([asValue]);
  });
  it("(7) псевдоним объекта хоста", () => {
    expect(found(TIDY, "const t = bb.sdk.threads; await t.experimental_listCascade(args);"))
      .toEqual([`${TIDY}: single-driver: host threads handle is aliased outside src/adapters/bb/threads.ts`]);
  });
  it("(8) неназванное чтение и чтение чужой пары", () => {
    expect(found(TIDY, "await bb.sdk.threads.experimental_listDescendants({});")).toEqual([
      `${TIDY}: single-driver: threads.experimental_listDescendants is allowed only as a call of a read method in src/adapters/bb/**`,
    ]);
    expect(found(TIDY, "await bb.sdk.threads.context({ threadId });")).toEqual([
      `${TIDY}: single-driver: threads.context is allowed only as a call in src/adapters/bb/context-probe.ts (HOST_SINGLE_FILE_READS)`,
    ]);
  });
  it("(9) управление тредом", () => {
    expect(found(TIDY, "await bb.sdk.threads.archive({}); await bb.sdk.threads.send({});")).toEqual([
      `${TIDY}: single-driver: threads.archive( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
      `${TIDY}: single-driver: threads.send( is allowed only in src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`,
    ]);
  });
  it("(10) адаптер контекста не читает каскад", () => {
    expect(found(PROBE, call)).toEqual([onlyTidy(PROBE)]);
  });
  it("(11) прямой вызов в адаптере уборки", () => {
    expect(found(TIDY, call)).toEqual([]);
  });
  it("(12) разрешённое всем адаптерам чтение", () => {
    expect(found(TIDY, "await bb.sdk.threads.get({ threadId });")).toEqual([]);
  });
  it("(13) адаптер контекста сохраняет право", () => {
    expect(found(PROBE, "await bb.sdk.threads.context({ threadId });")).toEqual([]);
  });
});

describe("destructuring of the host `sdk` out of `bb` (P3A-02h)", () => {
  const ALIAS = (f: string) => `${f}: single-driver: host threads handle is aliased outside src/adapters/bb/threads.ts`;
  const VALUE = (f: string) =>
    `${f}: single-driver: host threads handle is passed as a value outside src/adapters/bb/threads.ts and src/adapters/bb/threads.test.ts`;
  const SDK = (f: string) => `${f}: single-driver: bb.sdk by value`;
  const FOR = (f: string) => `${f}: composition: "for" statement is not allowed; registrations only`;
  const body = (expr: string) => `export const a = (bb: any, x: any, use: any) => { ${expr} };`;
  const NON_ADAPTER = ["src/core/planning", "src/ui", "src/composition"];
  const ADAPTER_DIRS = ["src/adapters/bb/cli", "src/adapters/bb/reader"];
  // [name, how `threads` is taken, how `sdk` is taken, the form has a loop]
  const FORMS: Array<[string, string, string, boolean]> = [
    ["1-assign-nested", "let t: any; ({ sdk: { threads: t } } = bb); return t;", "let s: any; ({ sdk: s } = bb); return s;", false],
    ["2-declare-nested", "const { sdk: { threads: t } } = bb; return t;", "const { sdk: s } = bb; return s;", false],
    ["3-assign-in-array", "let t: any; [{ sdk: { threads: t } }] = [bb]; return t;", "let s: any; [{ sdk: s }] = [bb]; return s;", false],
    ["4-declare-in-array", "const [{ sdk: { threads: t } }] = [bb]; return t;", "const [{ sdk: s }] = [bb]; return s;", false],
    ["5-for-of-assign", "let t: any; for ({ sdk: { threads: t } } of [bb]) {} return t;", "let s: any; for ({ sdk: s } of [bb]) {} return s;", true],
    [
      "6-for-of-declare",
      "const list = [bb]; for (const { sdk: { threads: t } } of list) { use(t); }",
      "const list = [bb]; for (const { sdk: s } of list) { use(s); }",
      true,
    ],
    ["7-parameter", "function f({ sdk: { threads: t } }: any) { return t; } return f(bb);", "function f({ sdk: s }: any) { return s; } return f(bb);", false],
    ["8-three-levels", "let t: any; ({ a: { sdk: { threads: t } } } = { a: bb }); return t;", "let s: any; ({ a: { sdk: s } } = { a: bb }); return s;", false],
  ];
  // review T494 R4: one test per form and zone, so a red result names the zone
  const ZONES: Array<[string, "outside" | "adapter" | "literal"]> = [
    ["src/core/planning", "outside"],
    ["src/ui", "outside"],
    ["src/composition", "outside"],
    ["src/adapters/bb/cli", "adapter"],
    ["src/adapters/bb/reader", "adapter"],
    ["src/adapters/bb/threads.ts", "literal"],
    ["src/adapters/bb/threads.test.ts", "literal"],
  ];
  const CASES = FORMS.flatMap(([name, threadsForm, sdkForm, loop]) => ZONES.map(([zone, kind]) => [name, zone, kind, threadsForm, sdkForm, loop] as const));
  it.each(CASES)("(%s) in %s (%s)", (name, zone, kind, threadsForm, sdkForm, loop) => {
    const at = (suffix: string) => (kind === "literal" ? zone : `${zone}/h-${name}${suffix}.ts`);
    const withFor = (file: string, list: string[]) => (loop && zone === "src/composition" ? [...list, FOR(file)] : list).sort();
    const threadsFile = at("");
    expect(checkTree(one(threadsFile, body(threadsForm))), threadsForm).toEqual(kind === "literal" ? [] : withFor(threadsFile, [ALIAS(threadsFile)]));
    if (kind === "literal") return;
    const sdkFile = at("-sdk");
    // `sdk` by value inside the adapters is a residue of P3A-02g (README §2.7), judged by the members taken from it
    expect(checkTree(one(sdkFile, body(sdkForm))), sdkForm).toEqual(kind === "outside" ? withFor(sdkFile, [SDK(sdkFile)]) : []);
  });
  it("(9) `const { sdk } = bb; use(sdk.threads)` stays a violation (regression of P3A-02g)", () => {
    const expr = "const { sdk } = bb; return use(sdk.threads);";
    for (const dir of NON_ADAPTER) {
      const file = `${dir}/h-9.ts`;
      expect(checkTree(one(file, body(expr))), dir).toEqual([SDK(file), VALUE(file)].sort());
    }
    for (const dir of ADAPTER_DIRS) expect(checkTree(one(`${dir}/h-9.ts`, body(expr))), dir).toEqual([VALUE(`${dir}/h-9.ts`)]);
  });
  it("(10) `const { sdk } = bb` with a read of `sdk.threads` is allowed in src/adapters/bb/threads.ts", () => {
    expect(checkTree(one("src/adapters/bb/threads.ts", body("const { sdk } = bb; return sdk.threads.get({ id: 1 });")))).toEqual([]);
    expect(checkTree(one("src/adapters/bb/threads.test.ts", body("const { sdk } = bb; return sdk.threads.get({ id: 1 });")))).toEqual([]);
  });
  it("(11) a member other than `threads` taken from `sdk` is allowed: the rule does not widen", () => {
    for (const dir of [...NON_ADAPTER, ...ADAPTER_DIRS]) {
      expect(checkTree(one(`${dir}/h-11.ts`, body("let s: any; ({ sdk: { storage: s } } = bb); return s;"))), dir).toEqual([]);
      expect(checkTree(one(`${dir}/h-11b.ts`, body("const [{ sdk: { storage: s } }] = [bb]; return s;"))), dir).toEqual([]);
      expect(checkTree(one(`${dir}/h-11c.ts`, body("function f({ sdk: { hosts: h } }: any) { return h; } return f(bb);"))), dir).toEqual([]);
    }
  });
  it("(12) `{ sdk: s }` from any object is the host value: a violation outside the adapters, not reported inside them (review T494 R2)", () => {
    for (const expr of ["const local = { sdk: 1 }; const { sdk: s } = local; return s;", "let s: any; const local = { sdk: 1 }; ({ sdk: s } = local); return s;"]) {
      for (const dir of NON_ADAPTER) expect(checkTree(one(`${dir}/h-12.ts`, body(expr))), `${dir} ${expr}`).toEqual([SDK(`${dir}/h-12.ts`)]);
      for (const dir of ADAPTER_DIRS) expect(checkTree(one(`${dir}/h-12.ts`, body(expr))), `${dir} ${expr}`).toEqual([]);
    }
    // `{ sdk: { threads } }` from any object is the host handle everywhere but the two literal files
    const nested = "const local = { sdk: { threads: 1 } }; const { sdk: { threads: t } } = local; return t;";
    for (const dir of ADAPTER_DIRS) expect(checkTree(one(`${dir}/h-12n.ts`, body(nested))), dir).toEqual([ALIAS(`${dir}/h-12n.ts`)]);
  });
  it("a non-static key is a residue for review, not caught (README §2.7)", () => {
    for (const dir of NON_ADAPTER) {
      expect(checkTree(one(`${dir}/h-dyn.ts`, body("let s: any; ({ [x.k]: s } = bb); return s;"))), dir).toEqual([]);
      expect(checkTree(one(`${dir}/h-dyn2.ts`, body("const { [x.k]: s } = bb; return s;"))), dir).toEqual([]);
    }
  });
  it("R3: `const { [k]: s } = bb.sdk` is `bb.sdk` by value outside the adapters and a residue inside them", () => {
    const expr = "const { [x.k]: s } = bb.sdk; return s;";
    for (const dir of NON_ADAPTER) expect(checkTree(one(`${dir}/h-r3.ts`, body(expr))), dir).toEqual([SDK(`${dir}/h-r3.ts`)]);
    for (const dir of ADAPTER_DIRS) expect(checkTree(one(`${dir}/h-r3.ts`, body(expr))), dir).toEqual([]);
  });
});

// review T494 (R1, D-1, D-2): a rest element in an assignment target, a default value in a pattern, an array or loop whose source is `….sdk`
describe("destructuring of the host `sdk`: review T494 forms", () => {
  const ALIAS = (f: string) => `${f}: single-driver: host threads handle is aliased outside src/adapters/bb/threads.ts`;
  const SDK = (f: string) => `${f}: single-driver: bb.sdk by value`;
  const FOR = (f: string) => `${f}: composition: "for" statement is not allowed; registrations only`;
  const body = (expr: string) => `export const a = (bb: any, x: any, use: any) => { ${expr} };`;
  const ZONES: Array<[string, "outside" | "adapter" | "literal"]> = [
    ["src/core/planning", "outside"],
    ["src/ui", "outside"],
    ["src/composition", "outside"],
    ["src/adapters/bb/cli", "adapter"],
    ["src/adapters/bb/threads.ts", "literal"],
  ];
  // [name, form, takes the host threads, the `sdk` object itself is taken (outside adapters), a loop]
  const T494: Array<[string, string, boolean, boolean, boolean]> = [
    ["r1-assign-rest", "let t: any; [...[{ sdk: { threads: t } }]] = [bb]; return t;", true, false, false],
    ["r1-assign-rest-sdk", "let s: any; [...[{ sdk: s }]] = [bb]; return s;", false, true, false],
    ["r1-declare-rest", "const [...[{ sdk: { threads: t } }]] = [bb]; return t;", true, false, false],
    ["r1-declare-rest-sdk", "const [...[{ sdk: s }]] = [bb]; return s;", false, true, false],
    ["r1-source-spread", "let t: any; [{ sdk: { threads: t } }] = [...[bb]]; return t;", true, false, false],
    ["r1-source-spread-sdk", "let s: any; [{ sdk: s }] = [...[bb]]; return s;", false, true, false],
    ["d1-default", "let t: any; [{ sdk: { threads: t } } = x] = [bb]; return t;", true, false, false],
    ["d1-default-sdk", "let s: any; [{ sdk: s } = x] = [bb]; return s;", false, true, false],
    ["d1-default-source-sdk", "let t: any; [{ threads: t } = x] = [bb.sdk]; return t;", true, true, false],
    ["d2-source-spread", "let t: any; [{ threads: t }] = [...[bb.sdk]]; return t;", true, true, false],
    ["d2-declare-array", "const [{ threads: t }] = [bb.sdk]; return t;", true, true, false],
    ["d2-assign-array", "let t: any; [{ threads: t }] = [bb.sdk]; return t;", true, true, false],
    ["d2-for-of-declare", "for (const { threads: t } of [bb.sdk]) { use(t); }", true, true, true],
    ["d2-for-of-assign", "let t: any; for ({ threads: t } of [bb.sdk]) {} return t;", true, true, true],
  ];
  const CASES = T494.flatMap(([name, form, threads, sdk, loop]) => ZONES.map(([zone, kind]) => [name, zone, kind, form, threads, sdk, loop] as const));
  it.each(CASES)("(%s) in %s (%s)", (name, zone, kind, form, threads, sdk, loop) => {
    const file = kind === "literal" ? zone : `${zone}/t494-${name}.ts`;
    const expected: string[] = [];
    if (kind !== "literal" && threads) expected.push(ALIAS(file));
    if (kind === "outside" && sdk) expected.push(SDK(file));
    if (kind === "outside" && zone === "src/composition" && loop) expected.push(FOR(file));
    expect(checkTree(one(file, body(form))), form).toEqual(expected.sort());
  });
});

describe("the real src/ tree", () => {
  // The card (P3A-02g, T380, T375 R-08) wants testTimeout >= 60 000 ms for the tests that walk the real tree; set per test, vitest.config.ts is unchanged.
  it("contains the known files, so the scan is not empty", () => {
    expect(Object.keys(loadTree(pluginRoot))).toContain("src/ui/root.tsx");
  }, 60_000);
  it("has no boundary violations", () => {
    expect(checkTree(loadTree(pluginRoot))).toEqual([]);
  }, 60_000);
});

describe("PR-03: Rust core boundary (ADR-0013)", () => {
  const other = "src/adapters/bb/other.ts";
  const loader = "src/adapters/bb/rust-core.ts";
  const instantiate = "WebAssembly.instantiate(bytes)";
  it("pins the sole loader and the shipped artifact", () => {
    expect(WASM_LOADER_FILES).toEqual(["src/adapters/bb/rust-core.ts"]);
    expect(WASM_ARTIFACT_PATHS).toEqual(["native/imperium-core.wasm"]);
  });
  it.each([
    ["src/core/x.ts", instantiate],
    ["src/ui/x.ts", instantiate],
    ["src/composition/x.ts", instantiate],
    [other, instantiate],
    [other, 'const path = "native/imperium-core.wasm"'],
    [other, 'import "../../../native/other.wasm"'],
    [other, 'fs.readFile("native/BUILD-INFO.json")'],
    [other, "const coreResponse='{\"abi\":1,\"schema\":1,\"ok\":true,\"result\":0}';JSON.parse(coreResponse)"],
    [other, "const coreRequest={abi:1,schema:1,op:\"echo\",payload:null};JSON.stringify(coreRequest)"],
    [other, 'globalThis["Web" + "Assembly"].compile(bytes)'],
    [other, 'const path = "native/" + "imperium-core.wasm"'],
    [other, 'import("./x.wasm?url")'],
    [other, "new WebAssembly.Instance(module)"],
    [other, 'fs.readFile(`${root}/native/imperium-core.wasm`)'],
    [other, 'JSON.stringify({"abi":1,"schema":1,"op":"core_info","payload":null})'],

    [other, "const wasmResponse=encoder.encode('{\"abi\":1,\"schema\":1,\"ok\":true,\"result\":0}');JSON[\"parse\"](decoder.decode(wasmResponse))"],
  ] as const)("rejects %s: %s outside the loader", (file, source) => {
    expect(checkTree(one(file, source))).toContain(`${file}: rust-core: access outside the loader`);
    if (source.includes("JSON.") || source.includes("JSON[")) {
      expect(checkTree(one(loader, source))).toContain(`${loader}: rust-core: use the strict codec`);
    } else {
      expect(checkTree(one(loader, source))).toEqual([]);
    }
  });

  it("tracks a constant alias of the core response", () => {
    expect(checkTree(one(other, "const coreResponse='{\"abi\":1,\"schema\":1,\"ok\":true,\"result\":0}';const temporary = coreResponse; JSON.parse(temporary)"))).toContain(
      "src/adapters/bb/other.ts: rust-core: access outside the loader",
    );
  });

  it("allows unrelated JSON, comments and strict codec calls", () => {
    expect(checkTree(one(other, "JSON.parse(settings); JSON.stringify(config); JSON.stringify(abilities); // WebAssembly"))).toEqual([]);
    expect(checkTree(one(loader, "strictParse(coreResponse); strictEncode(coreRequest)"))).toEqual([]);
    expect(checkTree(one("src/adapters/bb/strict-json.ts", "strictParse(coreResponse); strictEncode(coreRequest)"))).toEqual([]);
  });
});

describe("PR-03: static access and ABI provenance (T671, T670)", () => {
  const other = "src/adapters/bb/other.ts";
  const loader = "src/adapters/bb/rust-core.ts";
  const denied = "src/adapters/bb/other.ts: rust-core: access outside the loader";

  it.each([
    'const a="Web", b="Assembly"; globalThis[a+b].compile(bytes)',
    'const a="native", b="/imperium-core.", c="wasm"; fs.readFile(a+b+c)',
    'const a="native", b="/imperium-core.wa", c="sm"; fs.readFile(a+b+c)',
    'const a="imperium-core.", b="wasm"; fs.readFile(a+b)',
    'globalThis[["Web","Assembly"].join("")]',
    'fs.readFile(join("native",["imperium-core","wasm"].join(".")))',
    'globalThis.WebAssembly',
    'fs.readFile("native\\\\BUILD-INFO.json")',
    'const a="Web", b="Assembly"; globalThis[a+b]; function f(){ const a="other" }',
  ])("restricts static access to the loader: %s", (source) => {
    expect(checkTree(one(other, source))).toContain(denied);
    expect(checkTree(one(loader, source))).toEqual([]);
  });

  it("protects the domain module itself", () => {
    expect(checkTree(one("src/core/domain/x.ts", "WebAssembly.compile(b)"))).toContain(
      "src/core/domain/x.ts: rust-core: access outside the loader",
    );
  });

  it.each([
    'export {createRustCore} from "./rust-core.ts"',
    'export * from "./rust-core"',
    'import {locateRustCoreArtifact} from "./rust-core.ts"; fs.readFile(locateRustCoreArtifact(import.meta.url)!)',
    'fs.readFile(locateRustCoreArtifact(import.meta.url)!)',
  ])("rejects loader access from another adapter: %s", (source) => {
    expect(checkTree(one(other, source))).toContain(denied);
  });

  it("does not allow reading a synthetic fixture location", () => {
    expect(checkTree(one("src/adapters/bb/rust-core.test.ts", 'fs.readFile("/native/imperium-core.wasm")'))).toContain(
      "src/adapters/bb/rust-core.test.ts: rust-core: access outside the loader",
    );
  });

  it.each([
    'const envelope = {abi:1,schema:1,op:"echo",payload:null}; JSON.stringify(envelope)',
    'const msg={abi:1,schema:1,op:"core_info",payload:null};JSON.stringify(msg)',
    `const coreResponse=encoder.encode('{"abi":1,"schema":1,"ok":true,"result":0}');const body = decoder.decode(coreResponse); JSON.parse(body)`,
    'const msg={abi,schema,op,payload}; JSON.stringify(msg)',
    `const coreResponse=encoder.encode('{"abi":1,"schema":1,"ok":true,"result":0}');const body = decoder.decode(coreResponse); function f(){ const body="ok" } JSON.parse(body)`,
  ])("requires the strict codec even in the loader: %s", (source) => {
    expect(checkTree(one(other, source))).toContain(denied);
    expect(checkTree(one(loader, source))).toContain("src/adapters/bb/rust-core.ts: rust-core: use the strict codec");
  });

  it.each([
    'const response = await fetch(url); JSON.parse(await response.text())',
    'const request = {url:"/health"}; JSON.stringify(request)',
    'export async function decodeHttp(response: Response) { return JSON.parse(await response.text()); }',
    "const coreResponse='{\"abi\":1,\"schema\":1,\"ok\":true,\"result\":0}';const body=coreResponse; function http(body: string){ JSON.parse(body) }",
    'const x=y, y=x; JSON.parse(x)',
    'const info={core_version:"1",abi:1,schema:1}; JSON.stringify(info)',
    'const abi=1,schema=1; JSON.stringify({abi,schema,url:"/health"})',
  ])("does not infer ABI data from unrelated bindings: %s", (source) => {
    expect(checkTree(one(other, source))).toEqual([]);
  });
});

describe("PR-03: wiring the loader", () => {
  it("allows composition to import the factory but not re-export it", () => {
    const file = "src/composition/x.ts";
    expect(checkTree(one(file, 'import {createRustCore} from "../adapters/bb/rust-core.ts"'))).toEqual([]);
    expect(checkTree(one(file, 'export * from "../adapters/bb/rust-core.ts"'))).toContain(
      "src/composition/x.ts: rust-core: access outside the loader",
    );
  });

  it("keeps the locator test from reading the located artifact", () => {
    expect(checkTree(one("src/adapters/bb/rust-core.test.ts", "fs.readFile(locateRustCoreArtifact(import.meta.url)!)"))).toContain(
      "src/adapters/bb/rust-core.test.ts: rust-core: access outside the loader",
    );
  });
});

// T687: independent literals from PR-03. Check the Rust diagnostic even
// where a separate rule also rejects the file (notably src/core/x.ts).
describe("PR-03: closed contract", () => {
  const other = "src/adapters/bb/other.ts";
  const loader = "src/adapters/bb/rust-core.ts";
  const fixture = "src/adapters/bb/rust-core.test.ts";
  const composition = "src/composition/x.ts";
  const codec = "src/adapters/bb/strict-json.ts";
  const reject = (file: string, source: string) => {
    expect(checkTree(one(file, source))).toContain(`${file}: rust-core: access outside the loader`);
  };
  const rejectJson = (source: string) => {
    expect(checkTree(one(loader, source))).toContain("src/adapters/bb/rust-core.ts: rust-core: use the strict codec");
  };

  it.each([
    ["W01", "src/core/x.ts", "WebAssembly.instantiate(b)"],
    ["W01", "src/ui/x.ts", "WebAssembly.instantiate(b)"],
    ["W01", composition, "WebAssembly.instantiate(b)"],
    ["W01", other, "WebAssembly.instantiate(b)"],
    ["W02", "src/core/domain/x.ts", "WebAssembly.compile(b)"],
    ["W03", other, "new WebAssembly.Instance(m)"],
    ["W04", other, "globalThis.WebAssembly"],
    ["W05", other, "globalThis[\"WebAssembly\"]"],
    ["W06", other, "const {WebAssembly:W}=globalThis"],
    ["W07", other, "globalThis[\"Web\"+\"Assembly\"]"],
    ["W08", other, "const a=\"Web\",b=\"Assembly\";globalThis[a+b]"],
    ["W09", other, "const a=\"Web\";globalThis[`${a}Assembly`]"],
    ["W10", other, "globalThis[\"Web\".concat(\"Assembly\")]"],
    ["W11", other, "globalThis[[\"Web\",\"Assembly\"].join(\"\")]"],
    ["W12", other, "const parts=[\"Web\",\"Assembly\"] as const; globalThis[parts.join(\"\")]"],
    ["W13", other, "const k={a:\"Web\"} as const;globalThis[k.a+\"Assembly\"]"],
    ["W14", other, "const key=\"Web\",tail=\"Assembly\",o={key,tail};globalThis[o.key+o.tail]"],
    ["P01", other, "const p=\"native/imperium-core.wasm\""],
    ["P02", other, "import \"x.wasm\""],
    ["P03", other, "import(\"./x.wasm?url\")"],
    ["P04", other, "require(\"./x.wasm#v\")"],
    ["P05", other, "new URL(\"../../native/imperium-core.wasm\",import.meta.url)"],
    ["P06", other, "fs.readFile(\"native/BUILD-INFO.json\")"],
    ["P07", other, "fs.readFile(\"native\\\\BUILD-INFO.json\")"],
    ["P08", other, "\"na\"+\"tive/imp\"+\"erium-core.wa\"+\"sm\""],
    ["P09", other, "const a=\"native\",b=\"/imperium-core.wa\",c=\"sm\";fs.readFile(a+b+c)"],
    ["P10", other, "const a=\"imperium-core.\",b=\"wasm\";fs.readFile(a+b)"],
    ["P11", other, "const dir=\"native\";fs.readFile(dir.concat(\"/imperium-core.\",\"wasm\"))"],
    ["P12", other, "fs.readFile(join(\"native\",[\"imperium-core\",\"wasm\"].join(\".\")))"],
    ["P13", other, "readFileSync(join(\"native\",\"imperium-core.wasm.sha256\"))"],
    ["P14", other, "fs.readFile(path.join(\"native\",\"BUILD-INFO.json\"))"],
    ["P15", other, "const base=\"imperium-core\",ext=\"wasm\";fs.readFile([\"native\",base+\".\"+ext].join(\"/\"))"],
    ["P16", other, "fs.readFile(\"/native/imperium-core.wasm\")"],
    ["P16", fixture, "fs.readFile(\"/native/imperium-core.wasm\")"],
    ["P17", other, "fs.readFile(join(\"/native/imperium-core.wasm\"))"],
    ["P17", fixture, "fs.readFile(join(\"/native/imperium-core.wasm\"))"],
    ["P18", other, "fs.readFile(join(\"native\",\"imperium-core\",\"x\").replace(\"/x\",\".wa\"+\"sm\"))"],
    ["P19", other, "fs.readFile(`${root}/native/${file}`)"],
  ] as const)("%s %s %s", (_id, file, source) => {
    reject(file, source);
    expect(checkTree(one(loader, source))).toEqual([]);
  });

  it.each([
    ["I01", other, "import {createRustCore} from \"./rust-core.ts\""],
    ["I02", other, "import {locateRustCoreArtifact as find} from \"./rust-core\";fs.readFile(find(url))"],
    ["I03", other, "fs.readFile(locateRustCoreArtifact(url)!)"],
    ["I03", fixture, "fs.readFile(locateRustCoreArtifact(url)!)"],
    ["I04", other, "export * from \"./rust-core\""],
    ["I05", other, "export {createRustCore} from \"./rust-core.ts\""],
    ["I06", composition, "import {createRustCore} from \"../adapters/bb/rust-core.ts\";export {createRustCore}"],
    ["I07", composition, "import {createRustCore as c} from \"../adapters/bb/rust-core.ts\";export {c as make}"],
    ["I08", other, "import(\"./rust-core.ts\")"],
    ["I09", other, "require(\"./rust-core\")"],
  ] as const)("%s %s %s", (_id, file, source) => {
    reject(file, source);
  });

  it.each([
    ["J01", "JSON.stringify({abi:1,schema:1,op:\"echo\",payload:null})"],
    ["J02", "const msg={abi,schema,op,payload};JSON.stringify(msg)"],
    ["J03", "const msg={[\"abi\"]:1,schema:1,op:\"echo\",payload:null};JSON.stringify(msg)"],
    ["J04", "const k=\"a\"+\"bi\";JSON.stringify({[k]:1,schema:1,op:\"echo\",payload:null})"],
    ["J05", "const h={abi:1,schema:1};const m={...h,op:\"echo\",payload:null};JSON.stringify(m)"],
    ["J06", "JSON.stringify({abi:1,schema:1,ok:true,result:0})"],
    ["J07", "JSON.stringify({abi:1,schema:1,ok:false,error:{}})"],
    ["J08", "const body='{\"abi\":1,\"schema\":1,\"ok\":true,\"result\":null}';JSON.parse(body)"],
    ["J09", "const a='{\"abi\":1,\"schema\":1,\"ok\":false,\"error\":{}}';const b=a;JSON.parse(b)"],
    ["J10", "const bytes=new TextEncoder().encode('{\"abi\":1,\"ok\":true,\"result\":null,\"schema\":1}');const body=new TextDecoder().decode(bytes);JSON.parse(body)"],
    ["J11", "const coreResponse='{\"abi\":1,\"schema\":1,\"ok\":true,\"result\":0}';JSON.parse(coreResponse)"],
    ["J12", "const coreRequest={abi:1,schema:1,op:\"echo\",payload:null};JSON.stringify(coreRequest)"],
    ["J13", "const x=encoder.encode('{\"abi\":1,\"schema\":1,\"ok\":true,\"result\":0}');JSON[\"parse\"](decoder.decode(x))"],
    ["J14", "const m={abi:1,schema:1,op:\"echo\",payload:null};JSON.stringify(m.payload)"],
  ] as const)("%s %s", (_id, source) => {
    reject(other, source);
    reject("server.ts", source);
    rejectJson(source);
  });

  it.each([
    ["J15", "JSON.parse(x)"],
    ["J16", "JSON.stringify({theme:\"light\"})"],
  ] as const)("%s %s", (_id, source) => {
    rejectJson(source);
  });

  it.each([
    ["G01", other, "const response=await fetch(url);JSON.parse(await response.text())"],
    ["G02", other, "const coreResponse=await fetch(url);JSON.parse(await coreResponse.text())"],
    ["G03", other, "async function f(coreResponse:Response){return JSON.parse(await coreResponse.text())}"],
    ["G04", other, "const request={url:\"/health\"};JSON.stringify(request)"],
    ["G05", other, "JSON.stringify({coreResult:\"http\",url:\"/health\"})"],
    ["G06", other, "JSON.stringify({schema:2,theme:\"light\",locale:\"ru\"})"],
    ["G07", other, "JSON.parse(localStorage.getItem(\"prefs\")??\"{}\")"],
    ["G08", other, "const settings={abi:1,enabled:false};JSON.stringify(settings)"],
    ["G09", other, "const response={ok:true,result:\"saved\"};JSON.stringify(response)"],
    ["G10", other, "console.log(JSON.stringify({level:\"info\",op:\"save\",payload:null}))"],
    ["G11", other, "logger.warn(JSON.stringify({error:e.message,ok:false}))"],
    ["G12", other, "const headers={Accept:\"application/json\"};JSON.stringify(headers)"],
    ["G13", other, "const body=await fetch(url).then(r=>r.text());JSON.parse(body)"],
    ["G14", other, "JSON.stringify({abi:1,schema:1,core_version:\"1\"})"],
    ["G15", other, "const x=y,y=x;JSON.parse(x)"],
    ["G16", other, "const body={abi,schema,op,payload};function f(body:string){JSON.parse(body)}"],
    ["G17", other, "JSON.parse(settings);JSON.stringify(config); // WebAssembly"],
    ["G18", composition, "import {createRustCore} from \"../adapters/bb/rust-core.ts\""],
    ["G19", loader, "strictParse(bytes);strictEncode(msg)"],
    ["G19", codec, "strictParse(bytes);strictEncode(msg)"],
    ["G20", other, "JSON.stringify({abi:1,schema:1,url:\"/health\"})"],
  ] as const)("%s %s %s", (_id, file, source) => {
    expect(checkTree(one(file, source))).toEqual([]);
  });


  it.each([
    'import {join as build} from "node:path"; readFileSync(build("native","BUILD-INFO.json"))',
    'const o={k:"Web"};globalThis[o["k"]+"Assembly"]',
    'const a="Web",b=a,c=b,d=c,e=d,f=e,g=f;globalThis[(g as string)+"Assembly"]',
    `const k="par"+"se";JSON[k]('{"abi":1,"schema":1,"ok":false,"error":{}}')`,
    'import {createRustCore} from "./x/../rust-core.js"',
    'type Core = import("./rust-core.ts").RustCore',
    'import {join} from "node:path";import {readFileSync} from "node:fs";readFileSync(join("native","imperium-core.wasm.sha256"))',
    'const p="Web",q="Assembly";globalThis[p.concat(q)]',
    'const m={abi:1,schema:1,ok:false,error:{}}; JSON.stringify(m["error"])',
    'const p="NATIVE\\\\BUILD-INFO.JSON"',
  ])("rejects static variants: %s", (source) => reject(other, source));

  it.each([
    'import * as core from "../adapters/bb/rust-core.ts"',
    'import {RustCoreError} from "../adapters/bb/rust-core.ts"',
    'import("../adapters/bb/rust-core.ts")',
    'import {createRustCore as c} from "../adapters/bb/rust-core.js"; export default c',
  ])("restricts composition: %s", (source) => reject(composition, source));

  it.each([
    "JSON.parse(coreResponse); JSON.stringify(coreRequest)",
    "JSON.stringify({nested:{abi,schema,op,payload}})",
    "JSON.stringify(config, {abi,schema,op,payload})",
    'const k="Web";function f(k:string){globalThis[k+"Assembly"]}',
  ])("ignores absent provenance: %s", (source) => expect(checkTree(one(other, source))).toEqual([]));

  it("limits the server exception to a named factory import", () => {
    const source = 'import {createRustCore as create} from "./src/adapters/bb/rust-core.js"';
    // C-BND-1 independently limits server.ts to composition.
    expect(checkTree(one("server.ts", source)).filter((line) => line.includes("rust-core:"))).toEqual([]);
    reject("server.ts", source + "; export {create}");
  });

  it("allows JSON inside the strict codec", () => {
    expect(checkTree(one(codec, "JSON.stringify({abi,schema,op,payload})"))).toEqual([]);
  });
});
