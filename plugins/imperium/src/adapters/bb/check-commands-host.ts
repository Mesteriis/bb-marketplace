import { steady } from "./check-command-steady.ts";
import { copyBirthFromReflog } from "./request-branch-git.ts";
// К4 (T1575): host-часть проверки командами проекта. Команду называет критерий задачи (план техлида), а не исполнитель; она
// идёт в рабочей копии карточки со сроком, по сроку снимается вместе с потомками. Без оболочки — где строка есть простой
// перечень аргументов. Код здесь исполняемый по замыслу (тесты и сборка проекта), поэтому перечня разрешённых программ нет.
import { createOutputKeeper, digestOf, testWorkers } from "../../../assets/imperium-check.mjs";
import { CheckDigestSchema } from "../../core/domain/check-digest.ts";
import * as processSdk from "@get-bb/plugin-sdk/process";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { servicePlace } from "../../core/domain/service-paths.ts";
import { KeptCopySchema } from "../../core/ports/file-check.ts";
import { installChecker } from "./check-runner-host.ts";
import { cardExcludes } from "./card-excludes.ts";
import { createGitLaunch, workspaceGit, type GitLaunch } from "./projects-repo-facts-host.ts";
import { checkoutCheckCopy, restoreCheckWorkspace, withCheckCopy } from "./check-workspace-restore.ts";
import { endPrevious, runRecord } from "./check-previous-run.ts";
import { collect, killProcess, offspringOf, RUN_MARK, systemProcesses, type Child, type Kill, type Processes } from "./check-processes.ts";
import { cpuTimeCommand } from "./quality-process-time.ts";
import { withoutGitCredentialHelpers } from "./repo-config-policy.ts";

/** Конец вывода обоих потоков, который хранит запись запуска. */
export const TAIL_CHARS = 4000;
/** Host отдаёт с запасом: запись сначала чистят от секретов и только потом обрезают — разрезанный секрет остаётся за краем. */
const SENT_CHARS = 4 * TAIL_CHARS;
const SENT_BYTES = 4 * SENT_CHARS;
export const MAX_COMMAND_CHARS = 2000;
/** Срок одной команды проверки. */
export const CHECK_COMMAND_MS = 10 * 60_000;
const MAX_MS = 30 * 60_000;
const GIT_MS = 30_000;
/** Столько ждут вывод после конца процесса: его мог унаследовать потомок, ушедший в свою группу. */
const DRAIN_MS = 500;
const FIRST_LOOK_MS = 100;
const LOOK_MS = 1000;
const Command = z.string().min(1).max(MAX_COMMAND_CHARS);
const Timeout = z.number().int().positive().max(MAX_MS);
const AttemptId = z.string().min(1).max(128).optional();
const Output = z.strictObject({ exitCode: z.number().int().nullable(), timedOut: z.boolean(), tail: z.string(), durationMs: z.number().int().nonnegative(), missing: z.boolean(), digest: CheckDigestSchema.optional() });

