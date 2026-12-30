import type { CheckDigestRenderer } from "../../src/core/domain/check-digest.ts";

// Двойник порта: пакет и возврат проверяют передачу полных ошибок и собственный предел.
export const renderCheckFixture: CheckDigestRenderer = (command, _end, digest) =>
  [command, ...digest.failures.map(({ name, text }) => name + "\n" + text), ...digest.more].join("\n");
