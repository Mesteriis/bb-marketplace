import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { experimental_spawnHostProcess } from "@get-bb/plugin-sdk/process";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROBE_SCRIPT, createEnvironmentProbeHandlers, environmentProbeContract, platformOf,
} from "./environment-probe-host.ts";

const made: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "imperium-env-probe-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of made.splice(0)) {
    for (const name of readdirSync(dir)) chmodSync(join(dir, name), 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

const sub = (root: string, name: string, mode?: number): string => {
  const dir = join(root, name);
  mkdirSync(dir);
  if (mode !== undefined) chmodSync(dir, mode);
  return dir;
};

const context = (signal: AbortSignal = new AbortController().signal) => ({ signal });
const isRoot = process.getuid?.() === 0;

type Spawn = (command: string, args: readonly string[], options: Record<string, unknown>) => unknown;

/** Двойник `experimental_spawnHostProcess`: процесс отдаёт заданный вывод и завершается с заданным кодом. */
const fakeSpawn = (stdout: string, exit: number | "error", seen: unknown[][] = []): Spawn => (command, args, options) => {
  seen.push([command, args, options]);
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
  setImmediate(() => {
    if (exit === "error") return void child.emit("error", new Error("spawn failed"));
    child.stdout.end(stdout);
    child.stdout.on("end", () => child.emit("close", exit));
  });
  return child;
};

const PATHS = { data_dir: "/srv/bb/plugins/imperium", code_dir: "/srv/code", bb_dir: "/srv/bb", secrets: "/srv/bb/plugins/imperium/secrets" };
const GOOD = JSON.stringify({ platform: "linux", writes: [{ target: "data_dir", permission: "denied" }], secrets: "EACCES" });

describe("host-часть пробы среды (P3C-08, ADR-0011 §2.1 п.2)", () => {
  it("(1) контракт принимает ровно четыре абсолютных пути сервера; относительный, пустой или лишний — отказ", () => {
    const input = environmentProbeContract.probeEnvironment.input;
    expect(input.safeParse({ paths: PATHS }).success).toBe(true);
    for (const target of ["data_dir", "code_dir", "bb_dir", "secrets"] as const) {
      expect(input.safeParse({ paths: { ...PATHS, [target]: "relative/dir" } }).success).toBe(false);
      expect(input.safeParse({ paths: { ...PATHS, [target]: "" } }).success).toBe(false);
      const { [target]: _omitted, ...three } = PATHS;
      expect(input.safeParse({ paths: three }).success).toBe(false);
    }
    expect(input.safeParse({ paths: { ...PATHS, home: "/home/a" } }).success).toBe(false);
  });

  it.skipIf(isRoot)("(1)(2) настоящий процесс: права и владелец без записи — можно, нельзя, каталога нет; каталоги не меняются", async () => {
    const root = temp();
    const data = sub(root, "data", 0o700);
    const code = sub(root, "code", 0o500);
    const secrets = sub(root, "secrets", 0o000);
    const past = new Date("2020-01-02T03:04:05Z");
    utimesSync(data, past, past);
    const handlers = createEnvironmentProbeHandlers();
    const hostLocal = { ...context(), get experimental_paths(): never { throw new Error("host-local paths must not be read"); } };
    const out = await handlers.probeEnvironment({ paths: { data_dir: data, code_dir: code, bb_dir: join(root, "absent"), secrets } }, hostLocal);
    const uid = process.getuid!();
    const gid = statSync(data).gid;
    expect(out).toEqual({
      method: "process",
      platform: platformOf(process.platform),
      writes: [
        { target: "data_dir", permission: "allowed", mode: "700", uid, gid },
        { target: "code_dir", permission: "denied", mode: "500", uid, gid },
        { target: "bb_dir", permission: "missing" },
      ],
      secrets: "EACCES",
    });
    expect(readdirSync(data)).toEqual([]);
    expect(statSync(data).mtimeMs).toBe(past.getTime());
  });

  it.skipIf(isRoot)("secrets/: читается — ok; не читается, но проходится (--x) — не «отказ», а error", async () => {
    const root = temp();
    const open = sub(root, "open");
    const passable = sub(root, "passable");
    writeFileSync(join(passable, "key"), "x");
    chmodSync(passable, 0o100);
    const handlers = createEnvironmentProbeHandlers();
    const secretsOutcome = async (secrets: string): Promise<unknown> => {
      const out = await handlers.probeEnvironment({ paths: { data_dir: open, code_dir: open, bb_dir: open, secrets } }, context());
      return out.method === "process" ? out.secrets : out;
    };
    expect(await secretsOutcome(open)).toBe("ok");
    expect(await secretsOutcome(passable)).toBe("error");
    expect(await secretsOutcome(join(root, "absent"))).toBe("ENOENT");
  });

  /** Выполняет тело пробы с подставным `fs`; другие модули недоступны, каждое обращение к `fs` записывается. */
  const scripted = (fail?: string) => {
    const calls: string[] = [];
    const answer = (name: string) => (path: string) => {
      calls.push(`${name} ${path}`);
      if (fail !== undefined) throw Object.assign(new Error(fail), { code: fail });
      return { mode: 0o40755, uid: 501, gid: 20 };
    };
    const fs = new Proxy<Record<string, unknown>>(
      {},
      { get: (_target, name: string) => (name === "constants" ? { W_OK: 2, X_OK: 1 } : answer(name)) },
    );
    let written = "";
    runInNewContext(PROBE_SCRIPT, {
      require: (name: string) => {
        if (name !== "node:fs") throw new Error(`module is not allowed: ${name}`);
        return fs;
      },
      process: { argv: ["node", JSON.stringify(PATHS)], platform: "linux", stdout: { write: (s: string) => (written += s) } },
    });
    return { calls, out: JSON.parse(written) as Record<string, unknown> };
  };

  it("T1291-r1: под каталогом данных BB нет ни записи, ни открытия на запись, ни удаления — только stat, access и список", () => {
    for (const fail of [undefined, "EACCES", "ENOENT"]) {
      const { calls } = scripted(fail);
      expect(calls.filter((c) => !/^(statSync|accessSync|readdirSync) /.test(c))).toEqual([]);
      expect(calls).toContain("accessSync /srv/bb");
      expect(calls).toContain("accessSync /srv/bb/plugins/imperium");
    }
    for (const mutating of ["openSync", "writeFileSync", "appendFileSync", "createWriteStream", "unlinkSync", "rmSync", "mkdirSync", "renameSync"]) {
      expect(PROBE_SCRIPT).not.toContain(mutating);
    }
  });

  it("(2) EPERM — отказ по правам, для secrets/ остаётся EPERM; прочий код (EROFS) — неизвестно", () => {
    const all = (permission: string, secrets: string) => ({
      platform: "linux",
      writes: ["data_dir", "code_dir", "bb_dir"].map((target) => ({ target, permission })),
      secrets,
    });
    // `passable` при отказе тоже отвечает отказом, поэтому EPERM не превращается в error.
    expect(scripted("EPERM").out).toEqual(all("denied", "EPERM"));
    expect(scripted("EROFS").out).toEqual(all("unknown", "error"));
  });

  it("(3) процесс пробы запускается напрямую, без обёртки песочницы провайдера", async () => {
    const seen: unknown[][] = [];
    await createEnvironmentProbeHandlers({ spawn: fakeSpawn(GOOD, 0, seen) }).probeEnvironment({ paths: PATHS }, context());
    expect(seen.length).toBe(1);
    const [command, args, options] = seen[0] as [string, string[], Record<string, unknown>];
    expect(command).toBe(process.execPath);
    expect(args).toEqual(["-e", PROBE_SCRIPT, JSON.stringify(PATHS)]);
    expect(options.shell).toBeUndefined();
    expect(options.timeout).toBe(10_000);
  });

  it("T1291-r2: процессу отдаётся явное окружение из закрытого перечня и корень диска рабочим каталогом", async () => {
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    vi.stubEnv("IMPERIUM_PARENT_MARKER", "secret");
    vi.stubEnv("SystemRoot", undefined);
    const launched = async () => {
      const seen: unknown[][] = [];
      await createEnvironmentProbeHandlers({ spawn: fakeSpawn(GOOD, 0, seen) }).probeEnvironment({ paths: PATHS }, context());
      return seen[0]![2] as { env: Record<string, string>; cwd: string };
    };
    const plain = await launched();
    expect(plain.env).toEqual({ ELECTRON_RUN_AS_NODE: "1", NODE_V8_COVERAGE: "" });
    expect(plain.cwd).toBe(parse(process.execPath).root);
    vi.stubEnv("SystemRoot", "C:\\Windows");
    expect((await launched()).env).toEqual({ SystemRoot: "C:\\Windows", ELECTRON_RUN_AS_NODE: "1", NODE_V8_COVERAGE: "" });
  });

  it("T1291-r2: настоящий дочерний процесс не получает переменных родителя (кроме PATH от обёртки SDK)", async () => {
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    vi.stubEnv("NODE_V8_COVERAGE", temp());
    vi.stubEnv("IMPERIUM_PARENT_MARKER", "secret");
    let printed = "";
    const spawn = (command: string, _args: readonly string[], options: Parameters<typeof experimental_spawnHostProcess>[2]) => {
      const child = experimental_spawnHostProcess(command, ["-e", "process.stdout.write(JSON.stringify(process.env))"], options!);
      child.stdout!.on("data", (chunk) => (printed += String(chunk)));
      return child;
    };
    await createEnvironmentProbeHandlers({ spawn }).probeEnvironment({ paths: PATHS }, context());
    const env = JSON.parse(printed) as Record<string, string>;
    // `__CF_USER_TEXT_ENCODING` добавляет сама macOS.
    expect(Object.keys(env).filter((k) => k !== "__CF_USER_TEXT_ENCODING").sort()).toEqual(["ELECTRON_RUN_AS_NODE", "NODE_V8_COVERAGE", "PATH"]);
    expect(env.NODE_V8_COVERAGE).toBe("");
  });

  it("T1291-r2: NODE_V8_COVERAGE и NODE_OPTIONS родителя под каталогом данных ничего не создают", async () => {
    const data = temp();
    writeFileSync(join(data, "bb.db"), "x");
    const tree = () => readdirSync(data, { recursive: true }).map(String).sort();
    const before = tree();
    vi.stubEnv("NODE_V8_COVERAGE", join(data, "cov"));
    vi.stubEnv("NODE_OPTIONS", `--cpu-prof --cpu-prof-dir=${join(data, "prof")}`);
    const out = await createEnvironmentProbeHandlers().probeEnvironment({ paths: { data_dir: data, code_dir: data, bb_dir: data, secrets: data } }, context());
    expect(out.method).toBe("process");
    expect(tree()).toEqual(before);
  });

  it("(4) нет experimental_spawnHostProcess или процесс не дал результата — unavailable", async () => {
    const aborted = new AbortController();
    aborted.abort();
    const cases: readonly unknown[] = [
      undefined,
      () => {
        throw new Error("no spawn");
      },
      fakeSpawn(GOOD, "error"),
      fakeSpawn(GOOD, 1),
      fakeSpawn("not json", 0),
      fakeSpawn(JSON.stringify({ platform: "linux", writes: [{ target: "secrets", permission: "allowed" }], secrets: "ok" }), 0),
      fakeSpawn("null", 0),
      fakeSpawn(JSON.stringify({ platform: "linux", writes: [{ target: "data_dir", permission: "verified" }], secrets: "EACCES" }), 0),
      fakeSpawn(JSON.stringify({ platform: "linux", writes: [{ target: "data_dir", permission: "denied" }], secrets: "readable" }), 0),
    ];
    for (const spawn of cases) {
      const out = await createEnvironmentProbeHandlers({ spawn }).probeEnvironment({ paths: PATHS }, context());
      expect(out).toEqual({ method: "unavailable" });
    }
    const out = await createEnvironmentProbeHandlers().probeEnvironment({ paths: PATHS }, context(aborted.signal));
    expect(out).toEqual({ method: "unavailable" });
  });

  it("платформа host: linux и darwin как есть, прочее — other", () => {
    expect(["linux", "darwin", "win32", "freebsd"].map(platformOf)).toEqual(["linux", "darwin", "other", "other"]);
  });
});