export const checkCommandsContract = {
  installChecker: {
    input: z.strictObject({ text: z.string().min(1).max(512 * 1024), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
    output: z.strictObject({ command: z.string().nullable() }),
  },
  runCheckCommand: {
    input: z.strictObject({ cwd: z.string(), command: Command, timeoutMs: Timeout, attemptId: AttemptId }),
    /** `exitCode` пуст: не запускалась, снята по сроку или сигналом. `missing` — нет самой программы команды. */
    output: Output,
  },
  retryCheckCommands: {
    input: z.strictObject({ cwd: z.string(), head: KeptCopySchema.shape.sha, commands: z.array(Command).min(1).max(500), timeoutMs: Timeout, attemptId: AttemptId, guard: z.boolean().optional() }),
    output: z.strictObject({ runs: z.array(Output).nullable() }),
  },
  cardCheckBase: {
    input: z.strictObject({ cwd: z.string() }),
    output: z.strictObject({ base: KeptCopySchema.shape.sha.nullable() }),
  },
  runBaselineCommand: {
    input: z.strictObject({ cwd: z.string(), head: KeptCopySchema.shape.sha, base: KeptCopySchema.shape.sha, command: Command, timeoutMs: Timeout }),
    output: z.strictObject({ run: Output.nullable() }),
  },
  workspaceState: {
    input: z.strictObject({ cwd: z.string() }),
    output: z.strictObject({ state: z.string().nullable() }),
  },
  /** Вершина копии и тронуто ли отслеживаемое; новые файлы не в счёт. */
  workspaceHead: {
    input: z.strictObject({ cwd: z.string() }),
    output: z.strictObject({ head: z.string().nullable(), changed: z.boolean() }),
  },
  /** Снимок перед восстановлением отслеживаемого. Новое остаётся в копии. */
  restoreWorkspace: {
    input: z.strictObject({ cwd: z.string(), head: KeptCopySchema.shape.sha.optional() }),
    output: z.discriminatedUnion("restored", [
      z.strictObject({ restored: z.literal(false) }),
      z.strictObject({ restored: z.literal(true), kept: KeptCopySchema.optional() }),
    ]),
  },
};

export type CommandOutcome = z.infer<typeof checkCommandsContract.runCheckCommand.output>;
type Ended = Omit<CommandOutcome, "missing">;
type CheckCapture = {
  readonly stdout: (data: Buffer) => void;
  readonly elapsed: (microseconds: number) => void;
  readonly outputDir: string;
  readonly cpuTimeFile?: string;
  readonly background?: (found: boolean) => void;
};

/** Кусок аргумента: пробелы, одинарные кавычки, двойные без подстановок, обычные знаки. */
const PART = /(\s+)|'([^']*)'|"([^"$`\\]*)"|([^\s'"|&;<>()$`\\*?[\]{}~]+)/y;

/** Аргументы команды, когда оболочка ей не нужна; `null` — нужна. */
export function argvOf(command: string): string[] | null {
  const words: string[] = [];
  let word: string | undefined;
  for (PART.lastIndex = 0; PART.lastIndex < command.length;) {
    const found = PART.exec(command);
    if (found === null) return null;
    const [, space, single, double, plain] = found;
    if (space !== undefined) {
      if (space.includes("\n")) return null;
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      // «#» в начале слова — комментарий оболочки.
      if (word === undefined && plain?.startsWith("#")) return null;
      word = (word ?? "") + (single ?? double ?? plain!);
    }
  }
  if (word !== undefined) words.push(word);
  // «ИМЯ=значение» первым словом — присваивание окружения.
  return words.length === 0 || words[0]!.includes("=") ? null : words;
}

/** Конец вывода с целой строки: половина строки могла быть половиной секрета без его имени. */
function ending(bytes: Buffer, dropped: boolean): string {
  const text = bytes.toString("utf8");
  const tail = text.slice(-SENT_CHARS);
  if (!dropped && tail.length === text.length) return tail;
  const line = tail.indexOf("\n");
  return line === -1 ? "" : tail.slice(line + 1);
}

/** По обе стороны пропуска keeper мог оставить строку, оборванную посередине значения. */
function completeOutput(keeper: ReturnType<typeof createOutputKeeper>): string {
  const text = keeper.text();
  if (keeper.dropped() === 0) return text;
  const segments = text.split(/\n(\[Пропущено байт вывода: \d+; строк всего: \d+\])\n/g);
  if (segments.length === 1) return "";
  return segments.map((segment, i) => {
    if (i % 2 !== 0) return segment;
    const firstLine = segment.indexOf("\n");
    const start = i === 0 ? 0 : firstLine < 0 ? segment.length : firstLine + 1;
    const end = i === segments.length - 1 ? segment.length : Math.max(0, segment.lastIndexOf("\n"));
    return segment.slice(start, end);
  }).join("\n");
}

