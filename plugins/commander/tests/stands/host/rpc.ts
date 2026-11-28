// S26: the owner RPC of the Commander on a live BB stand, over its HTTP API. Nothing here imports Commander code, so the
// same file serves the vitest `stand` project and the node scripts (`node live.ts`, type stripping).
//
// The stand never talks to a host directly: every filesystem effect goes through a plan the Commander of the stand runs.

export interface StandConfig {
  /** The stand BB, e.g. http://10.34.10.166:47167 */
  url: string;
  /** The Mac host endpoint of the stand and the second host's endpoint. */
  macEndpoint: string;
  secondEndpoint: string;
}

export class StandRpcError extends Error {
  code: string;
  status: number;
  /** The reply's own message: for a Commander failure it is the JSON of the error shape ({code, message, retryable, reason}). */
  raw: string;
  constructor(method: string, status: number, code: string, message: string) {
    super(`${method}: ${code}: ${message}`);
    this.code = code;
    this.status = status;
    this.raw = message;
  }
}

export type Ref = { endpoint: string; path: { segments: { t: string }[] } };
export const pathOf = (absolute: string) => ({ segments: absolute.split("/").filter(Boolean).map((t) => ({ t })) });
export const ref = (endpoint: string, absolute: string): Ref => ({ endpoint, path: pathOf(absolute) });

export function createRpc(config: StandConfig) {
  let requests = 0;
  let gate: Promise<void> | null = null;
  async function rpc<T = any>(method: string, input: unknown, signal?: AbortSignal): Promise<T> {
    requests++;
    const waiting = gate;
    gate = null;
    await waiting;
    signal?.throwIfAborted();
    const response = await fetch(`${config.url}/api/v1/plugins/makosh-commander/rpc/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
    });
    const body: any = await response.json();
    if (!response.ok || body.ok !== true) {
      const error = body.error ?? body;
      throw new StandRpcError(method, response.status, String(error.code ?? "unknown"), String(error.message ?? response.status).slice(0, 400));
    }
    return body.result as T;
  }
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const states = ["completed", "failed", "cancelled", "unknown", "awaiting_decision"];
  async function terminal(jobId: string, timeoutMs = 600_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const job = await rpc("job_get", { jobId });
      if (job && states.includes(job.state)) return job;
      await wait(150);
    }
    throw new Error("job did not reach a terminal state in time");
  }
  async function plan(input: Record<string, unknown>) {
    return rpc("plan_create", { newName: null, targetDir: null, sources: [], conflictPolicy: "ask", verify: "size", ...input });
  }
  async function run(input: Record<string, unknown>) {
    const made = await plan(input);
    return terminal((await rpc("plan_run", { planId: made.id, digest: made.digest })).id);
  }
  /** SHA-256 of a file, computed by the host that holds it (the checksum scan of the Commander). */
  async function checksum(file: Ref): Promise<string> {
    const scan = await rpc("scan_start", { kind: "checksum", ref: file });
    const scanId = scan.id ?? scan.scanId;
    if (scan.estimateId) throw new Error("the checksum scan wants an estimate: not expected on a host endpoint");
    for (let i = 0; i < 4000; i++) {
      const got = await rpc("scan_get", { scanId });
      if (got?.job.state === "done" && got.result && "sha256" in got.result) return got.result.sha256;
      if (got && got.job.state !== "running") throw new Error(`checksum scan ${got.job.state}: ${JSON.stringify(got.job.error)}`);
      await wait(150);
    }
    throw new Error("checksum scan did not finish");
  }
  async function listAll(dir: Ref) {
    const found: any[] = [];
    let cursor: string | null = null;
    do {
      const page: any = await rpc("dir_list", { ref: dir, cursor, limit: 1000 });
      found.push(...page.entries);
      cursor = page.cursor;
    } while (cursor !== null);
    return found;
  }
  /**
   * Removes a tree by levels, files first and then the directories from the deepest level up, one plan per batch.
   * A single delete plan of a nested tree stops at a `source_changed` conflict on a parent whose child was just removed
   * (seen on the Mac host as well as on the second host), so the stand does not rely on it.
   */
  async function removeTree(root: Ref): Promise<void> {
    if ((await rpc("entry_stat", { ref: root })) === null) return;
    const files: Ref[] = [];
    const levels: Ref[][] = [];
    let frontier: Ref[] = [root];
    while (frontier.length) {
      levels.push(frontier);
      const next: Ref[] = [];
      for (const dir of frontier) {
        for (const entry of await listAll(dir)) {
          const child: Ref = { endpoint: dir.endpoint, path: { segments: [...dir.path.segments, entry.name] } };
          (entry.kind === "dir" ? next : files).push(child);
        }
      }
      frontier = next;
    }
    const batches = (items: Ref[]) => Array.from({ length: Math.ceil(items.length / 500) }, (_, i) => items.slice(i * 500, i * 500 + 500));
    for (const batch of [...batches(files), ...levels.reverse().flatMap(batches)]) {
      const job = await run({ kind: "delete", sources: batch });
      if (job.state !== "completed") throw new Error(`removeTree: ${job.state} ${JSON.stringify(job.error ?? job.pendingConflict)}`);
    }
  }
  const names = async (dir: Ref) => (await listAll(dir)).map((entry) => ("t" in entry.name ? entry.name.t : "b:" + entry.name.b)).sort();
  return {
    rpc, terminal, plan, run, checksum, listAll, names, removeTree,
    requests: () => requests,
    hold: () => { let release!: () => void; gate = new Promise<void>((resolve) => { release = resolve; }); return release; },
  };
}
export type StandRpc = ReturnType<typeof createRpc>;
