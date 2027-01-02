import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const asset = fileURLToPath(new URL("../assets/imperium-check.mjs", import.meta.url));
let dir: string;
let cwd: string;
let data: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "imperium-check-test-"));
  cwd = join(dir, "проект");
  data = join(dir, "данные");
  mkdirSync(cwd);
  mkdirSync(data);
  env = { ...process.env, IMPERIUM_CHECK_DATA_DIR: data, ELECTRON_RUN_AS_NODE: "1" };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function start(args: string[]) {
  const child = spawn(process.execPath, [asset, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", error = "";
  child.stdout.on("data", chunk => { out += chunk; });
  child.stderr.on("data", chunk => { error += chunk; });
  return { child, done: once(child, "close").then(([code, signal]) => ({ code, signal, out, error })) };
}
const run = async (...args: string[]) => start(args).done;
const git = (...args: string[]) => execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
const forever = () => new Promise<never>((_, reject) => setTimeout(() => reject(new Error("потомок не стартовал")), 3000).unref());

it("без команд показывает справку и выходит с 2", async () => {
  const result = await run();
  expect(result.code).toBe(2);
  expect(result.error).toContain("Использование: imperium-check");
});

it("передаёт команды дословно и запускает следующую после ошибки; журнал приватный", async () => {
  writeFileSync(join(data, "старый.txt"), "история");
  const logs = join(data, "check-logs");
  mkdirSync(logs);
  const old = join(logs, "old.log");
  writeFileSync(old, "старый вывод");
  utimesSync(old, 1, 1);
  const result = await run("value='а б' && printf '%s\\n' \"$value\"\nprintf '%s' \"${ELECTRON_RUN_AS_NODE:-чисто}\" >&2\nexit 19", "printf 'вторая\\n'");
  expect(result).toMatchObject({ code: 1, signal: null, error: "" });
  expect(result.out).toContain("19");
  const names = readdirSync(logs);
  expect(names).toHaveLength(2);
  expect(names.map(name => readFileSync(join(logs, name), "utf8")).sort()).toEqual(["а б\nчисто", "вторая\n"]);
  expect(names.map(name => statSync(join(logs, name)).mode & 0o777)).toEqual([0o600, 0o600]);
  expect(readFileSync(join(data, "старый.txt"), "utf8")).toBe("история");
});

it.each([["SIGINT", 130], ["SIGTERM", 143]] as const)("%s снимает вложенные команды", async (signal, code) => {
  const nested = 'trap "" TERM; printf ready > active; /bin/sleep 2; printf leaked > survived';
  const { child, done } = start([`/bin/sh -c '${nested}' &\nwait`]);
  const ready = async () => {
    while (!readdirSync(cwd).includes("active")) {
      if (child.exitCode !== null) return false;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return true;
  };
  expect(await Promise.race([ready(), forever()])).toBe(true);
  expect(child.kill(signal)).toBe(true);
  expect(await done).toMatchObject({ code, signal: null });
  await new Promise(resolve => setTimeout(resolve, 2100));
  expect(readdirSync(cwd)).toEqual(["active"]);
});

it("длинный журнал остаётся полным, счётчик показывает и пропущенные строки", async () => {
  const result = await run("awk 'BEGIN { for (i=0;i<1100000;i++) print \"0123456789abcdef\" }'");
  expect(result).toMatchObject({ code: 0, error: "" });
  expect(result.out).toContain("1100000 строк вывода");
  const logs = join(data, "check-logs");
  const [name] = readdirSync(logs);
  expect(statSync(join(logs, name!)).size).toBe(18_700_000);
});

it("общий вывод нескольких команд ограничен, а все журналы остаются", async () => {
  const commands = ["a", "b", "c", "d", "e"].map(letter => `awk 'BEGIN { for (i=0;i<5000;i++) printf "${letter}" }'; exit 1`);
  const result = await run(...commands);
  expect(result.code).toBe(1);
  expect(result.out.length).toBeLessThanOrEqual(16_000);
  expect(result.out).toContain("Опущено знаков общего вывода:");
  const logs = join(data, "check-logs");
  expect(result.out).toContain(logs);
  expect(readdirSync(logs)).toHaveLength(5);
});

function dependenciesRepo() {
  git("init", "-q");
  writeFileSync(join(cwd, ".gitignore"), "deps/\n");
  git("add", ".gitignore");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");
}

it("каждый раз проверяет игнорируемые зависимости и не создаёт каталог кэша", async () => {
  dependenciesRepo();
  const command = "test -d deps";
  mkdirSync(join(cwd, "deps"));
  expect((await run(command)).code).toBe(0);
  rmSync(join(cwd, "deps"), { recursive: true });
  expect((await run(command)).code).toBe(1);
  expect(readdirSync(data)).toEqual(["check-logs"]);
});

it.each(["--unknown", "--again"])("отклоняет ключ %s, не запуская команды", async flag => {
  const result = await run(flag, "printf 'лишний запуск' > ran");
  expect(result).toMatchObject({ code: 2, out: "" });
  expect(result.error).toContain("Использование: imperium-check '<команда>'");
  expect(readdirSync(cwd)).toEqual([]);
});

async function withinDrainTest<T>(done: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("оболочка вышла, но проверка ждёт потомка больше 2 секунд")), 2000);
    });
    return await Promise.race([done, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

it("после выхода оболочки снимает фоновую группу и сохраняет код команды", async () => {
  const { child, done } = start(["(/bin/sleep 1; printf leaked > survived; /bin/sleep 12) & printf 'готово\\n'; exit 7"]);
  try {
    const result = await withinDrainTest(done);
    expect(result).toMatchObject({ code: 1, signal: null, error: "" });
    expect(result.out).toContain("код 7");
    expect(result.out).toContain("готово");
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(readdirSync(cwd)).toEqual([]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await done;
  }
}, 4500);


it("закрывает унаследованный поток после срока, даже если его держит другая группа", async () => {
  writeFileSync(join(cwd, "detach.cjs"), `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const detached = spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], { detached: true, stdio: "inherit" });
writeFileSync("daemon.pid", String(detached.pid));
detached.unref();
console.log("оболочка закончила");
`);
  const node = "'" + process.execPath.replaceAll("'", "'\\''") + "'";
  const { child, done } = start([`${node} detach.cjs`]);
  const pidFile = join(cwd, "daemon.pid");
  try {
    const result = await withinDrainTest(done);
    expect(result).toMatchObject({ code: 0, signal: null, error: "" });
    expect(result.out).toContain("код 0, 1 строка вывода");
  } finally {
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, "utf8"));
      if (Number.isSafeInteger(pid) && pid > 0) process.kill(pid, "SIGKILL");
    }
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await done;
  }
}, 4500);


