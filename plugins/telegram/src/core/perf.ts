// Aggregated timings only. Keys come from a closed set of stage and method names
// and values are numbers, so a report cannot carry message text, titles or IDs.

// Geometric edges at most 5% apart, so a quantile (an upper edge) never understates a value and
// overstates it by at most 5%. The decision thresholds are edges themselves.
function geometricBounds(edges: readonly number[]) {
  const bounds = [edges[0]!];
  for (let index = 1; index < edges.length; index++) {
    const from = edges[index - 1]!;
    const to = edges[index]!;
    const steps = Math.ceil(Math.log(to / from) / Math.log(1.05));
    for (let step = 1; step < steps; step++) bounds.push(from * (to / from) ** (step / steps));
    bounds.push(to);
  }
  return bounds;
}
export const millisecondBounds = geometricBounds([0.005, 60, 150, 230, 360, 600_000]);
export const byteBounds = [
  256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576, 4194304, 16777216,
] as const;

export const switchStages = ["switch.commit", "switch.frame", "switch.total"] as const;
export const bridgeStages = ["bridge.node.parse", "bridge.node.bytes"] as const;
export type PerfStage = (typeof switchStages)[number] | (typeof bridgeStages)[number];

export type PerfSummary = { n: number; median: number | null; p95: number | null; max: number | null; sum: number };
export type PerfUnanswered = "timeout" | "cancelled";
export type PerfReport = {
  stages: Record<string, PerfSummary>;
  /** Requests that got no answer; they are not part of the durations. */
  unanswered: Record<string, { timeouts: number; cancelled: number }>;
  python: { events: number; loadsMs: number; printMs: number };
};

/** What a transport reports while the counters are on. */
export type PerfProbe = {
  readonly active: boolean;
  stage(name: PerfStage, value: number): void;
  tdlib(method: string, milliseconds: number): void;
  python(events: number, loadsMs: number, printMs: number): void;
  unanswered(method: string, reason: PerfUnanswered): void;
};

// Method names TDLib is asked for are literals in our own code.
const tdlibMethod = /^[a-z][A-Za-z]{0,79}$/;
const maxTdlibMethods = 1000;
const round = (value: number) => Math.round(value * 1000) / 1000;
// Upwards, so shortening a quantile for print never takes it below the value it covers.
const roundUp = (value: number) => Math.ceil(value * 1e6) / 1e6;
const valid = (value: number) => Number.isFinite(value) && value >= 0;

export function createHistogram(bounds: readonly number[]) {
  const counts = new Uint32Array(bounds.length + 1);
  let n = 0;
  let max = 0;
  let sum = 0;
  function quantile(part: number) {
    const rank = Math.ceil(n * part);
    let seen = 0;
    for (let index = 0; index < bounds.length; index++) {
      seen += counts[index]!;
      if (seen >= rank) return Math.min(roundUp(bounds[index]!), max);
    }
    return max;
  }
  return {
    add(value: number) {
      if (!valid(value)) return;
      let low = 0;
      let high = bounds.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (value > bounds[middle]!) low = middle + 1;
        else high = middle;
      }
      counts[low]!++;
      n++;
      sum += value;
      if (value > max) max = value;
    },
    summary(): PerfSummary {
      return n ? { n, median: quantile(0.5), p95: quantile(0.95), max, sum: Math.round(sum * 1e6) / 1e6 }
        : { n: 0, median: null, p95: null, max: null, sum: 0 };
    },
  };
}

export function createPerfStats(rpcMethods: readonly string[]) {
  const methods = new Set(rpcMethods);
  const histograms = new Map<string, ReturnType<typeof createHistogram>>();
  let tdlibMethods = 0;
  const unanswered = new Map<string, { timeouts: number; cancelled: number }>();
  let python = { events: 0, loadsMs: 0, printMs: 0 };
  function add(name: string, value: number, bounds: readonly number[] = millisecondBounds) {
    let histogram = histograms.get(name);
    if (!histogram) histograms.set(name, histogram = createHistogram(bounds));
    histogram.add(value);
  }
  return {
    active: false,
    stage(name: PerfStage, value: number) {
      add(name, value, name === "bridge.node.bytes" ? byteBounds : millisecondBounds);
    },
    rpc(method: string, milliseconds: number) {
      if (methods.has(method)) add(`rpc.${method}`, milliseconds);
    },
    tdlib(method: string, milliseconds: number) {
      if (!tdlibMethod.test(method)) return;
      const name = `tdlib.${method}`;
      if (!histograms.has(name)) {
        if (tdlibMethods >= maxTdlibMethods) return;
        tdlibMethods++;
      }
      add(name, milliseconds);
    },
    unanswered(method: string, reason: PerfUnanswered) {
      if (!tdlibMethod.test(method)) return;
      const name = `tdlib.${method}`;
      let counts = unanswered.get(name);
      if (!counts) {
        if (unanswered.size >= maxTdlibMethods) return;
        unanswered.set(name, counts = { timeouts: 0, cancelled: 0 });
      }
      counts[reason === "timeout" ? "timeouts" : "cancelled"]++;
    },
    python(events: number, loadsMs: number, printMs: number) {
      if (![events, loadsMs, printMs].every(valid)) return;
      python = { events: python.events + events, loadsMs: round(python.loadsMs + loadsMs), printMs: round(python.printMs + printMs) };
    },
    report(): PerfReport {
      const names = [...histograms.keys()].sort();
      const stages = Object.fromEntries(names.map((name) => [name, histograms.get(name)!.summary()]));
      const lost = Object.fromEntries([...unanswered.keys()].sort().map((name) => [name, { ...unanswered.get(name)! }]));
      return { stages, unanswered: lost, python: { ...python } };
    },
    reset() {
      histograms.clear();
      unanswered.clear();
      tdlibMethods = 0;
      python = { events: 0, loadsMs: 0, printMs: 0 };
    },
  };
}

export function formatPerfReport({ stages, unanswered, python }: PerfReport): string {
  return [
    "stage  n  median  p95  max  sum",
    ...Object.entries(stages).map(([name, { n, median, p95, max, sum }]) =>
      `${name}  ${n}  ${median}  ${p95}  ${max}  ${sum}`),
    ...Object.entries(unanswered).map(([name, { timeouts, cancelled }]) =>
      `${name}  unanswered: timeouts ${timeouts}, cancelled ${cancelled}`),
    `python bridge: events ${python.events}, json.loads ${python.loadsMs} ms, print ${python.printMs} ms`,
    "",
  ].join("\n");
}
