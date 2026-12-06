// Review after 4e9d8002, finding 2: LEDGER_PDF_TEXT_CHILD set in a shell must not turn a process that loads the plugin into the
// PDF text child (it would answer «ready» over IPC and wait for a request). The child is the one the parent forks with its
// own argument; the variable alone is not enough.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const module = fileURLToPath(new URL("../../src/adapters/bb/payroll/pdf-text.ts", import.meta.url));

test("LEDGER_PDF_TEXT_CHILD=1 в окружении процесса с IPC: модуль загружается, но ребёнком разбора PDF не становится", async () => {
  const child = fork(module, [], { execArgv: ["--disable-warning=ExperimentalWarning"], stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { ...process.env, LEDGER_PDF_TEXT_CHILD: "1" } });
  const messages: unknown[] = [];
  child.on("message", message => messages.push(message));
  const code = await new Promise<number | null>(resolve => {
    const timer = setTimeout(() => { child.kill(); resolve(-1); }, 10_000);
    child.on("exit", exitCode => { clearTimeout(timer); resolve(exitCode); });
  });
  assert.deepEqual([messages, code], [[], 0]);
});
