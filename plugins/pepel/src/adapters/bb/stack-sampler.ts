/**
 * A stack sample of one of BB's own processes, taken with macOS's `sample`.
 * `sample` looks at the process from outside: the process gets no signal and
 * is not restarted. Only a process that is BB's right now and belongs to
 * this user is sampled, and one sample runs at a time.
 */
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { type BbRole, type ProcessInput, bbRole } from "../../core/usage-processes";
import { parseSampleReport } from "../../core/usage-stacks";
import type { StackSample } from "../../core/usage-stacks-text";
import { failureText } from "./cleanup/source";
import type { RunCommand } from "./run-command";
import { STACKS_KEPT } from "./usage-store";

export const SAMPLE_SECONDS = 10;
const SAMPLE_BIN = "/usr/bin/sample";
const PS_BIN = "/bin/ps";
/** "Other" is a thread's wrapper started with the app's runtime, not BB itself. */
const NOT_SAMPLED: ReadonlySet<BbRole> = new Set(["other"]);

export type StackResult = { ok: true; sample: StackSample } | { ok: false; error: string };

export interface StackSampler {
  sample(pid: number): Promise<StackResult>;
}

export interface StackSamplerOptions {
  platform: NodeJS.Platform;
  /** The user the plugin server runs as; null where the OS has no such thing. */
  uid: number | null;
  /** Where the full reports go. */
  dir: string;
  run: RunCommand;
  readProcesses(): Promise<ProcessInput[]>;
  now(): number;
}

const two = (value: number) => String(value).padStart(2, "0");
/** `20261217-193000`, in UTC so file names sort and never depend on the machine's zone. */
export function fileStamp(at: number): string {
  const date = new Date(at);
  return (
    `${date.getUTCFullYear()}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}` +
    `-${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}`
  );
}

/** What a refusal says when taking the sample itself broke. */
export const sampleFailure = (error: unknown) =>
  `The stack sample failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300);

export function createStackSampler(options: StackSamplerOptions): StackSampler {
  let running = false;

  const find = async (pid: number) => (await options.readProcesses()).find((entry) => entry.pid === pid);

  async function take(pid: number): Promise<StackResult> {
    const refused = `Process ${pid} is not one of BB's own processes.`;
    const row = await find(pid);
    const role = row === undefined ? null : bbRole(row.argv);
    if (role === null || NOT_SAMPLED.has(role)) return { ok: false, error: refused };

    const owner = await options.run(PS_BIN, ["-o", "uid=", "-p", String(pid)]).catch(() => null);
    if (owner === null || owner.code !== 0) return { ok: false, error: refused };
    const uid = owner.stdout.trim();
    if (options.uid === null || !/^\d+$/.test(uid) || Number(uid) !== options.uid) {
      return { ok: false, error: `Process ${pid} belongs to another user.` };
    }

    const at = options.now();
    await mkdir(options.dir, { recursive: true });
    const path = join(options.dir, `stacks-${role}-${fileStamp(at)}.txt`);
    const result = await options
      .run(SAMPLE_BIN, [String(pid), String(SAMPLE_SECONDS), "-file", path], { timeoutMs: (SAMPLE_SECONDS + 60) * 1000 })
      .catch(() => null);
    if (result === null || result.code !== 0) {
      await rm(path, { force: true }).catch(() => undefined);
      return { ok: false, error: failureText(result) ?? "sample failed without saying why." };
    }
    // The pid was checked before `sample` ran. If it names another process
    // now, what was sampled may not be the process that was checked.
    const after = await find(pid).catch(() => undefined);
    const same = after === undefined || (after.key ?? null) === (row?.key ?? null);
    if (!same) {
      await rm(path, { force: true }).catch(() => undefined);
      return { ok: false, error: `Process ${pid} ended while it was sampled.` };
    }
    const report = parseSampleReport(await readFile(path, "utf8").catch(() => ""));
    if (report === null) return { ok: false, error: "sample wrote no report that can be read." };
    await dropOld().catch(() => undefined);
    return {
      ok: true,
      sample: {
        at, role, pid, seconds: SAMPLE_SECONDS, path,
        top: report.top, busySamples: report.busySamples, waitingSamples: report.waitingSamples,
      },
    };
  }

  /** Reports this module wrote, beyond the newest few. Nothing else in the directory is touched. */
  async function dropOld(): Promise<void> {
    const names = (await readdir(options.dir).catch(() => [] as string[]))
      .filter((name) => /^stacks-[a-z-]+-\d{8}-\d{6}\.txt$/.test(name))
      .sort((a, b) => a.slice(-19).localeCompare(b.slice(-19)));
    for (const name of names.slice(0, Math.max(0, names.length - STACKS_KEPT))) {
      await rm(join(options.dir, name), { force: true });
    }
  }

  return {
    async sample(pid) {
      if (options.platform !== "darwin") return { ok: false, error: "Stack samples need macOS." };
      if (running) return { ok: false, error: "A stack sample is already running." };
      running = true;
      try {
        return await take(pid);
      } catch (error) {
        return { ok: false, error: sampleFailure(error) };
      } finally {
        running = false;
      }
    },
  };
}
