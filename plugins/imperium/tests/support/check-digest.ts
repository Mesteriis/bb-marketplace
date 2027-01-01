import type { CheckDigestRenderer } from "../../src/core/domain/check-digest.ts";

// Двойник порта: пакет и возврат проверяют передачу полных ошибок и собственный предел.
export const renderCheckFixture: CheckDigestRenderer = (command, _end, digest) =>
  [command, ...digest.failures.map(({ name, text }) => name + "\n" + text), ...digest.more].join("\n");

/** Вывод одного запуска Vitest для настоящего check.run без установки пакетов в исходную копию. */
export function vitestFailures(...names: string[]): string {
  return [" RUN  v5.1.2 /work", "", ` ❯ api.test.ts (${names.length} tests | ${names.length} failed) 8ms`, "",
    `⎯⎯⎯ Failed Tests ${names.length} ⎯⎯⎯`, "",
    ...names.flatMap((name, i) => [` FAIL  api.test.ts > ${name}`, "AssertionError: API unavailable", "",
      ` ❯ api.test.ts:${i + 1}:1`, "", "⎯⎯⎯", ""]),
    " Test Files  1 failed (1)", `      Tests  ${names.length} failed (${names.length})`, "   Start at  15:52:05",
    "   Duration  416ms (tests 100%)", ""].join("\n");
}