function parseOutput(command: string, ended: Ended, keeper: ReturnType<typeof createOutputKeeper>): Ended {
  try {
    const digest = CheckDigestSchema.safeParse(digestOf(command, ended, completeOutput(keeper))).data;
    return digest === undefined ? ended : { ...ended, digest };
  } catch {
    // Отказ разбора не меняет код выхода состоявшейся проверки.
    return ended;
  }
}

/** Ждёт конца команды: срок и отмена снимают дерево; после любого конца — всё, что от команды осталось. */
function watched(child: Child, command: string, offspring: ReturnType<typeof offspringOf>, timeoutMs: number, signal: AbortSignal, kill: Kill, capture?: CheckCapture): Promise<Ended> {
  const startedAt = performance.now();
  const keeper = createOutputKeeper();
  return new Promise((resolve) => {
    let tail = Buffer.alloc(0);
    let dropped = false;
    let timedOut = false;
    let cancelled = false;
    let exited = false;
    let failure: NodeJS.ErrnoException | undefined;
    let drain: ReturnType<typeof setTimeout> | undefined;
    let looking: ReturnType<typeof setTimeout> | undefined;
    let checkedBackground: Promise<void> | undefined;
    const keep = (chunk: Buffer) => {
      keeper.push(chunk);
      const all = Buffer.concat([tail, chunk]);
      dropped ||= all.length > SENT_BYTES;
      tail = all.subarray(-SENT_BYTES);
    };
    const lookAfter = (ms: number) => {
      looking = setTimeout(() => void offspring.look().then(() => exited || lookAfter(Math.min(2 * ms, LOOK_MS))), ms);
    };
    /** Перечень — до снятия группы: после него родство теряется. */
    const stop = () => void offspring.look().then(() => {
      if (child.pid !== undefined) kill(-child.pid);
      return offspring.sweep();
    });
    const cancel = () => {
      cancelled = true;
      stop();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    /** Нет самой программы — 127, как ответила бы оболочка. `EACCES` отвечает поиск, когда один из каталогов PATH закрыт. */
    const exitCode = (code: number | null): number | null => {
      if (timedOut || cancelled) return null;
      if (failure === undefined) return code;
      return failure.code === "ENOENT" || failure.code === "EACCES" ? 127 : null;
    };
    const settle = (code: number | null) => {
      exited = true;
      clearTimeout(timer);
      clearTimeout(drain);
      clearTimeout(looking);
      signal.removeEventListener("abort", cancel);
      const text = failure?.message ?? ending(tail, dropped);
      // Вверх: прошедшее меньше миллисекунды — не ноль.
      const durationMs = Math.ceil(performance.now() - startedAt);
      const ended = { exitCode: exitCode(code), timedOut, tail: text, durationMs };
      void Promise.resolve(checkedBackground).then(offspring.sweep).then(() =>
        resolve(parseOutput(command, ended, keeper)));
    };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    lookAfter(FIRST_LOOK_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      keep(chunk);
      capture?.stdout(chunk);
    });
    child.stderr?.on("data", keep);
    child.on("error", (error: NodeJS.ErrnoException) => {
      failure = error;
      settle(null);
    });
    child.on("exit", () => {
      capture?.elapsed(Math.ceil((performance.now() - startedAt) * 1000));
      exited = true;
      offspring.ended();
      clearTimeout(looking);
      const stopGroup = () => { if (child.pid !== undefined) kill(-child.pid); };
      if (capture?.background && !timedOut && !cancelled) {
        checkedBackground = offspring.hasRemaining().then(capture.background).finally(stopGroup);
      } else {
        stopGroup();
      }
      drain = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, DRAIN_MS);
    });
    child.on("close", settle);
  });
}

const isDirectory = async (path: string): Promise<boolean> => isAbsolute(path) && (await stat(path).then((found) => found.isDirectory(), () => false));

const PROXY = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"] as const;

