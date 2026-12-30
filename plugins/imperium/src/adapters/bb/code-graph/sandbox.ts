import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { endPrevious, runRecord } from "../check-previous-run.ts";
import { groupGone, killProcess, RUN_MARK, systemProcesses } from "../check-processes.ts";

export interface SandboxCommand {
  readonly root: string;
  readonly cwd: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly writable: readonly string[];
  readonly helpers?: readonly string[];
  /** Переживает перезапуск, даже если на машине в это время выбрали другой проект. */
  readonly record?: string;
  readonly recordRoot?: string;
  readonly checkProgram?: () => Promise<void>;
}
export type SandboxResult = { code: number | null; stdout: string; timedOut: boolean; cancelled: boolean; oversized: boolean };
const OUTPUT_LIMIT = 16 * 1024 * 1024;
const CLEAN_ENV = "/usr/bin/env";
const subpath = (path: string) => `(subpath ${JSON.stringify(path)})`;
const literal = (path: string) => `(literal ${JSON.stringify(path)})`;

export function sandboxProfile(cwd: string, home: string, command: string, writable: readonly string[], helpers: readonly string[]): string {
  const system = ["/System/Library", "/usr/lib", "/usr/share", "/private/var/db/dyld"];
  const programs = [CLEAN_ENV, command, ...helpers];
  const devices = ["/dev/null", "/dev/urandom", "/dev/random"];
  const ancestors = new Set<string>();
  for (const path of [cwd, home, ...programs]) {
    for (let parent = dirname(path); parent !== "/"; parent = dirname(parent)) ancestors.add(parent);
  }
  return [
    "(version 1)", "(allow default)",
    "(deny network*)", "(deny mach-lookup)", "(deny appleevent-send)",
    "(deny file-read*)",
    `(allow file-read* ${[cwd, home, ...system].map(subpath).join(" ")} ${[...programs, ...devices, "/", "/private/etc/localtime"].map(literal).join(" ")})`,
    `(allow file-read-metadata ${[...ancestors].map(literal).join(" ")})`,
    "(deny file-write*)",
    `(allow file-write* ${[home, ...writable].map(subpath).join(" ")} (literal "/dev/null"))`,
    "(deny process-exec)",
    `(allow process-exec ${programs.map(literal).join(" ")})`,
  ].join("\n");
}

export async function runSandbox(input: SandboxCommand, signal: AbortSignal, timeoutMs = 120_000): Promise<SandboxResult> {
  const root = await realpath(input.root);
  const cwd = await realpath(input.cwd);
  const command = await realpath(input.command);
  const helpers = await Promise.all((input.helpers ?? []).map(path => realpath(path)));
  const home = join(root, "sandbox-home");
  for (const dir of [home, join(home, "tmp")]) {
    await mkdir(dir, { mode: 0o700 }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
    if (!(await lstat(dir)).isDirectory()) throw new Error("Каталог песочницы заменён");
  }
  const writable = await Promise.all(input.writable.map(path => realpath(path)));
  if (![cwd, await realpath(home), ...writable].every(path => path === root || path.startsWith(root + "/"))) {
    throw new Error("Каталог построителя вне данных плагина");
  }
  const record = runRecord(input.recordRoot ?? root, input.record ?? cwd);
  const previous = await record.read();
  if (previous !== undefined && !await endPrevious(previous, systemProcesses, killProcess)) throw new Error("Прошлый построитель ещё не завершён");
  signal.throwIfAborted();
  const mark = randomUUID();
  await record.write({ mark });
  const env = { HOME: home, TMPDIR: join(home, "tmp"), PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8",
    GRAPHICLE_NO_UPDATE_NOTIFIER: "1", [RUN_MARK]: mark };
  // SDK дополняет PATH и прокси. Построитель получает только этот список.
  const assignments = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  // Метка видна ещё до exec: у системного sandbox-exec ps скрывает окружение.
  const policy = `;${RUN_MARK}=${mark}\n${sandboxProfile(cwd, home, command, writable, helpers)}`;
  try {
    await input.checkProgram?.();
    signal.throwIfAborted();
  } catch (error) {
    await record.remove(mark);
    throw error;
  }
  const child = spawn("/usr/bin/sandbox-exec", ["-p", policy, CLEAN_ENV, "-i", ...assignments, command, ...input.args], {
    cwd, detached: true, stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
  });
  const pid = child.pid;
  let closed = false;
  const result = new Promise<SandboxResult>(resolve => {
    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let cancelled = false;
    let oversized = false;
    const kill = () => { if (pid !== undefined && !groupGone(pid)) killProcess(-pid); };
    const cancel = () => { cancelled = true; kill(); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > OUTPUT_LIMIT) { oversized = true; kill(); }
      else chunks.push(chunk);
    });
    function settle(code: number | null) {
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      kill();
      resolve({ code, stdout: Buffer.concat(chunks).toString("utf8"), timedOut, cancelled, oversized });
    }
    child.once("error", () => settle(null));
    child.once("close", settle);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });
  try {
    const listed = pid === undefined ? undefined : await systemProcesses().catch(() => undefined);
    const started = !closed && Array.isArray(listed) ? listed.find(one => one.pid === pid)?.started : undefined;
    const run = { mark, ...(pid === undefined ? {} : { pid }), ...(started === undefined ? {} : { started }) };
    if (pid !== undefined) await record.write(run);
    const answer = await result;
    if (!await endPrevious(run, systemProcesses, killProcess)) throw new Error("Построитель ещё не завершён");
    await record.remove(mark);
    return answer;
  } catch (error) {
    if (pid !== undefined) killProcess(-pid);
    await result;
    throw error;
  }
}
