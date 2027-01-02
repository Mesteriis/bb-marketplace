import { Worker } from "node:worker_threads";
import { SCHEME_BOX, type PlacedScheme, type SchemeLayout, type SchemeLayoutInput, type SchemePoint } from "../../core/ports/scheme-layout.ts";
import type { AbortSignalLike } from "../../core/ports/errors.ts";

const OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.layered.spacing.nodeNodeBetweenLayers": "56",
  "elk.spacing.nodeNode": "36",
  "elk.spacing.edgeNode": "18",
  "elk.spacing.edgeEdge": "12",
  "elk.layered.spacing.edgeEdgeBetweenLayers": "12",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.layered.thoroughness": "40",
  "elk.aspectRatio": "1.6",
};

interface ElkInput {
  readonly id: string;
  readonly layoutOptions: Readonly<Record<string, string>>;
  readonly children: readonly { readonly id: string; readonly width: number; readonly height: number }[];
  readonly edges: readonly { readonly id: string; readonly sources: readonly string[]; readonly targets: readonly string[] }[];
}

interface ElkSection {
  readonly startPoint: SchemePoint;
  readonly endPoint: SchemePoint;
  readonly bendPoints?: readonly SchemePoint[];
}
interface ElkResult {
  readonly width?: number;
  readonly height?: number;
  readonly children?: readonly { readonly id: string; readonly x?: number; readonly y?: number }[];
  readonly edges?: readonly { readonly id: string; readonly sections?: readonly ElkSection[] }[];
}

const edgeId = (index: number) => "e" + index;
function elkInput({ nodes, links }: SchemeLayoutInput): ElkInput {
  return {
    id: "scheme",
    layoutOptions: OPTIONS,
    children: nodes.map(({ id }) => ({ id, ...SCHEME_BOX })),
    edges: links.map(({ a, b }, index) => ({ id: edgeId(index), sources: [a], targets: [b] })),
  };
}

function placed(input: SchemeLayoutInput, result: ElkResult): PlacedScheme {
  const edges = new Map(result.edges?.map(edge => [edge.id, edge.sections?.[0]]));
  return {
    width: result.width ?? 0,
    height: result.height ?? 0,
    nodes: (result.children ?? []).map(({ id, x = 0, y = 0 }) => ({ id, x, y })),
    lines: input.links.map((link, index) => {
      const section = edges.get(edgeId(index));
      if (section === undefined) throw new Error("scheme_layout_missing_route");
      return { ...link, points: [section.startPoint, ...(section.bendPoints ?? []), section.endPoint] };
    }),
  };
}

type Work = { readonly result: Promise<ElkResult>; stop(): void };
type Start = (input: ElkInput) => Work;

function start(input: ElkInput): Work {
  // Статический вход остаётся рядом с адаптером и работает после упаковки сервера в один файл.
  // В рабочий поток передаётся только граф и адрес модуля для разрешения установленного пакета.
  const worker = new Worker(new URL(`data:text/javascript,
    import { workerData, parentPort } from "node:worker_threads";
    import { createRequire } from "node:module";
    const ELK = createRequire(workerData.base)("elkjs/lib/elk.bundled.js");
    const result = await new ELK().layout(workerData.input);
    parentPort.postMessage(result);
  `), { workerData: { base: import.meta.url, input }, execArgv: [] });
  const result = new Promise<ElkResult>((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("scheme_layout_worker_exit")));
  });
  return { result, stop: () => { void worker.terminate(); } };
}

const ABORTED = "scheme_layout_aborted";
const TIMEOUT = "scheme_layout_timeout";

interface Job {
  readonly result: Promise<PlacedScheme>;
  cancel(): void;
  waiters: number;
}

function wait(job: Job, signal: AbortSignalLike | undefined): Promise<PlacedScheme> {
  job.waiters++;
  return new Promise((resolve, reject) => {
    let waiting = true;
    function leave() {
      if (!waiting) return false;
      waiting = false;
      signal?.removeEventListener("abort", abort);
      if (--job.waiters === 0) job.cancel();
      return true;
    }
    function abort() {
      if (leave()) reject(new Error(ABORTED));
    }
    signal?.addEventListener("abort", abort);
    if (signal?.aborted) abort();
    void job.result.then(value => { if (leave()) resolve(value); }, error => { if (leave()) reject(error); });
  });
}

function startJob(input: SchemeLayoutInput, start: Start, ms: number, done: (value?: PlacedScheme | typeof TIMEOUT) => void): Job {
  const work = start(elkInput(input));
  let resolve!: (value: PlacedScheme) => void;
  let reject!: (error: unknown) => void;
  const result = new Promise<PlacedScheme>((yes, no) => { resolve = yes; reject = no; });
  let running = true;
  const timer = setTimeout(() => {
    if (stop(TIMEOUT)) reject(new Error(TIMEOUT));
  }, ms);
  function stop(value?: PlacedScheme | typeof TIMEOUT): boolean {
    if (!running) return false;
    running = false;
    clearTimeout(timer);
    done(value);
    work.stop();
    return true;
  }
  function failed(error: unknown) {
    if (stop()) reject(error);
  }
  void work.result.then(answer => {
    if (!running) return;
    const value = placed(input, answer);
    if (stop(value)) resolve(value);
  }).catch(failed);
  return { result, waiters: 0, cancel() { failed(new Error(ABORTED)); } };
}

/** Отказ по сроку бывает и от занятой машины, поэтому помним его недолго. */
const TIMEOUT_KEPT_MS = 60_000;

export function createSchemeLayout({ timeoutMs = 2000, start: begin = start, timeoutKeptMs = TIMEOUT_KEPT_MS }:
  { readonly timeoutMs?: number; readonly start?: Start; readonly timeoutKeptMs?: number } = {}): SchemeLayout & { dispose(): void } {
  const cache = new Map<string, PlacedScheme | { readonly retryAt: number }>();
  const pending = new Map<string, Job>();
  let disposed = false;

  function calculate(input: SchemeLayoutInput, key: string): Job {
    if (pending.size >= 2) throw new Error("scheme_layout_busy");
    const job = startJob(input, begin, Math.min(timeoutMs, 2000), value => {
      pending.delete(key);
      if (value === undefined) return;
      cache.set(key, value === TIMEOUT ? { retryAt: performance.now() + timeoutKeptMs } : value);
      if (cache.size > 12) cache.delete(cache.keys().next().value!);
    });
    pending.set(key, job);
    return job;
  }

  return {
    async place(input, signal) {
      if (disposed || signal?.aborted) throw new Error(ABORTED);
      if (input.nodes.length > 200 || input.links.length > 2000) throw new Error("scheme_layout_too_large");
      const key = JSON.stringify(input);
      const hit = cache.get(key);
      if (hit !== undefined && "retryAt" in hit && performance.now() < hit.retryAt) throw new Error(TIMEOUT);
      if (hit === undefined || "retryAt" in hit) return wait(pending.get(key) ?? calculate(input, key), signal);
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    },
    dispose() {
      disposed = true;
      for (const job of pending.values()) job.cancel();
      cache.clear();
    },
  };
}
