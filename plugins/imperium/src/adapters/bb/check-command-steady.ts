import { namedTestFailures } from "../../core/domain/check-digest.ts";
import { cardCheckWords } from "../../core/domain/pipeline-check-words.ts";
import type { CommandRun } from "../../core/ports/file-check.ts";

type Run = Pick<CommandRun, "exitCode" | "timedOut" | "tail" | "durationMs" | "missing" | "digest">;

/** Повтор снимает случайные сбои. Для сравнения с исходным коммитом нужен подтверждённый повтор. */
export async function steady<T extends Run>(run: () => Promise<T>): Promise<T> {
  const first = await run();
  if (first.exitCode === null || first.exitCode === 0 || first.timedOut || first.missing) return first;
  const second = await run();
  if (second.exitCode === null) return { ...withoutComparison(first), timedOut: second.timedOut || first.timedOut };
  const durationMs = first.durationMs + second.durationMs;
  if (second.exitCode !== 0) {
    const found = namedTestFailures(first.digest, first);
    const repeated = namedTestFailures(second.digest, second);
    const names = [...new Set([...found, ...repeated])];
    if (!found.length || !repeated.length || !second.digest || first.digest?.tool !== second.digest.tool || second.missing || names.length > 210) {
      const other = withoutComparison(second);
      const note = found.length ? `${cardCheckWords.firstRun}\n${found.join("\n").slice(0, 1000)}` : "";
      const tail = note ? [other.tail, note].filter(Boolean).join("\n\n") : other.tail;
      const digest = note && other.digest ? { ...other.digest, more: [...found, ...other.digest.more].slice(0, 200) } : other.digest;
      return { ...other, durationMs, tail, ...(digest === undefined ? {} : { digest }) };
    }
    const extra = found.filter(name => !repeated.includes(name));
    return { ...second, durationMs, digest: { ...second.digest, testFailures: names,
      comparisonRepeated: true,
      more: [...extra, ...second.digest.more].slice(0, 200),
    } };
  }
  const names = first.digest?.failures.map(({ name }) => name).join("; ").slice(0, 1_000);
  return { ...second, durationMs, tail: `Нестабильная проверка: первый запуск упал с кодом ${first.exitCode}${names ? ` (${names})` : ""}, повтор прошёл.\n${second.tail}` };
}

function withoutComparison<T extends Run>(run: T): T {
  if (!run.digest?.testFailures) return run;
  const { testFailures: _names, comparisonVersion: _version, comparisonRepeated: _repeated, ...digest } = run.digest;
  return { ...run, digest };
}
