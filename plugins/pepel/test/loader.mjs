/**
 * Test-only module resolution.
 *
 * Production code imports siblings without an extension (`./roots`), which is
 * what BB's own loader and `bb plugin build` expect and what every other plugin
 * in this workspace does. Bare Node ESM does not resolve those, so the tests
 * register a hook that retries with `.ts` before giving up. Nothing here
 * affects the shipped plugin.
 */
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !specifier.endsWith(".ts")) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});

// better-sqlite3 12 aborts the process on Node 24 when one of its statements
// is garbage-collected (its finalizer finds no current environment), which
// fails a test file whose tests all passed. Tests only: keep every prepared
// statement reachable for the life of the process.
const { default: Database } = await import("better-sqlite3");
const { createRequire } = await import("node:module");
const { cppdb } = createRequire(import.meta.url)("better-sqlite3/lib/util.js");
const statements = [];
let patched = false;
/** Wraps the native `prepare`, where `prepare`, `pragma` and `transaction` all end, on first use. */
function retainStatements(db) {
  if (patched) return;
  patched = true;
  const native = Object.getPrototypeOf(db[cppdb]);
  const prepare = native.prepare;
  native.prepare = function (...args) {
    const statement = prepare.apply(this, args);
    statements.push(statement);
    return statement;
  };
}
for (const method of ["prepare", "pragma", "exec", "transaction"]) {
  const original = Database.prototype[method];
  Database.prototype[method] = function (...args) {
    retainStatements(this);
    return original.apply(this, args);
  };
}
