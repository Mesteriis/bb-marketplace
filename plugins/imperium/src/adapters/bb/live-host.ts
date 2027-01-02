import { experimental_spawnHostProcess } from "@get-bb/plugin-sdk/process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { clearTimeout, setTimeout } from "node:timers";
import { checkoutCheckCopy } from "./check-workspace-restore.ts";
import { matchesHostProgram, putHostFile } from "./host-program.ts";
import { LIVE_LEASE_MS, LIVE_POLL_MS, LIVE_READY_MS, LiveReply, liveRefusal, type LiveAction, type LiveAnswer, type LiveHostStart, type LiveStart } from "./live-contract.ts";
import { createGitLaunch, workspaceGit } from "./projects-repo-facts-host.ts";
import { resolved } from "./request-branch-git.ts";

type Context = { readonly experimental_paths: { readonly dataDir: string; readonly tempDir?: string }; readonly signal: AbortSignal };
type Child = ReturnType<typeof experimental_spawnHostProcess>;
type Optional = { readonly leaseMs?: number; readonly preferredPort?: number; readonly chrome?: string | null;
  readonly pollMs?: number; readonly readyMs?: number };
const script = "imperium-live.mjs";

class WatchedLive {
  private readonly child: Child;
  private id = 0;
  private readonly pending = new Map<number, (answer: LiveAnswer) => void>();
  private readonly preparation = new AbortController();
  private result?: Promise<LiveAnswer>;
  private settled?: LiveAnswer;
  private closed = false;
  private stopReply?: Promise<LiveAnswer>;

  constructor(root: string, ttlMs: number, leaseMs: number, forget: () => void) {
    this.child = experimental_spawnHostProcess(process.execPath, [join(root, script), root, String(leaseMs), String(ttlMs)], {
      cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME, ELECTRON_RUN_AS_NODE: "1" },
      detached: true, stdio: ["pipe", "pipe", "ignore"],
    });
    const output = createInterface({ input: this.child.stdout! });
    output.on("line", line => {
      try {
        const { id, answer } = JSON.parse(line) as { id: number; answer: unknown };
        const result = LiveReply.safeParse(answer);
        this.pending.get(id)?.(result.success ? result.data : liveRefusal("invalid_host_reply"));
      } catch { void this.stop(); }
    });
    const closed = () => {
      if (this.closed) return;
      this.closed = true;
      this.preparation.abort();
      // Терминальный ответ с хвостом живёт до следующего опроса, даже если стенд уже убран.
      setTimeout(forget, LIVE_READY_MS).unref();
      for (const resolve of this.pending.values()) resolve(liveRefusal("stopped"));
    };
    this.child.once("close", closed);
    this.child.once("error", closed);
    this.child.stdin?.on("error", () => { if (!this.closed) this.child.kill("SIGTERM"); });
  }

  private send(id: number, operation: string, input?: unknown) {
    this.child.stdin?.write(JSON.stringify({ id, operation, input }) + "\n");
  }

  async ask(operation: "hello" | "start" | "progress" | "act" | "stop", input?: unknown, timeoutMs = 40_000): Promise<LiveAnswer> {
    if (this.closed) return liveRefusal("stopped");
    const id = ++this.id;
    return new Promise(resolve => {
      const timer = setTimeout(() => settle(liveRefusal("host_timeout")), timeoutMs);
      const settle = (answer: LiveAnswer) => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(answer);
      };
      this.pending.set(id, settle);
      this.send(id, operation, input);
    });
  }

  prepare(work: (signal: AbortSignal) => Promise<LiveAnswer>) {
    this.result = work(this.preparation.signal).then(answer => {
      this.settled = answer;
      return answer;
    });
  }

  async report(pollMs: number, signal?: AbortSignal): Promise<LiveAnswer> {
    const cancel = () => void this.stop();
    if (signal?.aborted) { await this.stop(); return liveRefusal("stopped"); }
    signal?.addEventListener("abort", cancel, { once: true });
    let cancelTimer = () => {};
    try {
      const deadline = new Promise<undefined>(done => {
        const timer = setTimeout(() => done(undefined), pollMs);
        cancelTimer = () => clearTimeout(timer);
      });
      const answer = await Promise.race([this.result, deadline]);
      if (signal?.aborted) return liveRefusal("stopped");
      if (answer !== undefined) return answer;
      const status = await this.ask("progress", undefined, 600);
      if (signal?.aborted) return liveRefusal("stopped");
      return this.settled ?? (status.ok ? status : { ok: true, state: "starting" });
    } finally {
      cancelTimer();
      signal?.removeEventListener("abort", cancel);
    }
  }

  beat(): LiveAnswer {
    if (this.closed || this.stopReply) return liveRefusal("stopped");
    this.send(0, "beat");
    return { ok: true };
  }

  get stopping(): boolean { return this.stopReply !== undefined; }

  stop(): Promise<LiveAnswer> {
    this.preparation.abort();
    return this.stopReply ??= this.ask("stop").then(answer => {
      this.child.stdin?.end();
      return answer.ok || answer.reason === "stopped" ? { ok: true } : answer;
    });
  }
}