/** Команды проверки пишет модель: из окружения владельца — только перечисленное. */
const PASSED = new RegExp(`^(?:${[
  "PATH", "HOME", "USER", "LANG", "LC_[A-Z_]+", "TMPDIR", "SHELL", "XDG_CACHE_HOME", "XDG_CONFIG_HOME",
  "GOPATH", "GOCACHE", "GOMODCACHE", "GOROOT", "GOENV", "GOTOOLCHAIN", "CGO_ENABLED", "GOPRIVATE", "GONOPROXY", "GONOSUMDB", "GOSUMDB",
  "npm_config_cache", "npm_config_prefix", "npm_config_userconfig", "NODE_EXTRA_CA_CERTS",
  ...PROXY, "NO_PROXY", "no_proxy", "GOFLAGS", "JAVA_HOME", "DOCKER_HOST",
].join("|")})$`);

/** `CI` выключает ожидание ввода у средств сборки и тестов. */
const commandEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED.test(name))), CI: "1", GIT_TERMINAL_PROMPT: "0",
  VITEST_MAX_WORKERS: testWorkers(availableParallelism()),
});

function hasProxyCredentials(value: string): boolean {
  const address = value.trim().includes("://") ? value.trim() : "http://" + value.trim();
  const url = URL.parse(address);
  return url === null ? /^[^:/]+:\/\/[^/?#]*@/.test(address) : Boolean(url.username || url.password);
}

function spawnCheck(file: string, args: string[], cwd: string, tools: string, mark: string, outputDir?: string) {
  const toolchain = processSdk.experimental_hostToolchain;
  const env = toolchain.environment(commandEnv());
  env.PATH = [tools, env.PATH].filter(Boolean).join(delimiter);
  if (outputDir !== undefined) env.IMPERIUM_PERF_OUTPUT_DIR = outputDir;
  const excluded = PROXY.filter((name) => hasProxyCredentials(env[name] ?? ""));
  // Пустые значения не дают SDK вернуть прокси из оболочки. Перед запуском программы убираем и их.
  for (const name of excluded) env[name] = "";
  if (excluded.length > 0) {
    const launch = toolchain.command(file, args, { cwd, env });
    file = "/usr/bin/env";
    args = [...excluded.flatMap((name) => ["-u", name]), "--", launch.command, ...launch.args];
    Object.assign(env, launch.env);
  }
  const child = processSdk.experimental_spawnHostProcess(file, args, {
    cwd, env: { ...withoutGitCredentialHelpers(env), [RUN_MARK]: mark }, stdio: ["ignore", "pipe", "pipe"], detached: true,
  });
  return { child, env, proxyExcluded: excluded.length > 0 };
}

/** Без `pipefail` сбой в середине конвейера стал бы «прошло»; оболочка без него исполняет строку как есть. */
const PIPEFAIL = "(set -o pipefail) 2>/dev/null && set -o pipefail\n";

/** Системный head пишет начало; остаток стандартного ввода ограничен по объёму и времени. */
const HEAD_PROGRAM = String.raw`
const { spawnSync } = require("node:child_process");
const { constants } = require("node:os");
const args = process.argv.slice(2);
function readsOnlyStdin() {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") return args.slice(i + 1).every(item => item === "-");
    if (["-n", "-c", "--lines", "--bytes"].includes(arg)) i++;
    else if (!/^(?:-|-[0-9]+|-[nc].+|-[qv]|--(?:lines|bytes)=.+|--quiet|--silent|--verbose)$/.test(arg)) return false;
  }
  return true;
}
const head = spawnSync("/usr/bin/head", args, { stdio: "inherit" });
if (head.error) console.error(head.error.message);
const code = head.status ?? (head.signal ? 128 + (constants.signals[head.signal] ?? 0) : 1);
if (code !== 0 || process.stdin.isTTY || !readsOnlyStdin()) process.exit(code);
const deadline = setTimeout(() => process.exit(0), Number(process.argv[1]));
let bytes = 0;
process.stdin.on("data", chunk => {
  bytes += chunk.length;
  if (bytes >= 512 * 1024 * 1024) process.exit(0);
});
process.stdin.on("end", () => clearTimeout(deadline));
process.stdin.on("error", () => process.exit(1));
`;

const shellWord = (text: string): string => "'" + text.replaceAll("'", "'\\''") + "'";

async function headTools(parent: string, drainMs: number): Promise<string> {
  const dir = await mkdtemp(join(parent, "imperium-check-tools-"));
  try {
    const launcher = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shellWord(process.execPath)} -e ${shellWord(HEAD_PROGRAM)} -- ${drainMs} "$@"\n`;
    await writeFile(join(dir, "head"), launcher, { mode: 0o700 });
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

const notRun = (why: string): CommandOutcome => ({ exitCode: null, timedOut: false, tail: why, durationMs: 0, missing: false });

/** Имя программы команды, как его ищут в PATH; `undefined` — это путь, подстановка или кавычки: судить не по чему. */
function programOf(command: string): string | undefined {
  const word = command.trim().split(/\s+/).find((one) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(one));
  return word !== undefined && /^[A-Za-z0-9_.+-]+$/.test(word) ? word : undefined;
}

/** После `cd` читаем имя до аргументов. Простой префикс с присваиваниями допустим, пока он не меняет `PATH`. */
const PROGRAM_AFTER_CD = /^(?:(?!PATH=)[A-Za-z_]\w*=[\w./:+-]*[ \t]+)*([\p{L}\p{N}_.+-]+)(?=\s|$)/u;

/** Выделяем операторы и признаки составной команды вне кавычек и экранированных знаков. */
const SHELL_CONTROL = /'[^']*'|"(?:[^"\\$`]|\\[^\r\n])*"|\\[^\r\n]|(&&|[;&|<>()$`#{}'"\\\r\n])/g;