it("оставляет фоновую подготовку первой команды для второй и затем снимает группу", async () => {
  const { child, done } = start([
    "(/bin/sleep 0.7; printf 'поздний вывод'; printf ready > prepared; /bin/sleep 1; printf leaked > survived) & printf 'подготовка начата\\n'",
    "for try in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do if test -f prepared; then printf 'подготовка готова\\n'; exit 0; fi; /bin/sleep 0.1; done; exit 9",
  ]);
  try {
    const result = await withinDrainTest(done);
    expect(result).toMatchObject({ code: 0, signal: null, error: "" });
    expect(result.out).toContain("подготовка готова");
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(readdirSync(cwd)).toEqual(["prepared"]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await done;
  }
}, 4500);

it("резервирует итоги всех команд и при обрезке ставит ошибки выше успехов", async () => {
  const failures = ["один", "два", "три", "четыре"].map(word =>
    `awk 'BEGIN { for (i=0;i<5000;i++) printf "x" }'; printf ${word}; exit 19`);
  const result = await run("printf 'ранний успех'", ...failures, "printf 'последний успех'");
  expect(result.code).toBe(1);
  expect(result.out.length).toBeLessThanOrEqual(16_000);
  const headings = result.out.split("\n").filter(line => /^[✓✗]/.test(line));
  expect(headings.map(line => line.match(/(один|два|три|четыре|ранний успех|последний успех)/)?.[0])).toEqual([
    "один", "два", "три", "четыре", "ранний успех", "последний успех",
  ]);
  expect(result.out).toContain("Опущено знаков общего вывода:");
});

it("оставляет диагностический текст агента без маски и пишет его в приватный журнал", async () => {
  const literal = "secret=example-only-not-a-real-credential";
  const result = await run(`printf '%s\\n' '${literal}'; exit 9`);
  expect(result.out.split("\n")).toContain("secret=example-only-not-a-real-credential");
  const logs = join(data, "check-logs");
  const [name] = readdirSync(logs);
  expect(readFileSync(join(logs, name!), "utf8")).toBe("secret=example-only-not-a-real-credential\n");
  expect(statSync(join(logs, name!)).mode & 0o777).toBe(0o600);
});

it("ограничивает процессы Vitest, но заданное снаружи не меняет", async () => {
  delete env.VITEST_MAX_WORKERS;
  await run('printf %s "$VITEST_MAX_WORKERS" > число');
  expect(Number(readFileSync(join(cwd, "число"), "utf8"))).toBeGreaterThanOrEqual(2);
  env.VITEST_MAX_WORKERS = "7";
  await run('printf %s "$VITEST_MAX_WORKERS" > число');
  expect(readFileSync(join(cwd, "число"), "utf8")).toBe("7");
});
