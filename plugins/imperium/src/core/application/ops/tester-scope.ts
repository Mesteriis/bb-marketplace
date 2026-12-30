// Отказ вердикта `pass` тестировщику, изменившему не только тесты (hot1, T1575). Сверку с рабочей копией делает транспорт
// инструмента: ей нужен host; вершину карточки от таких изменений отдельно держит исполнитель шага.
import { copyChangeLocation, KEPT_GLOBS, type CopyChange } from "../../domain/test-files.ts";
import { operationError } from "../errors.ts";
import type { ResultError } from "../result.ts";

/** Столько путей называется поимённо: отказ читает модель. */
const SHOWN = 20;
/** До стольких файлов команды называют по именам; сверх — перечень берут из git. */
const RESTORED = 50;

export const shownFiles = (files: readonly string[]): string =>
  (files.length > SHOWN ? `${files.slice(0, SHOWN).join(", ")} и ещё ${files.length - SHOWN}` : files.join(", "));

const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;

const COMPARED = "git diff -z --no-renames";

/**
 * Полный перечень лишнего — из самого git, а не каталогом: отбор делают его же шаблоны, поэтому свои новые тесты и дописанное
 * в тесты автора остаются. Без `grep`: в оболочке исполнителя он бывает подменён.
 */
function fromGit(head: string): string {
  const skipped = KEPT_GLOBS.map((glob) => `':(exclude,glob)${glob}'`).join(" ");
  const locks = KEPT_GLOBS.filter((glob) => /lock|go\.sum|bun\.lockb/.test(glob)).map((glob) => `':(exclude,glob)${glob}'`).join(" ");
  return [
    `set -- ${skipped}`,
    `git ls-files -z --others --exclude-standard -- "$@" | xargs -0 rm -f --`,
    "{",
    // Удалённое — всё, включая тесты; изменённое и новое — вне тестов; из тестов автора — те, где что-то убрано.
    `  ${COMPARED} --name-only --diff-filter=D ${head}`,
    `  ${COMPARED} --name-only --diff-filter=AMT ${head} -- "$@"`,
    `  ${COMPARED} --numstat --diff-filter=MT --ignore-space-at-eol ${head} -- ${locks} | tr '\\0' '\\n' | awk -F'\\t' '$2 != "0" {print $3}' | tr '\\n' '\\0'`,
    `} | git --literal-pathspecs restore --source=${head} --staged --worktree --pathspec-from-file=- --pathspec-file-nul`,
  ].join("\n");
}

/**
 * Команды от вершины карточки: годятся и при незакоммиченном, и после нескольких своих коммитов. Коммитить после них не
 * нужно: копию зафиксирует Империум. Своих новых тестов тестировщика они не трогают.
 */
function restore(head: string, outside: readonly CopyChange[]): string {
  if (outside.length > RESTORED) {
    const marked = outside.filter((change) => change.line !== undefined);
    const commands = [fromGit(head)];
    for (let index = 0; index < marked.length; index += RESTORED) {
      commands.push(restoreNamed(head, marked.slice(index, index + RESTORED)));
    }
    return commands.join("\n");
  }
  return restoreNamed(head, outside);
}

function restoreNamed(head: string, outside: readonly CopyChange[]): string {
  const kept = outside.filter((change) => change.kind !== "new").map((change) => quoted(change.path)).join(" ");
  const fresh = outside.filter((change) => change.kind === "new").map((change) => quoted(change.path)).join(" ");
  return [
    ...(kept === "" ? [] : [`git --literal-pathspecs restore --source=${head} --staged --worktree -- ${kept}`]),
    ...(fresh === "" ? [] : [`git --literal-pathspecs rm -r -q -f --cached --ignore-unmatch -- ${fresh}`, `rm -rf -- ${fresh}`]),
  ].join("\n");
}

export const testerScope = (head: string, outside: readonly CopyChange[]): ResultError =>
  operationError("tester_scope", { files: shownFiles(outside.map(copyChangeLocation)), restore: restore(head, outside) });