const shellControls = (command: string) => [...command.matchAll(SHELL_CONTROL)].filter((part) => part[1] !== undefined);

function leadingCd(command: string, first: ReturnType<typeof shellControls>[number] | undefined) {
  if (first?.[0] !== "&&") return undefined;
  const prefix = argvOf(command.slice(0, first.index));
  const directory = prefix?.[1];
  if (prefix?.length !== 2 || prefix[0] !== "cd" || !directory || directory.startsWith("-")) return undefined;
  return { directory, rest: command.slice(first.index + 2) };
}

function commandLaunch(command: string) {
  const argv = argvOf(command);
  return argv === null ? { file: "/bin/sh", args: ["-c", PIPEFAIL + command] } : { file: argv[0]!, args: argv.slice(1) };
}

/**
 * 127 отвечает и оболочка без самой программы, и сборка, чей инструмент не установлен в копии. Первое чинят на машине, второе —
 * дело автора карточки: различает поиск первого слова команды той же оболочкой с тем же окружением.
 */
async function programMissing(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  let program = programOf(command);
  const controls = shellControls(command);
  const cd = controls.length === 1 ? leadingCd(command, controls[0]) : undefined;
  if (cd !== undefined) {
    cwd = resolve(cwd, cd.directory);
    program = PROGRAM_AFTER_CD.exec(cd.rest.trimStart())?.[1];
  }
  if (program === undefined) return false;
  const found = processSdk.experimental_spawnHostProcess("/bin/sh", ["-c", 'command -v -- "$1"', "sh", program], { cwd, env, stdio: ["ignore", "pipe", "ignore"], detached: true });
  return (await collect(found, GIT_MS, () => undefined)) !== 0;
}

export interface CheckCommandDeps {
  readonly processes?: Processes;
  readonly restoreLaunch?: GitLaunch;
  readonly kill?: Kill;
  readonly headDrainMs?: number;
}

interface Context {
  readonly signal: AbortSignal;
  readonly experimental_paths: { readonly dataDir: string; readonly tempDir?: string };
}

type Run = z.infer<typeof checkCommandsContract.runCheckCommand.input>;
type Retry = z.infer<typeof checkCommandsContract.retryCheckCommands.input>;