export function createLiveHostHandlers(options: Optional = {}) {
  const sessions = new Map<string, WatchedLive>();
  return {
    async liveStart(input: LiveHostStart, context: Context): Promise<LiveAnswer> {
      if (sessions.has(input.id)) return liveRefusal("already_started");
      if (context.signal.aborted) return liveRefusal("stopped");
      if (!input.programs.every(matchesHostProgram)) return liveRefusal("program_unavailable");
      const root = await installLivePrograms(context.experimental_paths.dataDir, input.programs);
      if (!root) return liveRefusal("program_unavailable");
      if (sessions.has(input.id) || context.signal.aborted) {
        await rm(root, { force: true, recursive: true });
        return liveRefusal(context.signal.aborted ? "stopped" : "already_started");
      }
      let keeper: WatchedLive;
      try {
        keeper = new WatchedLive(root, input.ttlMs, options.leaseMs ?? LIVE_LEASE_MS, () => {
          if (sessions.get(input.id) === keeper) sessions.delete(input.id);
        });
      } catch {
        await rm(root, { force: true, recursive: true });
        return liveRefusal("program_unavailable");
      }
      sessions.set(input.id, keeper);
      keeper.prepare(signal => prepareLive(input, root, keeper, signal, options));
      return keeper.report(options.pollMs ?? LIVE_POLL_MS, context.signal);
    },
    async liveWait({ id }: { id: string }, context?: Context): Promise<LiveAnswer> {
      return sessions.get(id)?.report(options.pollMs ?? LIVE_POLL_MS, context?.signal) ?? liveRefusal("stopped");
    },
    liveBeat({ id }: { id: string }): LiveAnswer { return sessions.get(id)?.beat() ?? liveRefusal("stopped"); },
    async liveAct({ id, act }: { id: string; act: LiveAction }): Promise<LiveAnswer> {
      return sessions.get(id)?.ask("act", act) ?? liveRefusal("stopped");
    },
    async liveStop({ id }: { id: string }): Promise<LiveAnswer> {
      const session = sessions.get(id);
      const answer = await session?.stop();
      if (sessions.get(id) === session) sessions.delete(id);
      return answer ?? { ok: true };
    },
  };
}

// Версии лежат только в каталоге аренды: сторож удаляет их вместе с копией и профилем при остановке.
async function installLivePrograms(dataDir: string, [watch, browser]: LiveHostStart["programs"]): Promise<string | undefined> {
  const root = await mkdtemp(join(dataDir, "imperium-live-")).catch(() => undefined);
  if (!root) return undefined;
  try {
    await putHostFile(join(root, script), watch.text, 0o600);
    await putHostFile(join(root, "imperium-live-browser.mjs"), browser.text, 0o600);
    return root;
  } catch {
    await rm(root, { force: true, recursive: true });
    return undefined;
  }
}

async function prepareLive(input: LiveStart, root: string, keeper: WatchedLive, signal: AbortSignal, options: Optional) {
  const booted = await keeper.ask("hello", undefined, 3_000);
  if (!booted.ok) {
    const stopped = keeper.stopping;
    await keeper.stop();
    await rm(root, { force: true, recursive: true });
    return liveRefusal(stopped ? "stopped" : "program_unavailable");
  }
  const copy = join(root, "copy");
  try {
    const located = await workspaceGit(input.repository);
    const launch = createGitLaunch();
    const head = located && await resolved(args => launch([...located.prefix, ...args], { command: located.command,
      cwd: input.repository, env: located.env, timeoutMs: 15_000, signal }), "HEAD");
    if (!located || !head || head !== input.head || signal.aborted) {
      const reason = signal.aborted ? "stopped" : !head ? "copy_unavailable" : "copy_head_changed";
      await keeper.stop();
      return liveRefusal(reason);
    }
    await mkdir(copy);
    await checkoutCheckCopy(input.repository, copy, input.head, located.command, launch, signal);
    const readyMs = options.readyMs ?? LIVE_READY_MS;
    return await keeper.ask("start", { command: input.command, ready: input.ready, stop: input.stop, readyMs,
      preferred: options.preferredPort ?? 0, chrome: options.chrome ?? (options.chrome === null ? null : process.env.IMPERIUM_CHROME) }, readyMs + 4_000);
  } catch {
    const reason = signal.aborted ? "stopped" : "copy_unavailable";
    await keeper.stop();
    return liveRefusal(reason);
  }
}
