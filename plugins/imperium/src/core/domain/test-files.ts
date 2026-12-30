// Что в проекте считается тестами и что тестировщик вправе менять в проверяемой работе (hot1, T1575): только добавлять —
// новые файлы тестов и новые строки в них. Замок зависимостей переписывает установка перед прогоном.

/** Что стало с файлом против вершины карточки: `reduced` — из прежнего что-то убрано или переписано. */
export type ChangeKind = "new" | "extended" | "reduced" | "deleted";

export interface CopyChange {
  readonly path: string;
  readonly kind: ChangeKind;
  readonly line?: number | undefined;
}

export const copyChangeLocation = ({ path, line }: CopyChange): string => line === undefined ? path : `${path}:${line}`;

const DIRECTORIES: ReadonlySet<string> = new Set(["test", "tests", "__tests__", "__mocks__", "__fixtures__", "testdata"]);
/** `e2e` — каталог в корне проекта или пакета: под `src/` и `cmd/` это код приложения. */
const SOURCES: ReadonlySet<string> = new Set(["src", "cmd"]);
/** `*Test.*` — тест только там, где так их называют: `SpeedTest.tsx` — обычный компонент. */
const NAMES: readonly RegExp[] = [
  /_test\./, /\.test\./, /-test\./, /\.spec\./, /\.cy\./, /^test_.*\./, /_spec\.rb$/, /^conftest\.py$/, /Tests?\.(?:java|kt|kts|cs|php|swift)$/,
];
const LOCKS: ReadonlySet<string> = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "bun.lockb", "go.sum"]);

const isLock = (name: string): boolean => LOCKS.has(name) || name.endsWith(".lock");
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const inTests = (parts: readonly string[]): boolean =>
  parts.some((part, at) => DIRECTORIES.has(part) || (part === "e2e" && !parts.slice(0, at).some((one) => SOURCES.has(one))));

/** `path` — от корня репозитория, разделитель `/`. `fixtures` считается только внутри каталога тестов. */
export function isTestFile(path: string): boolean {
  const name = nameOf(path);
  return inTests(path.split("/").slice(0, -1)) || NAMES.some((pattern) => pattern.test(name)) || isLock(name);
}

/**
 * Всё, что может быть тестом тестировщика, шаблонами git (`:(glob)`), с запасом: команды восстановления это не трогают. Что
 * из этого на деле лишнее (`e2e` под `src/`), назовёт следующая сверка. Сюда же каталоги пакетов — они не его изменения.
 */
export const KEPT_GLOBS: readonly string[] = [
  ...[...DIRECTORIES, "e2e", "node_modules", ".venv", "venv", "__pycache__"].map((directory) => `**/${directory}/**`),
  ...["*_test.*", "*.test.*", "*-test.*", "*.spec.*", "*.cy.*", "test_*.*", "*_spec.rb", "conftest.py", "*.pyc", ".DS_Store", "*.lock"].map((name) => `**/${name}`),
  ...["java", "kt", "kts", "cs", "php", "swift"].flatMap((extension) => [`**/*Test.${extension}`, `**/*Tests.${extension}`]),
  ...[...LOCKS].map((name) => `**/${name}`),
];

const allowed = ({ path, kind }: CopyChange): boolean =>
  (isLock(nameOf(path)) ? kind !== "deleted" : isTestFile(path) && (kind === "new" || kind === "extended"));

/** Изменения, которых у тестировщика быть не должно. */
export const outsideTests = <T extends CopyChange>(changes: readonly T[]): T[] => changes.filter((change) => !allowed(change));

/** Манифесты и настройки, от которых зависит запуск и отбор проверок в рабочей копии. */
const CHECK_CONFIG = /^(?:package\.json|(?:gnu)?makefile|justfile|taskfile\.ya?ml|(?:pyproject|cargo)\.toml|(?:pytest|tox|setup)\.(?:ini|cfg)|go\.(?:mod|work)|pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|(?:vite|vitest|jest|playwright|cypress|webpack|babel)\.config\..+|(?:tsconfig|phpunit)(?:\..+)?\.(?:json|xml))$/i;

const COMMAND_WORDS = /'[^'\r\n]*'|"(?:\\.|[^"\\\r\n])*"|#[^\r\n]*|[;&|\r\n]+|[^\s;&|'"<>]+/g;
const SEPARATOR = /^[;&|\r\n]+$/;
const INTERPRETER = /^(?:sh|bash|dash|zsh|node|nodejs|tsx|ts-node|python(?:\d+(?:\.\d+)?)?|ruby|perl|php)$/;
const OWN_PATH = /^(?![-/~])[^$*?{}()\\\x60]+$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z_0-9]*=/;

const unquote = (word: string): string => /^(['"]).*\1$/.test(word) ? word.slice(1, -1) : word;

function scriptFlags(executable: string): RegExp {
  if (/^(?:node|nodejs)$/.test(executable)) return /^(?:--test|--)$/;
  if (/^(?:sh|bash|dash|zsh)$/.test(executable)) return /^-(?:-|[eux]+)$/;
  if (executable.startsWith("python")) return /^-(?:-|[BEIOsSu]+)$/;
  return /^--$/;
}

function relativeScript(word: string | undefined): string | undefined {
  const path = word === undefined ? "" : unquote(word);
  if (!OWN_PATH.test(path)) return undefined;
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  return parts.includes("..") ? undefined : parts.join("/");
}

function literalScript(words: readonly string[]): string | undefined {
  const start = words.findIndex((word) => !ASSIGNMENT.test(word));
  if (start === -1) return undefined;
  const binary = unquote(words[start]!);
  const executable = nameOf(binary);
  if (!INTERPRETER.test(executable)) return binary.includes("/") ? relativeScript(binary) : undefined;
  const flags = scriptFlags(executable);
  return relativeScript(words.slice(start + 1).find((word) => !flags.test(word)));
}

/** Только буквальные пути в самих командах карточки. Содержимое скриптов не разбирается. */
function commandScripts(commands: readonly string[]): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const command of commands) {
    let words: string[] = [];
    for (const word of [...(command.match(COMMAND_WORDS) ?? []), ";"]) {
      if (word.startsWith("#")) continue;
      if (!SEPARATOR.test(word)) {
        words.push(word);
        continue;
      }
      const path = literalScript(words);
      if (path) paths.add(path);
      words = [];
    }
  }
  return paths;
}

/** Специалист может менять код и добавлять тесты. Старые тесты и настройки запуска проверки защищены. */
export function specialistScope(changes: readonly CopyChange[], commands: readonly string[]): CopyChange[] {
  const scripts = commandScripts(commands);
  return changes.filter((change) => {
    const name = nameOf(change.path);
    if (CHECK_CONFIG.test(name)) return true;
    if (scripts.has(change.path) && change.kind !== "new") return true;
    return isTestFile(change.path) && !allowed(change);
  });
}