async function previousEnded(record: ReturnType<typeof runRecord>, processes: Processes, kill: Kill): Promise<boolean> {
  const previous = await record.read();
  return previous === undefined || endPrevious(previous, processes, kill);
}

export function stopCheckRun(dataDir: string, key: string, { processes = systemProcesses, kill = killProcess }: CheckCommandDeps = {}) {
  return previousEnded(runRecord(dataDir, key), processes, kill);
}

async function runCheckCommand(
  input: Run, context: Context, deps: CheckCommandDeps, key: string, capture?: CheckCapture,
): Promise<CommandOutcome> {
  const { signal, experimental_paths } = context;
  const { processes = systemProcesses, kill = killProcess } = deps;
  const { cwd } = input;
  if (!(await isDirectory(cwd))) return notRun("рабочей копии нет");
  if (signal.aborted) return notRun("вызов отменён");
  const record = runRecord(experimental_paths.dataDir, key);
  if (!(await previousEnded(record, processes, kill))) {
    return notRun("не удалось убедиться, что прежний запуск команды в этой копии завершён");
  }
  return executeCheck(input, context, deps, record, capture);
}

async function retryCheckCommands({ cwd, head, commands, timeoutMs, guard }: Retry, context: Context, deps: CheckCommandDeps,
  key: string): Promise<{ runs: CommandOutcome[] | null }> {
  const { signal, experimental_paths } = context;
  const { processes = systemProcesses, kill = killProcess } = deps;
  const record = runRecord(experimental_paths.dataDir, key);
  if (signal.aborted || !(await previousEnded(record, processes, kill))) return { runs: null };
  const git = await workspaceGit(cwd);
  if (git === undefined) return { runs: null };
  return withCheckCopy(experimental_paths.tempDir ?? experimental_paths.dataDir, async path => {
    await checkoutCheckCopy(cwd, path, head, git.command, createGitLaunch(), signal);
    const before = guard ? (await workspaceState({ cwd: path }, context)).state : null;
    if (guard && before === null) return { runs: null };
    const runs: CommandOutcome[] = [];
    for (const command of commands) {
      if (signal.aborted) return { runs: null };
      let changed = false;
      const run = await steady(async () => {
        const outcome = await executeCheck({ cwd: path, command, timeoutMs }, context, deps, record);
        changed = guard === true && (await workspaceState({ cwd: path }, context)).state !== before;
        return changed ? { ...outcome, exitCode: null } : outcome;
      });
      if (changed || (await workspaceHead({ cwd: path })).head !== head) return { runs: null };
      runs.push(run);
    }
    return { runs };
  }).catch(() => ({ runs: null }));
}

function visibleOutcome(ended: Ended, tail: string, missing: boolean): CommandOutcome {
  const { digest, ...rest } = ended;
  if (missing || (rest.exitCode === null && !rest.timedOut) || digest === undefined) return { ...rest, tail, missing };
  return { ...rest, tail, missing, digest };
}

async function executeCheck({ cwd, command, timeoutMs }: Run, { signal, experimental_paths }: Context,
  { processes = systemProcesses, kill = killProcess, headDrainMs = 30_000 }: CheckCommandDeps,
  record: ReturnType<typeof runRecord>, capture?: CheckCapture): Promise<CommandOutcome> {
  const mark = randomUUID();
  // До запуска: погибнув сразу после него, host всё равно найдёт команду по метке.
  await record.write({ mark });
  let tools: string | undefined;
  try {
    tools = await headTools(experimental_paths.tempDir ?? experimental_paths.dataDir, headDrainMs);
    if (signal.aborted) return notRun("вызов отменён");
    const original = commandLaunch(command);
    const launch = capture?.cpuTimeFile ? cpuTimeCommand(original, capture.cpuTimeFile) : original;
    const { child, env, proxyExcluded } = spawnCheck(launch.file, launch.args, cwd, tools, mark, capture?.outputDir);
    const { pid } = child;
    const note = (started?: string) => void record.write({ mark, ...(pid === undefined ? {} : { pid }), ...(started === undefined ? {} : { started }) }).catch(() => undefined);
    // Слушатели процесса встают сразу: ждать записи между запуском и ними нельзя.
    const done = watched(child, command, offspringOf(pid ?? -1, `${RUN_MARK}=${mark}`, processes, kill, note), timeoutMs, signal, kill, capture);
    note();
    const ended = await done;
    const notice = proxyExcluded && ended.exitCode !== 0 ? "\nпрокси с паролем не передан" : "";
    const tail = notice === "" ? ended.tail : ended.tail + (ended.tail.endsWith("\n") || ended.tail === "" ? notice.slice(1) : notice);
    const missing = ended.exitCode === 127 && (await programMissing(command, cwd, env));
    return visibleOutcome(ended, tail, missing);
  } finally {
    await Promise.all([record.remove(mark), tools && rm(tools, { recursive: true, force: true })]);
  }
}

