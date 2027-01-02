import { meaningfulCheck } from "../src/core/domain/pipeline-commands.ts";
// К4 (T1575): запуск команды проверки и отпечаток рабочей копии на host — настоящими процессами во временном каталоге.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testWorkers } from "../assets/imperium-check.mjs";
import { argvOf, createCheckCommandHandlers, TAIL_CHARS } from "../src/adapters/bb/check-commands-host.ts";
import { systemProcesses, type Listed } from "../src/adapters/bb/check-processes.ts";
import { runRecord } from "../src/adapters/bb/check-previous-run.ts";
import { createGitLaunch, type GitLaunch } from "../src/adapters/bb/projects-repo-facts-host.ts";
import { qualityProcess } from "../src/adapters/bb/quality-process.ts";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "k4-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

let data: string;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "k4-data-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(data, { recursive: true, force: true });
});

const handlers = createCheckCommandHandlers();
const context = (signal = new AbortController().signal) => ({ signal, experimental_paths: { dataDir: data } });
/** Песочница запуска тестов таблицу процессов не даёт (`/bin/ps` — setuid): тогда потомка в своей сессии искать нечем. */
const listsProcesses = (() => {
  try {
    execFileSync("/bin/ps", ["-p", String(process.pid)], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const run = (command: string, timeoutMs = 20_000) => handlers.runCheckCommand({ cwd, command, timeoutMs }, context());
const state = () => handlers.workspaceState({ cwd }, context());
const script = (name: string, body: string) => writeFileSync(join(cwd, name), body);
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("разбор команды: без оболочки там, где можно", () => {
  it.each([
    ["go test ./...", ["go", "test", "./..."]],
    ["npm  run   build", ["npm", "run", "build"]],
    [`grep -c 'a|b; $x' notes.txt`, ["grep", "-c", "a|b; $x", "notes.txt"]],
    [`node -e "console.log(1)"`, ["node", "-e", "console.log(1)"]],
    [`printf ''`, ["printf", ""]],
  ])("%s — аргументы", (command, argv) => expect(argvOf(command)).toStrictEqual(argv));

  it.each([
    "npm run build && npm test", "make | tee log", "echo $HOME", "echo `id`", "ls *.go", "cd web; npm test", "go test > out.txt",
    "CI=1 npm test", `echo "$HOME"`, "echo 'незакрытая", "a \\\n b", "echo ~", "(true)", "echo #x",
  ])("%s — нужна оболочка", (command) => expect(argvOf(command)).toBeNull());
});

describe("запуск команды проверки", () => {
  it("код 0 и код 1 с концом обоих потоков", async () => {
    script("ok.js", 'console.log("собрано"); console.error("предупреждение");');
    script("bad.js", 'console.log("x".repeat(20000)); console.error("FAIL handler_test.go:42"); process.exit(1);');
    const ok = await run("node ok.js");
    expect([ok.exitCode, ok.timedOut, Number.isInteger(ok.durationMs) && ok.durationMs > 0]).toStrictEqual([0, false, true]);
    expect(ok.tail).toContain("собрано");
    expect(ok.tail).toContain("предупреждение");
    const bad = await run("node bad.js");
    expect([bad.exitCode, bad.timedOut, bad.tail.length <= 4 * TAIL_CHARS]).toStrictEqual([1, false, true]);
    expect(bad.tail).toContain("FAIL handler_test.go:42");
  });

  it("разбирает все строки обоих потоков за пределом хвоста", async () => {
    script("verbose.js", 'console.log("прошло\\n".repeat(5000).trimEnd()); console.error("Итог");');
    const done = await run("node verbose.js");
    expect(done).toMatchObject({ exitCode: 0, timedOut: false, digest: { lines: 5001 } });
    expect(done.tail.split("\n").length).toBeLessThan(5001);
  });

  it("сохраняет отметку о пропуске и число строк после очистки границ", async () => {
    script("large.js", 'process.stdout.write("начало\\n" + "x".repeat(17 * 1024 * 1024) + "\\nконец\\n");');
    const done = await run("node large.js");
    expect(done).toMatchObject({ exitCode: 0, digest: { lines: 3, failures: [
      { name: "разбор неполный", text: "пропущено 1 МБ" },
    ] } });
  });

  it("имя и текст сбоя Vitest остаются в сводке, когда их уже нет в хвосте", async () => {
    const fixture = readFileSync(new URL("./fixtures/check-output/vitest-fail.txt", import.meta.url), "utf8");
    script("vitest-sample.js", `process.stdout.write(${JSON.stringify(fixture)} + "конец\\n".repeat(5000)); process.exitCode = 1;`);
    const done = await run("node vitest-sample.js");
    expect(done).toMatchObject({ exitCode: 1, digest: {
      tool: "vitest", passed: 1, failed: 1, skipped: 1,
      failures: expect.arrayContaining([
        { name: "example.test.mjs > outer > inner > mismatch", text: expect.stringContaining("AssertionError: expected 2 to be 3") },
      ]),
    } });
    expect(done.tail).not.toContain("mismatch");
  });

  it("счётчик вне диапазона не мешает вернуть код выхода", async () => {
    script("bad-count.js", 'console.log(" RUN v5.1.2\\n Test Files  1 passed\\n Tests  9007199254740992 passed");');
    const done = await run("node bad-count.js");
    expect(done).toMatchObject({ exitCode: 0, timedOut: false, tail: expect.stringContaining("9007199254740992") });
    expect(done).not.toHaveProperty("digest");
  });

  it("хвост без целых строк после обрезки не отдаёт часть секрета", async () => {
    script("long.js", 'process.stdout.write("x".repeat(75000) + "sample-only-start" + "h".repeat(16000) + "sample-only-end"); process.exitCode = 1;');
    expect(await run("node long.js")).toMatchObject({ exitCode: 1, tail: "" });
  });

  it("тестам отдаётся четверть ядер, но не меньше двух процессов", async () => {
    expect([1, 8, 11, 12, 18, 64].map(testWorkers)).toEqual(["2", "2", "2", "3", "4", "16"]);
    const done = await run('echo "процессов $VITEST_MAX_WORKERS"');
    expect(done.tail).toContain("процессов " + testWorkers(availableParallelism()));
  });

  it("команда с конвейером идёт через оболочку, рабочий каталог — названный", async () => {
    script("here.txt", "отсюда\n");
    const done = await run("cat here.txt | tr 'а-я' 'а-я' && pwd");
    expect(done.exitCode).toBe(0);
    expect(done.tail).toContain("отсюда");
    expect(done.tail).toContain("k4-");
  });

  it.each(["imperium-no-such-program --version", "imperium-no-such-program | cat", "CI=1 imperium-no-such-program"])(
    "самой программы команды нет (%s) — код 127 и отметка «нет программы»",
    async (command) => {
      expect(await run(command)).toStrictEqual(
        { exitCode: 127, timedOut: false, tail: expect.stringContaining("imperium-no-such-program"), durationMs: expect.any(Number), missing: true },
      );
    },
  );

  it.each([
    "imperium-no-such-program",
    "нет-программы",
    "imperium-no-such-program tests/*.py",
    "NODE_ENV=test imperium-no-such-program",
    `imperium-no-such-program -c 'x && y'`,
    String.raw`imperium-no-such-program -c "x \"цитата\" && y"`,
    String.raw`imperium-no-such-program -c x\&\&y`,
  ])("нет программы после перехода в подкаталог (%s) — настройка машины", async (command) => {
    mkdirSync(join(cwd, "sub", "tests"), { recursive: true });
    script("sub/tests/example.py", "");
    const done = await run(`cd sub && ${command}`);
    expect([done.exitCode, done.missing]).toEqual([127, true]);
  });

  it("программа после cd найдена через присвоенный PATH и сама ответила 127", async () => {
    mkdirSync(join(cwd, "sub", "bin"), { recursive: true });
    writeFileSync(join(cwd, "sub", "bin", "imperium-exit-127"), "#!/bin/sh\nexit 127\n", { mode: 0o755 });
    const done = await run("cd sub && NODE_ENV=test PATH=./bin imperium-exit-127");
    expect([done.exitCode, done.missing]).toEqual([127, false]);
  });

  it.each([
    ["цепочка", "imperium-no-such-program && true"],
    ["вариант с ||", "imperium-no-such-program || exit 127"],
    ["конвейер", "imperium-no-such-program | cat"],
    ["список", "imperium-no-such-program ; exit 127"],
    ["группа", "(imperium-no-such-program)"],
    ["подстановка", 'imperium-no-such-program "$(printf x)"'],
    ["перенаправление", "imperium-no-such-program > output.txt"],
    ["перенос строки", "imperium-no-such-program\nexit 127"],
    ["комментарий", "imperium-no-such-program # && true"],
  ])("не определяем отсутствующую программу в составной команде после cd (%s)", async (_name, command) => {
    mkdirSync(join(cwd, "sub"));
    const done = await run(`cd sub && ${command}`);
    expect([done.exitCode, done.missing]).toEqual([127, false]);
  });

  it.each([
    ["сборка без установленных пакетов", `sh -c "vite-no-such-tool build"`],
    ["программа есть, а ответила 127", `node -e "process.exit(127)"`],
    ["нет своего скрипта в репозитории", "./scripts/imperium-no-such.sh"],
    ["программа в подкаталоге ответила 127", `cd . && node -e "process.exit(127)"`],
  ])("127, но программа команды на месте (%s) — это провал, а не настройка машины", async (_name, command) => {
    const done = await run(command);
    expect([done.exitCode, done.missing]).toStrictEqual([127, false]);
  });

  it("каталога нет или путь не абсолютный — ничего не запускается", async () => {
    for (const where of [join(cwd, "gone"), "relative/dir"]) {
      const done = await handlers.runCheckCommand({ cwd: where, command: "node -e 1", timeoutMs: 1000 }, context());
      expect([done.exitCode, done.timedOut]).toStrictEqual([null, false]);
    }
  });

  /** Команда и её потомок спят дольше срока; их номера — в файле `pids`. */
  const sleeper = (detached: boolean) => script("tree.js", `
    const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: ${detached}, stdio: "inherit" });
    require("node:fs").writeFileSync("pids", process.pid + " " + child.pid);
    console.log("начали");
    setTimeout(() => {}, 60000);
  `);
  const timedOutTree = async () => {
    const done = await run("node tree.js", 1500);
    expect([done.exitCode, done.timedOut, done.durationMs >= 1500]).toStrictEqual([null, true, true]);
    expect(done.tail).toContain("начали");
    const pids = readFileSync(join(cwd, "pids"), "utf8").split(" ").map(Number);
    await vi.waitFor(() => expect(pids.map(alive)).toStrictEqual([false, false]), { timeout: 5000 });
  };

  it("срок вышел — процесс и его потомок убиты, исход «по сроку»", async () => {
    sleeper(false);
    await timedOutTree();
  });

  it.skipIf(!listsProcesses)("срок вышел — убит и потомок, ушедший в свою сессию", async () => {
    sleeper(true);
    await timedOutTree();
  });

  it("фоновый потомок после конца команды не остаётся и ответа не держит", async () => {
    script("back.js", `
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "inherit" });
      require("node:fs").writeFileSync("pid", String(child.pid));
      child.unref();
    `);
    const done = await run("node back.js");
    expect([done.exitCode, done.timedOut]).toStrictEqual([0, false]);
    const pid = Number(readFileSync(join(cwd, "pid"), "utf8"));
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5000 });
  });

  /** Родитель заводит потомка в своей сессии и выходит через `linger` мс; номер потомка — в файле `pid`. */
  const orphaned = async (program: string, args: string, linger: number) => {
    script("orphan.js", `
      const { spawn } = require("node:child_process");
      const child = spawn(${program}, ${args}, { detached: true, stdio: "ignore" });
      require("node:fs").writeFileSync("pid", String(child.pid));
      child.unref();
      setTimeout(() => {}, ${linger});
    `);
    const done = await run("node orphan.js");
    expect([done.exitCode, done.timedOut]).toStrictEqual([0, false]);
    const pid = Number(readFileSync(join(cwd, "pid"), "utf8"));
    try {
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5000 });
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  };

  it.skipIf(!listsProcesses)("потомок в своей сессии, чей родитель вышел сразу, не остаётся: он узнаётся по метке окружения", async () => {
    await orphaned("process.execPath", `["-e", "setTimeout(() => {}, 60000)"]`, 0);
  });

  // Окружение программ из поставки macOS другим процессам не видно: такого потомка держит перечень, снятый пока родитель жив.
  it.skipIf(!listsProcesses)("системная программа в своей сессии, пережившая родителя, не остаётся", async () => {
    await orphaned('"/bin/sleep"', '["60"]', 1500);
  });

  it("отмена вызова снимает процесс", async () => {
    const cancel = new AbortController();
    script("wait.js", 'require("node:fs").writeFileSync("started", "1"); setTimeout(() => {}, 60000);');
    const pending = handlers.runCheckCommand({ cwd, command: "node wait.js", timeoutMs: 60_000 }, context(cancel.signal));
    await vi.waitFor(() => expect(existsSync(join(cwd, "started"))).toBe(true), { timeout: 5000 });
    cancel.abort();
    expect((await pending).exitCode).toBeNull();
  });
});

describe("запуск команды: окружение и вывод", () => {
  it("прокси с учётными данными исключаются, обычные настройки и вывод сохраняются", async () => {
    vi.stubEnv("HTTP_PROXY", "http://check-user:check-password@proxy.example.invalid:8080");
    vi.stubEnv("http_proxy", "proxy-user@proxy.example.invalid:8081");
    vi.stubEnv("HTTPS_PROXY", "http://proxy.example.invalid:8082");
    vi.stubEnv("NO_PROXY", "localhost");
    vi.stubEnv("GOFLAGS", "-v");
    vi.stubEnv("JAVA_HOME", "/test/jdk-home");
    vi.stubEnv("DOCKER_HOST", "unix:///test/docker.sock");
    script("settings.js", [
      'const env = process.env;',
      'if ("HTTP_PROXY" in env || "http_proxy" in env) process.exit(9);',
      'console.log(env.HTTPS_PROXY, env.GOFLAGS, env.NO_PROXY, env.JAVA_HOME, env.DOCKER_HOST);',
    ].join("\n"));
    const done = await run("node settings.js");
    expect([done.exitCode, done.tail]).toEqual([0, "http://proxy.example.invalid:8082 -v localhost /test/jdk-home unix:///test/docker.sock\n"]);
    const failed = await run("sh -c 'exit 7'");
    expect([failed.exitCode, failed.tail.trim()]).toEqual([7, "прокси с паролем не передан"]);
  });

  it("код проекта получает только перечисленные переменные: токены владельца не передаются", async () => {
    const value = ["abc", "123456789xyz"].join("");
    const secret = ["DEPLOY_TOKEN", "NPM_TOKEN", "npm_config__authToken", "AWS_SESSION_TOKEN", "BB_THREAD_ID", "NODE_ENV"];
    const kept = ["GOPATH", "GOCACHE", "npm_config_cache", "LC_MESSAGES", "TMPDIR"];
    for (const name of secret) vi.stubEnv(name, value);
    for (const name of kept) vi.stubEnv(name, `/keep/${name}`);
    vi.stubEnv("PATH", `${dirname(process.execPath)}:/usr/bin:/bin`);
    script("env.js", "console.log(JSON.stringify(process.env));");
    const seen = JSON.parse((await run("node env.js")).tail) as Record<string, string>;
    for (const name of secret) expect(seen[name]).toBeUndefined();
    for (const name of kept) expect(seen[name]).toBe(`/keep/${name}`);
    // PATH по пути меняют запуск SDK и менеджер версий Node: сверяется, что каталоги владельца дошли.
    expect(seen["PATH"]!.split(":")).toEqual(expect.arrayContaining(["/usr/bin", "/bin"]));
    expect([seen["HOME"], seen["CI"]]).toStrictEqual([process.env["HOME"], "1"]);
  });

  it.each(["проверка", "измерение"])("%s не запускает два помощника вложенного Git", async (entry) => {
    const home = join(data, "test-home");
    mkdirSync(home);
    const local = join(data, "local-helper-called");
    const global = join(data, "global-helper-called");
    const env = { HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1", PATH: process.env.PATH ?? "/usr/bin:/bin" };
    const git = (...args: string[]) => execFileSync("git", args, { cwd, env });
    git("init", "-q");
    git("config", "--local", "credential.helper", `!/usr/bin/touch '${local}'`);
    git("config", "--global", "credential.helper", `!/usr/bin/touch '${global}'`);
    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_CONFIG_HOME", home);
    script("child.sh", "printf 'protocol=https\\nhost=example.invalid\\n\\n' | git credential fill >/dev/null 2>&1 || :\n");
    if (entry === "проверка") expect(await run("sh child.sh")).toMatchObject({ exitCode: 0 });
    else {
      script("child.sh", readFileSync(join(cwd, "child.sh"), "utf8") + "git config --get imperium.fixture\n");
      const result = await qualityProcess("/bin/sh", ["child.sh"], {
        cwd, env: { ...env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "imperium.fixture", GIT_CONFIG_VALUE_0: "передано" },
        searchPath: env.PATH, signal: context().signal, timeoutMs: 20_000,
      });
      expect(result).toMatchObject({ code: 0, stdout: "передано\n" });
    }
    expect([existsSync(local), existsSync(global)]).toEqual([false, false]);
  });

  it("обрезанный вывод начинается с целой строки: половина секрета не остаётся без имени", async () => {
    script("long.js", 'for (let i = 0; i < 3000; i++) console.log("строка " + i + " " + "y".repeat(20));');
    const done = await run("node long.js");
    expect(done.tail.startsWith("строка ")).toBe(true);
    expect(done.tail.length).toBeLessThanOrEqual(4 * TAIL_CHARS);
    expect(done.tail.length).toBeGreaterThan(2 * TAIL_CHARS);
  });

  it("успешная группа после || скрывает ошибку команды и не считается проверкой", async () => {
    const command = "test -f imperium-missing || (echo skipped)";
    expect((await run(command)).exitCode).toBe(0);
    expect(meaningfulCheck(command)).toBe(false);
  });

  it("сбой в середине конвейера — не «прошло»", async () => {
    expect((await run("false | cat")).exitCode).toBe(1);
  });

  it.each([
    ["sh -c 'exit 141' | head -n 1", 141],
    ["sh -c 'exit 7' | head -n 1", 7],
    ["sh -c 'exit 7' | sh -c 'exit 8'", 8],
  ])("возвращает настоящий код ошибки в конвейере: %s", async (command, code) => {
    expect((await run(command)).exitCode).toBe(code);
  });

  it("cd по ссылке за пределы копии и конвейер исполняет оболочка", async () => {
    symlinkSync(data, join(cwd, "outside"));
    const done = await run("cd outside && yes | head -n 1", 8_000);
    expect([done.timedOut, done.tail]).toEqual([false, "y\n"]);
  });

  it.each(["", "cd 'под папка' && "])("%sgit diff --check в head дочитывает 50 000 строк и возвращает настоящий код 2", async (prefix) => {
    vi.stubEnv("HOME", data);
    vi.stubEnv("XDG_CONFIG_HOME", data);
    const root = prefix === "" ? cwd : join(cwd, "под папка");
    mkdirSync(root, { recursive: true });
    const localGit = (...args: string[]) => execFileSync("git", args, { cwd: root, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
    localGit("init", "-q");
    writeFileSync(join(root, "input.txt"), "начало\n");
    localGit("add", "input.txt");
    localGit("-c", "user.name=Тест", "-c", "user.email=test@example.invalid", "commit", "-qm", "начало");
    writeFileSync(join(root, "input.txt"), "плохая строка \n".repeat(50_000));
    const direct = await run(prefix + "git diff --check -- input.txt");
    expect(direct.exitCode).toBe(2);
    const done = await run(prefix + "git diff --check -- input.txt | head -n 1");
    expect([done.exitCode, done.tail]).toEqual([2, "input.txt:1: trailing whitespace.\n"]);
  });

  it("длинный конечный вывод go test в head — успех", async () => {
    writeFileSync(join(cwd, "go"), '#!/bin/sh\n[ "$*" = "test ./..." ] || exit 7\nexec awk \'BEGIN { for (i=0;i<50000;i++) print "ok" }\'\n', { mode: 0o755 });
    vi.stubEnv("PATH", cwd + ":/usr/bin:/bin");
    const done = await run("go test ./... | head -n 1");
    expect([done.exitCode, done.tail]).toEqual([0, "ok\n"]);
  });

  it.each([0, 7, 141])("head в середине конвейера сохраняет настоящий код производителя %s", async (code) => {
    const done = await run(`awk 'BEGIN { for (i=0;i<50000;i++) print "ok"; exit ${code} }' | head -n 1 | cat`);
    expect([done.exitCode, done.timedOut, done.tail]).toEqual([code, false, "ok\n"]);
  });

  it.each([
    ["seq 1 80000 | head -n 1 && true", 0],
    ["(seq 1 80000 | head -n 1) | cat", 0],
    ["seq 1 80000 | head -n 1 || echo fallback", 0],
    ["(seq 1 80000; exit 7) | head -n 1", 7],
  ])("head в составной строке: %s", async (command, code) => {
    const done = await run(command);
    expect([done.exitCode, done.timedOut, done.tail]).toEqual([code, false, "1\n"]);
  }, 30_000);

  it("head завершает чтение бесконечного вывода раньше внешнего срока", async () => {
    const done = await run("yes | head -n 1", 8_000);
    expect([done.timedOut, done.tail]).toEqual([false, "y\n"]);
    expect(done.durationMs).toBeLessThan(8_000);
  }, 30_000);

  it("head дочитывает конечный вывод после паузы 1,25 секунды", async () => {
    const deps = { processes: systemProcesses, headDrainMs: 5_000 };
    const command = "(printf 'a\\n'; sleep 1.25; exec seq 1 80000) | head -n 1";
    const done = await createCheckCommandHandlers(deps).runCheckCommand({ cwd, command, timeoutMs: 20_000 }, context());
    expect([done.exitCode, done.timedOut, done.tail]).toEqual([0, false, "a\n"]);
  }, 30_000);

  it("head дочитывает вывод двух миллионов строк", async () => {
    const done = await run("seq 1 2000000 | head -n 1");
    expect([done.exitCode, done.timedOut, done.tail]).toEqual([0, false, "1\n"]);
  }, 30_000);

  it("head прекращает дочитывание по заданному пределу времени", async () => {
    const deps = { processes: systemProcesses, headDrainMs: 250 };
    const command = "(printf 'a\\n'; sleep 1.25; exec seq 1 80000) | head -n 1";
    const done = await createCheckCommandHandlers(deps).runCheckCommand({ cwd, command, timeoutMs: 20_000 }, context());
    expect([done.exitCode, done.timedOut, done.tail]).toEqual([141, false, "a\n"]);
  }, 30_000);

  it("общий срок команды с head действует раньше предела дочитывания", async () => {
    const deps = { processes: systemProcesses, headDrainMs: 8_000 };
    const command = "(printf 'a\\n'; exec sleep 15) | (head -n 1; printf 'дочитано\\n')";
    const done = await createCheckCommandHandlers(deps).runCheckCommand({ cwd, command, timeoutMs: 3_000 }, context());
    expect([done.exitCode, done.timedOut, done.tail]).toEqual([null, true, "a\n"]);
  }, 30_000);

  it("срок вышел, а процесс всё равно ответил кодом 0 — кода нет", async () => {
    script("slow.js", "setTimeout(() => {}, 700);");
    const stubborn = createCheckCommandHandlers({ kill: () => undefined });
    const done = await stubborn.runCheckCommand({ cwd, command: "node slow.js", timeoutMs: 200 }, context());
    expect([done.exitCode, done.timedOut]).toStrictEqual([null, true]);
  });

  it("две команды одной копии идут по очереди", async () => {
    script("step.js", 'const fs = require("node:fs"); fs.appendFileSync("log", "a"); setTimeout(() => fs.appendFileSync("log", "b"), 300);');
    await Promise.all([run("node step.js"), run("node step.js")]);
    expect(readFileSync(join(cwd, "log"), "utf8")).toBe("abab");
  });

  it("отменённый, пока ждал очереди, не запускается", async () => {
    script("step.js", 'require("node:fs").appendFileSync("log", "a"); setTimeout(() => {}, 300);');
    const cancel = new AbortController();
    const first = run("node step.js");
    const second = handlers.runCheckCommand({ cwd, command: "node step.js", timeoutMs: 20_000 }, context(cancel.signal));
    cancel.abort();
    expect((await second).exitCode).toBeNull();
    await first;
    expect(readFileSync(join(cwd, "log"), "utf8")).toBe("a");
  });
});

/** Процесс вне команды: его снимать можно только по правилам. */
function bystander() {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "ignore" });
  const pid = child.pid!;
  const gone = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  return { pid, gone, stop: () => alive(pid) && process.kill(pid, "SIGKILL") };
}
const listed = (pid: number, over: Partial<Listed> = {}): Listed => ({ pid, parent: 1, group: pid, started: "Mon Jan  1 00:00:00 2029", command: "node", ...over });
/** Метка запуска, какой её видит сама команда. */
const marker = () => `IMPERIUM_CHECK_RUN=${readFileSync(join(cwd, "mark"), "utf8")}`;
const tellMark = 'require("node:fs").writeFileSync("mark", process.env.IMPERIUM_CHECK_RUN);';

it("после обрыва общий запуск снимает прежнюю команду из другой временной копии", async () => {
  const key = "result-check:тестовая заявка";
  await runRecord(data, key).write({ mark: "previous", pid: 27041, started: "старый" });
  let running = true;
  const killed: number[] = [];
  const host = createCheckCommandHandlers({
    processes: async () => running ? [listed(27041, { started: "старый", command: "node IMPERIUM_CHECK_RUN=previous" })] : [],
    kill: pid => {
      if (pid === -27041) {
        killed.push(pid);
        running = false;
      }
    },
  });
  const done = await host.runCheckCommand({ cwd, command: "printf собрано", timeoutMs: 2000 }, context(), key);
  expect(killed).toEqual([-27041, -27041]);
  expect({ code: done.exitCode, text: done.tail }).toEqual({ code: 0, text: "собрано" });
  expect(await runRecord(data, key).read()).toBeUndefined();
});

it("повтор команды карточки читает зафиксированную версию в чистой копии", async () => {
  const git = (...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=Тест", "-c", "user.email=test@example.invalid", ...args],
    { encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  git("init", "-q");
  script("input.txt", "сдано\n");
  git("add", "input.txt");
  git("commit", "-qm", "Карточка");
  const head = git("rev-parse", "HEAD").trim();
  script("input.txt", "след прерванной команды\n");
  script("cache.txt", "старый кэш\n");
  const key = "card-check:attempt-1";
  await runRecord(data, key).write({ mark: "previous", pid: 27041, started: "старый" });
  let running = true;
  const killed: number[] = [];
  const retrying = createCheckCommandHandlers({
    processes: async () => running ? [listed(27041, { started: "старый", command: "node IMPERIUM_CHECK_RUN=previous" })] : [],
    kill: pid => {
      if (pid === -27041) {
        killed.push(pid);
        running = false;
      }
    },
  });
  const input = { cwd, head, attemptId: "attempt-1", timeoutMs: 2000, commands: [
    "test ! -e cache.txt && cp input.txt generated.txt", "cat generated.txt",
  ] };
  const done = await retrying.retryCheckCommands(input, context());
  expect(killed).toEqual([-27041, -27041]);
  expect(done.runs?.map(result => [result.exitCode, result.tail])).toEqual([[0, ""], [0, "сдано\n"]]);
  expect(readFileSync(join(cwd, "input.txt"), "utf8")).toBe("след прерванной команды\n");
});

describe("потомки команды по перечню процессов", () => {
  it("процесс с меткой запуска в окружении снимается, хотя родства уже нет", async () => {
    const stray = bystander();
    script("ok.js", tellMark);
    const seeing = createCheckCommandHandlers({
      processes: async () => (existsSync(join(cwd, "mark")) && alive(stray.pid) ? [listed(stray.pid, { command: `node ${marker()}` })] : []),
    });
    await seeing.runCheckCommand({ cwd, command: "node ok.js", timeoutMs: 20_000 }, context());
    try {
      await vi.waitFor(() => expect(alive(stray.pid)).toBe(false), { timeout: 3000 });
    } finally {
      stray.stop();
    }
  });

  it("номер достался другому процессу (начало не то) — он не снимается", async () => {
    const stray = bystander();
    // Команда живёт дольше первых взглядов: процесс замечен во время работы, а при снятии начало у него уже другое.
    script("ok.js", `${tellMark} setTimeout(() => {}, 600);`);
    let looks = 0;
    const seeing = createCheckCommandHandlers({
      processes: async () => (existsSync(join(cwd, "mark"))
        ? [listed(stray.pid, { command: `node ${marker()}`, started: `start ${looks++}` })] : []),
    });
    await seeing.runCheckCommand({ cwd, command: "node ok.js", timeoutMs: 20_000 }, context());
    await new Promise((resolve) => setTimeout(resolve, 200));
    const survived = alive(stray.pid);
    stray.stop();
    expect(survived).toBe(true);
  });
});

describe("номер, доставшийся чужому процессу", () => {
  /** Перечень по шагам: что отдавать на каждый взгляд, пока не кончится список; дальше — последний. */
  const steps = (...lists: Listed[][]) => {
    let look = 0;
    return async () => lists[Math.min(look++, lists.length - 1)]!;
  };

  it("родитель замечен потомком и умер, номер занял чужой: дети чужого не снимаются", async () => {
    const victim = bystander();
    script("ok.js", `${tellMark} setTimeout(() => {}, 600);`);
    const parent = 999_001;
    const seeing = createCheckCommandHandlers({
      processes: async () => {
        if (!existsSync(join(cwd, "mark"))) return [];
        const mine = listed(parent, { command: `node ${marker()}`, started: "Mon Jan  1 00:00:00 2029" });
        const stranger = listed(parent, { command: "zsh", started: "Tue Jan  2 00:00:00 2029" });
        const child = listed(victim.pid, { parent, command: "sleep" });
        return first ? ((first = false), [mine]) : [stranger, child];
      },
    });
    let first = true;
    await seeing.runCheckCommand({ cwd, command: "node ok.js", timeoutMs: 20_000 }, context());
    await new Promise((resolve) => setTimeout(resolve, 200));
    const survived = alive(victim.pid);
    victim.stop();
    expect(survived).toBe(true);
  });

  it("номер самой команды занят после её конца: дети занявшего не снимаются", async () => {
    const victim = bystander();
    script("ok.js", 'require("node:fs").writeFileSync("pid", String(process.pid)); setTimeout(() => {}, 600);');
    const root = () => Number(readFileSync(join(cwd, "pid"), "utf8"));
    const done = () => existsSync(join(cwd, "pid")) && !alive(root());
    const seeing = createCheckCommandHandlers({
      processes: async () => {
        if (!existsSync(join(cwd, "pid"))) return [];
        return done()
          ? [listed(root(), { started: "Tue Jan  2 00:00:00 2029" }), listed(victim.pid, { parent: root() })]
          : [listed(root(), { started: "Mon Jan  1 00:00:00 2029" })];
      },
    });
    await seeing.runCheckCommand({ cwd, command: "node ok.js", timeoutMs: 20_000 }, context());
    await new Promise((resolve) => setTimeout(resolve, 200));
    const survived = alive(victim.pid);
    victim.stop();
    expect(survived).toBe(true);
  });

  it("команду ни разу не видели, пока она шла: занявший её номер за неё не принимается", async () => {
    const victim = bystander();
    script("ok.js", 'require("node:fs").writeFileSync("pid", String(process.pid));');
    const root = () => Number(readFileSync(join(cwd, "pid"), "utf8"));
    const seeing = createCheckCommandHandlers({
      processes: async () => (existsSync(join(cwd, "pid")) && !alive(root()) ? [listed(root()), listed(victim.pid, { parent: root() })] : []),
    });
    await seeing.runCheckCommand({ cwd, command: "node ok.js", timeoutMs: 20_000 }, context());
    await new Promise((resolve) => setTimeout(resolve, 200));
    const survived = alive(victim.pid);
    victim.stop();
    expect(survived).toBe(true);
  });
});

describe("после гибели host-процесса", () => {
  /** Команда «прежнего host»: идёт дольше теста и пишет свой номер и метку. */
  const lingering = () => script("linger.js", `${tellMark} require("node:fs").writeFileSync("pid", String(process.pid)); setTimeout(() => {}, 60000);`);
  const left = () => Number(readFileSync(join(cwd, "pid"), "utf8"));
  /** Запускает команду «прежним host» и отдаёт управление, когда она уже идёт. */
  async function orphan(): Promise<{ pid: number; pending: Promise<unknown> }> {
    lingering();
    const pending = createCheckCommandHandlers({ processes: async () => [] }).runCheckCommand({ cwd, command: "node linger.js", timeoutMs: 60_000 }, context());
    await vi.waitFor(() => expect(existsSync(join(cwd, "pid"))).toBe(true), { timeout: 5000 });
    return { pid: left(), pending };
  }
  const next = (deps: Parameters<typeof createCheckCommandHandlers>[0]) =>
    createCheckCommandHandlers(deps).runCheckCommand({ cwd, command: `node -e "require('node:fs').writeFileSync('second', '1')"`, timeoutMs: 20_000 }, context());

  it("ps запрещён: группы прежней команды нет — новый запуск идёт; группа жива — не идёт", async () => {
    const { pid, pending } = await orphan();
    const runs = join(data, "check-runs");
    const file = join(runs, readdirSync(runs).find((name) => name.endsWith(".json"))!);
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ pid }));
    const record = readFileSync(file, "utf8");
    const blind = { processes: async () => "forbidden" as const };
    expect(await next(blind)).toMatchObject({ exitCode: null });
    expect(existsSync(join(cwd, "second"))).toBe(false);
    process.kill(-pid, "SIGKILL");
    await pending;
    // Запись «прежнего host», погибшего вместе с командой: её никто не стёр.
    writeFileSync(file, record);
    expect(await next({ processes: async () => null }), "разовый сбой перечня").toMatchObject({ exitCode: null });
    expect(await next(blind)).toMatchObject({ exitCode: 0 });
  });

  it("прежняя команда найдена по метке и снята до нового запуска", async () => {
    const { pid, pending } = await orphan();
    const done = await next({ processes: async () => (alive(pid) ? [listed(pid, { command: `node ${marker()}` })] : []) });
    expect([done.exitCode, existsSync(join(cwd, "second"))]).toStrictEqual([0, true]);
    expect(alive(pid)).toBe(false);
    await pending;
  });

  it.each([
    ["перечень процессов не отдаётся", async () => null],
    ["в группе прежнего запуска процесс без метки и с чужим началом", "foreign" as const],
    ["прежний процесс не умирает", "stubborn" as const],
  ])("убедиться нельзя (%s) — не запущено, чужое цело", async (_name, how) => {
    const { pid, pending } = await orphan();
    const done = await next(how === "foreign" ? { processes: async () => [listed(pid)] }
      : how === "stubborn" ? { processes: async () => [listed(pid, { command: `node ${marker()}` })], kill: () => undefined }
      : { processes: how });
    const seen = [done.exitCode, done.timedOut, existsSync(join(cwd, "second")), alive(pid)];
    process.kill(pid, "SIGKILL");
    await pending;
    expect(seen).toStrictEqual([null, false, false, true]);
    expect(done.tail).toContain("прежн");
  });

  /** Запись прежнего запуска: номер группы и начало её лидера, какими их видел тот host. */
  async function record(started: string | undefined): Promise<{ pid: number; pending: Promise<unknown> }> {
    lingering();
    const old = createCheckCommandHandlers({
      processes: async () => (started !== undefined && existsSync(join(cwd, "pid")) ? [listed(left(), { started })] : []),
    });
    const pending = old.runCheckCommand({ cwd, command: "node linger.js", timeoutMs: 60_000 }, context());
    await vi.waitFor(() => expect(existsSync(join(cwd, "pid"))).toBe(true), { timeout: 5000 });
    // Перечень снимается через 100 мс: начало лидера к этому времени записано.
    await new Promise((resolve) => setTimeout(resolve, 400));
    return { pid: left(), pending };
  }

  it("номер группы занял посторонний (начало другое) — прежней группы нет: запускается, чужое цело", async () => {
    const { pid, pending } = await record("Mon Jan  1 00:00:00 2029");
    const done = await next({ processes: async () => [listed(pid, { started: "Tue Jan  2 00:00:00 2029" })] });
    const seen = [done.exitCode, existsSync(join(cwd, "second")), alive(pid)];
    process.kill(pid, "SIGKILL");
    await pending;
    expect(seen).toStrictEqual([0, true, true]);
  });

  it("лидера группы в перечне нет, а в группе кто-то есть — убедиться нельзя, не запускается", async () => {
    const { pid, pending } = await record("Mon Jan  1 00:00:00 2029");
    const done = await next({ processes: async () => [listed(pid + 100_000, { group: pid })] });
    const seen = [done.exitCode, existsSync(join(cwd, "second"))];
    process.kill(pid, "SIGKILL");
    await pending;
    expect(seen).toStrictEqual([null, false]);
  });

  it("запуск прежней загрузки модуля, кончившись, не стирает запись нового", async () => {
    const { pid, pending } = await record(undefined);
    const records = () => readdirSync(join(data, "check-runs")).filter((name) => name.endsWith(".json"));
    const [file] = records();
    // Новый host после перезагрузки модуля уже записал свой запуск на то же место.
    writeFileSync(join(data, "check-runs", file!), JSON.stringify({ mark: "новый" }));
    process.kill(pid, "SIGKILL");
    await pending;
    expect(JSON.parse(readFileSync(join(data, "check-runs", file!), "utf8"))).toMatchObject({ mark: "новый" });
  });

  it("два пути к одной копии идут одной очередью", async () => {
    script("step.js", 'const fs = require("node:fs"); fs.appendFileSync("log", "a"); setTimeout(() => fs.appendFileSync("log", "b"), 300);');
    const link = join(data, "link");
    symlinkSync(cwd, link);
    const done = await Promise.all([run("node step.js"), handlers.runCheckCommand({ cwd: link, command: "node step.js", timeoutMs: 20_000 }, context())]);
    expect([done.map((one) => one.exitCode), readFileSync(join(cwd, "log"), "utf8")]).toStrictEqual([[0, 0], "abab"]);
  });

  it.skipIf(!listsProcesses)("настоящий перечень процессов: прежняя команда снята до нового запуска", async () => {
    const { pid, pending } = await orphan();
    const done = await next({});
    expect([done.exitCode, alive(pid)]).toStrictEqual([0, false]);
    await pending;
  });
});

describe("начало процесса", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.skipIf(!listsProcesses)("не зависит от часового пояса: смена пояса не делает прежнюю команду чужой", async () => {
    const started = async (zone: string) => {
      vi.stubEnv("TZ", zone);
      const list = await systemProcesses();
      return (list === "forbidden" ? null : list)?.find((one) => one.pid === process.pid)?.started;
    };
    const tokyo = await started("Asia/Tokyo");
    expect(tokyo).toBeDefined();
    expect(await started("America/New_York")).toBe(tokyo);
  });
});

