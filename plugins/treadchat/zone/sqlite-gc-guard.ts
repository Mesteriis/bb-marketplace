// Test-only. Node 24's node::ObjectWrap destructor calls RemoveEnvironmentCleanupHook, which asserts that
// the isolate has a current Node context. V8 finalizes a better-sqlite3 Statement that nothing references
// anymore from inside a garbage collection triggered by an allocation, where that context is absent, and the
// process aborts with "Assertion failed: (env) != nullptr". The SDK's fake host (and its real storage) runs
// db.pragma(), which prepares a Statement and drops it at once, so any test file that opens
// bb.storage.database() and allocates enough crashed its vitest worker mid-run. This keeps every Statement
// the file creates reachable until the process exits (where Node tears the wraps down in order).
import Database from "better-sqlite3";

const pinned: unknown[] = [];
let installed = false;

export function pinSqliteStatements(): void {
  if (installed) return;
  installed = true;
  const proto = Database.prototype as unknown as {
    prepare: (...args: unknown[]) => unknown;
    pragma: (source: string, options?: { simple?: boolean }) => unknown;
  };
  const prepare = proto.prepare;
  proto.prepare = function (this: unknown, ...args) {
    const statement = prepare.apply(this, args);
    pinned.push(statement);
    return statement;
  };
  // The stock pragma() prepares through the native handle, past prepare(), and so past the pin above. A setter
  // (`name = value`) goes through exec(), which keeps no Statement; its result row is not returned.
  proto.pragma = function (
    this: { exec(sql: string): unknown; prepare(sql: string): { pluck(): { get(): unknown }; all(): unknown } },
    source,
    options,
  ) {
    if (source.includes("=")) {
      this.exec(`PRAGMA ${source}`);
      return [];
    }
    const statement = this.prepare(`PRAGMA ${source}`);
    return options?.simple === true ? statement.pluck().get() : statement.all();
  };
}
