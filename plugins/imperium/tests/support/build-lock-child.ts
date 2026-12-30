// Дочерний процесс для проверки межпроцессной блокировки сборки (PR-04b): «сборка» — запись в журнал, пауза и файл-результат.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { buildOnce, sleepSync } from "./build-lock.ts";

const [lockDir, result, journal, holdMs, timeoutMs, failureFile, run, failWith] = process.argv.slice(2) as [string, string, string, string, string, string, string, string];

try {
  buildOnce({
    lockDir,
    isDone: () => existsSync(result),
    build: () => {
      appendFileSync(journal, `${process.pid}\n`);
      sleepSync(Number(holdMs));
      if (failWith !== "") throw new Error(failWith);
      writeFileSync(result, "done");
    },
    timeoutMs: Number(timeoutMs),
    pollMs: 20,
    failure: { file: failureFile, run },
  });
  console.log("ok");
} catch (error) {
  console.log(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
export {};