describe("отпечаток рабочей копии", () => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });

  it("не репозиторий — неизвестно", async () => {
    expect(await state()).toStrictEqual({ state: null });
  });

  it("clean-work size: оставшийся на диске служебный файл не входит в отпечаток", async () => {
    git("init", "-q");
    git("commit", "--allow-empty", "-qm", "начало");
    const clean = await state();
    expect(clean.state).toMatch(/^git:/);
    mkdirSync(join(cwd, ".zed"));
    script(".zed/cache", "");
    truncateSync(join(cwd, ".zed/cache"), 16 * 1024 * 1024);
    expect(await state()).toEqual(clean);
    git("add", "-f", ".zed/cache");
    git("commit", "-qm", "отслеживаемый файл");
    const tracked = await state();
    script(".zed/cache", "правка\n");
    expect(await state()).not.toEqual(tracked);
  });

  it("diff.ignoreSubmodules не скрывает изменение gitlink", async () => {
    git("init", "-q");
    git("commit", "-qm", "начало", "--allow-empty");
    const first = git("rev-parse", "HEAD").toString().trim();
    git("update-index", "--add", "--cacheinfo", `160000,${first},module`);
    git("commit", "-qm", "подмодуль");
    const second = git("rev-parse", "HEAD").toString().trim();
    git("update-index", "--cacheinfo", `160000,${second},module`);
    git("config", "diff.ignoreSubmodules", "all");
    expect(await handlers.workspaceHead({ cwd })).toEqual({ head: second, changed: true });
  });

  it("при неподдерживаемых настройках связанной копии отпечаток и автоматическое восстановление недоступны", async () => {
    git("init", "-q");
    script("a.txt", "до проверки\n");
    git("add", "a.txt");
    git("commit", "-qm", "начало");
    const worktree = join(data, "card");
    git("worktree", "add", "-qb", "card", worktree);
    git("config", "extensions.worktreeConfig", "true");
    git("-C", worktree, "config", "--worktree", "include.path", "missing-config");
    const file = join(worktree, "a.txt");
    writeFileSync(file, "после проверки\n");
    expect(await handlers.workspaceState({ cwd: worktree }, context())).toEqual({ state: null });
    expect(await handlers.restoreWorkspace({ cwd: worktree })).toEqual({ restored: false });
    expect(readFileSync(file, "utf8")).toBe("после проверки\n");
    git("-C", worktree, "config", "--worktree", "--unset", "include.path");
    git("-C", worktree, "config", "--worktree", "gc.auto", "0");
    expect(await handlers.workspaceHead({ cwd: worktree })).toMatchObject({ changed: true });
    expect(await handlers.restoreWorkspace({ cwd: worktree })).toMatchObject({ restored: true, kept: { files: ["a.txt"] } });
    expect(readFileSync(file, "utf8")).toBe("до проверки\n");
  });

  it.each([["один раз", 1, "начало\n"], ["дважды", 2, "правка 2\n"]])(
    "перед восстановлением файл меняют %s — снимок повторяется максимум один раз",
    async (_name, races, final) => {
      git("init", "-q");
      script("a.txt", "начало\n");
      git("add", "a.txt");
      git("commit", "-qm", "начало");
      script("a.txt", "индекс\n");
      git("add", "a.txt");
      script("a.txt", "первый снимок\n");
      let attempts = 0;
      const real = createGitLaunch();
      const launch: GitLaunch = (args, options) => {
        if (args.includes("read-tree") && args.includes("-u") && ++attempts <= races) script("a.txt", "правка " + attempts + "\n");
        return real(args, options);
      };
      const restore = createCheckCommandHandlers({ restoreLaunch: launch });
      const done = await restore.restoreWorkspace({ cwd }, context());
      expect(done.restored).toBe(races === 1);
      expect(attempts).toBe(2);
      expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe(final);
      expect(git("show", ":a.txt").toString()).toBe("индекс\n");
      const refs = git("for-each-ref", "--format=%(objectname)", "refs/imperium/kept").toString().trim().split("\n");
      expect(refs.map((sha) => git("show", sha + ":a.txt").toString()).sort()).toEqual(["первый снимок\n", "правка 1\n"]);
    },
  );

  it("сбой записи ссылки оставляет файлы, чистая копия ссылки не создаёт", async () => {
    git("init", "-q");
    script("a.txt", "начало\n");
    git("add", "a.txt");
    git("commit", "-qm", "начало");
    expect(await handlers.restoreWorkspace({ cwd }, context())).toEqual({ restored: true });
    expect(git("for-each-ref", "refs/imperium/kept").toString()).toBe("");
    script("a.txt", "правка\n");
    const real = createGitLaunch();
    const restore = createCheckCommandHandlers({
      restoreLaunch: (args, options) => args.includes("update-ref") ? Promise.resolve({ code: 1, stdout: "" }) : real(args, options),
    });
    expect(await restore.restoreWorkspace({ cwd }, context())).toEqual({ restored: false });
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("правка\n");
    expect(git("for-each-ref", "refs/imperium/kept").toString()).toBe("");
  });

  it("файл за пределом размера остаётся в копии, ссылка не создаётся", async () => {
    git("init", "-q");
    script("a.txt", "начало\n");
    git("add", "a.txt");
    git("commit", "-qm", "начало");
    truncateSync(join(cwd, "a.txt"), 1_048_577);
    expect(await handlers.restoreWorkspace({ cwd }, context())).toEqual({ restored: false });
    expect(readFileSync(join(cwd, "a.txt")).length).toBe(1_048_577);
    expect(git("for-each-ref", "refs/imperium/kept").toString()).toBe("");
  });

  it("один и тот же на неизменной копии; меняется от правки, нового файла и коммита; игнорируемое не в счёт", async () => {
    git("init", "-q");
    script("a.txt", "один\n");
    script(".gitignore", "dist\n");
    git("add", ".");
    git("commit", "-qm", "start");
    const seen = async () => (await state()).state!;
    const clean = await seen();
    expect(clean).toMatch(/^git:[0-9a-f]{40}:[0-9a-f]{64}$/);
    script("dist", "сборка");
    expect(await seen()).toBe(clean);
    script("a.txt", "два\n");
    const edited = await seen();
    script("a.txt", "три\n");
    const again = await seen();
    script("new_test.go", "package x\n");
    const added = await seen();
    script("new_test.go", "package y\n");
    const rewritten = await seen();
    git("add", ".");
    git("commit", "-qm", "next");
    const committed = await seen();
    expect(new Set([clean, edited, again, added, rewritten, committed]).size).toBe(6);
  });
});