type WorkspaceGit = NonNullable<Awaited<ReturnType<typeof workspaceGit>>>;

/** Вывод Git идёт в отпечаток. Неуспешная команда возвращает `false`. */
async function git({ command, prefix, env }: WorkspaceGit, args: readonly string[], into: Hash | ((chunk: Buffer) => void)): Promise<boolean> {
  const child = processSdk.experimental_spawnHostProcess(
    command, [...prefix, ...args],
    { cwd: "/", env, stdio: ["ignore", "pipe", "ignore"], detached: true },
  );
  return (await collect(child, GIT_MS, typeof into === "function" ? into : (chunk) => into.update(chunk))) === 0;
}

const gathered = async (workspace: WorkspaceGit, args: readonly string[]): Promise<string | undefined> => {
  const chunks: Buffer[] = [];
  return (await git(workspace, args, (chunk) => chunks.push(chunk))) ? Buffer.concat(chunks).toString("utf8") : undefined;
};

const BATCH = 500;

const fields = (text: string): string[] => text.split("\0").filter((part) => part !== "");
const refused = (): never => {
  throw new Error("git_failed");
};

/** Новые неигнорируемые файлы: имя и отпечаток содержимого. В репозиторий ничего не пишется. */
async function untracked(workspace: WorkspaceGit, cwd: string, into: Hash, scratch: string): Promise<boolean> {
  const excludes = await cardExcludes(async (args) => fields(await gathered(workspace, args) ?? refused()), cwd, scratch).catch(() => undefined);
  if (excludes === undefined) return false;
  const listed = await gathered(workspace, ["-c", `core.excludesFile=${excludes.file}`, "ls-files", "--others", "--exclude-standard", "-z"]);
  if (listed === undefined) return false;
  const names = fields(listed).filter((path) => servicePlace(path) === null);
  into.update(JSON.stringify(names));
  for (let at = 0; at < names.length; at += BATCH) {
    if (!(await git(workspace, ["hash-object", "--", ...names.slice(at, at + BATCH)], into))) return false;
  }
  return true;
}

const headOf = async (workspace: WorkspaceGit): Promise<string | undefined> => (await gathered(workspace, ["rev-parse", "--verify", "HEAD^{commit}"]))?.trim();

/** Не репозиторий либо git отказал — вершины нет. */
async function workspaceHead({ cwd }: { cwd: string }): Promise<{ head: string | null; changed: boolean }> {
  const workspace = await workspaceGit(cwd);
  if (workspace === undefined) return { head: null, changed: false };
  const head = await headOf(workspace);
  const tracked = head === undefined ? undefined : await gathered(workspace, ["diff", "HEAD", "--name-only", "--no-ext-diff", "--no-textconv", "--"]);
  return tracked === undefined ? { head: null, changed: false } : { head: head!, changed: tracked !== "" };
}

