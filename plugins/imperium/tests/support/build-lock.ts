// Межпроцессная блокировка «не больше одной сборки на ключ» (PR-04b, QA T1207). Только синхронный код: сборка артефакта
// идёт через execFileSync, поэтому владелец не может обновлять отметку жизни — живость определяется по его pid.
//
// Блокировка — каталог с файлами поколений `0`, `1`, …; действует старший. Чужой файл не удаляется, пока идёт спор за
// блокировку: над погибшим владельцем создаётся следующее поколение, и из двух претендентов выигрывает ровно один.
// Иначе второй претендент мог бы удалить уже новую блокировку первого. Файл появляется сразу с содержимым (link).
//
// Неудача сборки записывается в файл рядом: ждавшие и остальные процессы того же запуска получают тот же текст без
// повторной сборки. Новый запуск пробует снова, поэтому исправленный код красным не остаётся.
import { randomBytes } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface BuildOnceOptions {
  readonly lockDir: string;
  /** Результат уже опубликован: ждать и собирать нечего. */
  readonly isDone: () => boolean;
  readonly build: () => void;
  /** Сколько ждать чужую живую сборку, прежде чем упасть с понятной ошибкой. */
  readonly timeoutMs: number;
  readonly pollMs: number;
  /** Где помнить неудачу и чей это запуск. */
  readonly failure: FailureMemo;
}

export interface FailureMemo {
  readonly file: string;
  readonly run: string;
}

/** Старше этого блокировка считается брошенной, даже если pid занят (номер мог достаться другому процессу). */
const STALE_MS = 30 * 60_000;

export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const hasCode = (error: unknown, code: string): boolean => error instanceof Error && "code" in error && error.code === code;

function generations(lockDir: string): number[] {
  return readdirSync(lockDir).filter((name) => /^\d+$/.test(name)).map(Number).sort((a, b) => a - b);
}

/** `EPERM` означает, что процесс есть, но не наш: он жив. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !hasCode(error, "ESRCH");
  }
}

/** Владелец поколения, если блокировка действует. Нет pid в файле — нет и владельца. Исчезнувший файл — блокировку сняли. */
function holder(file: string): number | undefined {
  try {
    const pid = Number(readFileSync(file, "utf8"));
    const age = Date.now() - statSync(file).mtimeMs;
    // Пустой или испорченный файл: `kill(0, 0)` отвечал бы за всю группу процессов.
    return Number.isSafeInteger(pid) && pid > 0 && age < STALE_MS && alive(pid) ? pid : undefined;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

/** Создаёт файл поколения сразу с pid; `false` — это поколение уже занял другой. */
function claim(lockDir: string, generation: number): boolean {
  const draft = join(lockDir, `draft-${process.pid}`);
  writeFileSync(draft, String(process.pid));
  try {
    linkSync(draft, join(lockDir, String(generation)));
    return true;
  } catch (error) {
    if (hasCode(error, "EEXIST")) return false;
    throw error;
  } finally {
    rmSync(draft, { force: true });
  }
}

/** Снимает свою блокировку и остатки погибших владельцев под ней. */
function release(lockDir: string, own: number): void {
  for (const generation of generations(lockDir)) {
    if (generation <= own) rmSync(join(lockDir, String(generation)), { force: true });
  }
}

/** Текст неудачи, если она этого запуска или случилась, пока вызывающий уже ждал (`since`). */
function failureOf({ file, run }: FailureMemo, since: number): string | undefined {
  try {
    const failure = JSON.parse(readFileSync(file, "utf8")) as { run: string; at: number; message: string };
    return failure.run === run || failure.at >= since ? failure.message : undefined;
  } catch (error) {
    if (hasCode(error, "ENOENT") || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** Сборка под взятой блокировкой. Неудача записывается ДО освобождения: следующий владелец её уже увидит. */
function buildOwned({ isDone, build, failure }: BuildOnceOptions, since: number): void {
  // Повторная проверка под блокировкой: прежний владелец мог опубликовать результат или упасть и уйти.
  if (isDone()) return;
  const recorded = failureOf(failure, since);
  if (recorded !== undefined) throw new Error(recorded);
  try {
    build();
  } catch (error) {
    const draft = `${failure.file}.${process.pid}`;
    writeFileSync(draft, JSON.stringify({ run: failure.run, at: Date.now(), message: error instanceof Error ? error.message : String(error) }));
    renameSync(draft, failure.file);
    throw error;
  }
}

/** Выполняет `build` не более чем в одном процессе одновременно; остальные ждут результат или его неудачу. */
export function buildOnce(options: BuildOnceOptions): void {
  const { lockDir, isDone, timeoutMs, pollMs } = options;
  if (isDone()) return;
  const since = Date.now();
  mkdirSync(lockDir, { recursive: true });
  while (!isDone()) {
    const current = generations(lockDir).at(-1);
    const owner = current === undefined ? undefined : holder(join(lockDir, String(current)));
    const next = (current ?? -1) + 1;
    if (owner === undefined && claim(lockDir, next)) {
      try {
        buildOwned(options, since);
      } finally {
        release(lockDir, next);
      }
      return;
    }
    if (Date.now() > since + timeoutMs) {
      throw new Error(`Не дождались сборки артефакта за ${timeoutMs} мс: блокировку держит процесс ${owner ?? "(неизвестен)"}. Если такой сборки нет, удалите каталог ${lockDir}`);
    }
    sleepSync(pollMs);
  }
}

/** Свои каталоги сборки и подготовки артефакта `published`: имя несёт pid владельца, по нему узнаётся сирота. */
export function scratchDirs(published: string): { readonly work: string; readonly staging: string } {
  const unique = `${process.pid}-${randomBytes(4).toString("hex")}`;
  return { work: `${published}.build-${unique}`, staging: `${published}.stage-${unique}` };
}

/** Точное имя из `scratchDirs` для артефакта `imperium-core-<16 hex>`; первая группа — pid владельца. */
const SCRATCH = /^imperium-core-[0-9a-f]{16}\.(?:build|stage)-([1-9]\d*)-[0-9a-f]{8}$/;
/** Моложе этого каталог не трогается даже без живого владельца. */
const ORPHAN_AGE_MS = 60_000;

/** Настоящий каталог (не симлинк) своего пользователя, старше порога, с именем из `scratchDirs` и мёртвым владельцем. */
function orphaned(root: string, name: string, uid: number | undefined): boolean {
  const pid = SCRATCH.exec(name)?.[1];
  if (pid === undefined) return false;
  const info = lstatSync(join(root, name), { throwIfNoEntry: false });
  if (info === undefined || !info.isDirectory() || info.uid !== uid) return false;
  return Date.now() - info.mtimeMs >= ORPHAN_AGE_MS && !alive(Number(pid));
}

/** Выполняет шаг уборки; неудача называется с путём и не мешает запуску. */
function tolerate(path: string, step: () => void): void {
  try {
    step();
  } catch (error) {
    console.warn(`Уборка каталогов сборки, ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Убирает каталоги убитых сборок в `root`; отсутствующий `root` (например, заданный в `TMPDIR`) создаётся. */
export function removeOrphans(root: string, { uid = process.getuid?.() }: { readonly uid?: number } = {}): void {
  tolerate(root, () => {
    mkdirSync(root, { recursive: true });
    for (const name of readdirSync(root)) {
      const path = join(root, name);
      tolerate(path, () => {
        if (orphaned(root, name, uid)) rmSync(path, { recursive: true, force: true });
      });
    }
  });
}