describe("отпечаток копии и каталоги пакетов", () => {
  const git = (...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=a", "-c", "user.email=a@example.invalid", ...args], { stdio: "ignore" });

  it("установленные без .gitignore пакеты и кэши отпечаток не меняют", async () => {
    git("init", "-q");
    script("a.txt", "1\n");
    script("package.json", "{}\n");
    git("add", "-A");
    git("commit", "-q", "-m", "1");
    const before = await state();
    execFileSync("/bin/sh", ["-c", "mkdir -p node_modules/pkg __pycache__ && echo x > node_modules/pkg/i.js && echo y > __pycache__/m.pyc"], { cwd });
    expect(await state()).toEqual(before);
    script("new.txt", "новое\n");
    expect(await state()).not.toEqual(before);
  });

  it("тем же правилом, что и фиксация: каталог без манифеста и разрешённый проектом отпечаток видит", async () => {
    git("init", "-q");
    script(".gitignore", "!.venv/\n");
    git("add", "-A");
    git("commit", "-q", "-m", "1");
    const before = await state();
    execFileSync("/bin/sh", ["-c", "mkdir -p test/node_modules && echo x > test/node_modules/x.js"], { cwd });
    const fixture = await state();
    expect(fixture).not.toEqual(before);
    execFileSync("/bin/sh", ["-c", "mkdir -p .venv && echo home > .venv/pyvenv.cfg"], { cwd });
    expect(await state()).not.toEqual(fixture);
  });
});