/** `git:<HEAD>:<отпечаток отличий от него>`; не репозиторий либо git отказал — `null`. */
async function workspaceState({ cwd }: { cwd: string }, { experimental_paths }: Context): Promise<{ state: string | null }> {
  const workspace = await workspaceGit(cwd);
  if (workspace === undefined) return { state: null };
  const head = await headOf(workspace);
  const changes = createHash("sha256");
  const read = head !== undefined && (await git(workspace, ["diff", "HEAD", "--binary", "--no-ext-diff", "--no-textconv", "--"], changes)) && (await untracked(workspace, cwd, changes, experimental_paths.tempDir ?? experimental_paths.dataDir));
  return { state: read ? `git:${head}:${changes.digest("hex")}` : null };
}

async function cardCheckBase({ cwd }: { cwd: string }): Promise<{ base: string | null }> {
  const workspace = await workspaceGit(cwd);
  const log = workspace && await gathered(workspace, ["reflog", "show", "--format=%H%x00%gs", "HEAD"]);
  return { base: (log === undefined ? undefined : copyBirthFromReflog(log)) ?? null };
}

type Baseline = z.infer<typeof checkCommandsContract.runBaselineCommand.input>;

async function runBaselineCommand({ cwd, head, base, command, timeoutMs }: Baseline, context: Context, deps: CheckCommandDeps) {
  const { signal, experimental_paths } = context;
  const workspace = await workspaceGit(cwd);
  if (!workspace || signal.aborted || await headOf(workspace) !== head ||
    !await git(workspace, ["merge-base", "--is-ancestor", base, head], () => undefined)) return { run: null };
  return withCheckCopy(experimental_paths.tempDir ?? experimental_paths.dataDir, async path => {
    await checkoutCheckCopy(cwd, path, base, workspace.command, createGitLaunch(), signal);
    const record = runRecord(experimental_paths.dataDir, path);
    const run = await executeCheck({ cwd: path, command, timeoutMs }, context, deps, record);
    return { run: (await workspaceHead({ cwd: path })).head === base ? run : null };
  }).catch(() => ({ run: null }));
}

const realPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** После перезапуска у той же попытки может остаться доступной только копия проверяющего. */
const cardRunKey = (attemptId: string | undefined, copy: string): string => attemptId === undefined ? copy : `card-check:${attemptId}`;

export function createCheckCommandHandlers(deps: CheckCommandDeps = {}) {
  // Команды одной копии идут по очереди: разом они портят друг другу файлы и запись о запуске.
  const queues = new Map<string, Promise<unknown>>();
  const inTurn = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const next = (queues.get(key) ?? Promise.resolve()).then(task, task);
    const settled = next.catch(() => undefined).then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
    queues.set(key, settled);
    return next;
  };
  return {
    installChecker,
    // Два пути к одной копии (через ссылку) — одна очередь.
    runCheckCommand: (input: Run, context: Context, resultKey?: string, capture?: CheckCapture) => {
      const copy = realPath(input.cwd);
      return inTurn(resultKey ?? copy, () => runCheckCommand(input, context, deps, resultKey ?? cardRunKey(input.attemptId, copy), capture));
    },
    retryCheckCommands: async (input: Retry, context: Context) => {
      const copy = realPath(input.cwd);
      const key = cardRunKey(input.attemptId, copy);
      if (context.signal.aborted) return { runs: null };
      // Старый выпуск хранил запись под путём копии, новый — под попыткой.
      for (const previous of new Set([key, copy])) {
        if (!(await stopCheckRun(context.experimental_paths.dataDir, previous, deps))) return { runs: null };
      }
      return inTurn(copy, () => retryCheckCommands(input, context, deps, key));
    },
    cardCheckBase,
    runBaselineCommand: (input: Baseline, context: Context) => runBaselineCommand(input, context, deps),
    workspaceState,
    workspaceHead,
    restoreWorkspace: ({ cwd, head }: { cwd: string; head?: string | undefined }, context?: Context) =>
      inTurn(realPath(cwd), () => restoreCheckWorkspace(cwd, context?.experimental_paths.tempDir ?? context?.experimental_paths.dataDir ?? tmpdir(), head, deps.restoreLaunch)),
  };
}
