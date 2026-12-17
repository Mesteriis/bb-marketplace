/**
 * BB's own processes by role. A role comes from the command line alone, and
 * only the role leaves this module: command lines hold paths.
 */
export const BB_ROLES = [
  "main", "window", "gpu", "utility", "server", "daemon", "bridge",
  "plugin-worker", "provider-worker", "watcher", "other",
] as const;
export type BbRole = (typeof BB_ROLES)[number];

export const ROLE_TITLES: Record<BbRole, string> = {
  main: "App (main process)",
  window: "Window (renderer)",
  gpu: "Graphics (GPU)",
  utility: "App helpers",
  server: "Server",
  daemon: "Host daemon",
  bridge: "App bridge",
  "plugin-worker": "Plugin workers",
  "provider-worker": "Provider bridges",
  watcher: "File watcher",
  other: "Other BB processes",
};

/**
 * The command line must start with the app's own executable: the app's path
 * as an argument of some other program is not the app. The directory the app
 * sits in may have spaces in its name, but a space followed by `/` would be
 * the next argument of another program.
 */
const EXECUTABLE =
  /^((?:(?! \/)[^\n])*?\/bb\.app\/Contents\/)(MacOS\/bb|Frameworks\/bb Helper(?: \([A-Za-z ]+\))?\.app\/Contents\/MacOS\/bb Helper(?: \([A-Za-z ]+\))?)(?= |$)/i;

/** Scripts inside the app that its runtime is started with, by path ending. */
const SCRIPTS: [string, BbRole][] = [
  ["/server/dist/index.js", "server"],
  ["/daemon-bundle.mjs", "daemon"],
  ["/bb-plugin-host-worker.mjs", "plugin-worker"],
  ["/bb-provider-bridge-worker.mjs", "provider-worker"],
  ["/bb-parcel-watcher-child.mjs", "watcher"],
  ["/bb-app-bridge.mjs", "bridge"],
];

/** The role of a process of the BB app, or null for any other process. */
export function bbRole(argv: string): BbRole | null {
  const match = EXECUTABLE.exec(argv);
  if (match === null) return null;
  const [whole, app, executable] = match;
  const rest = argv.slice(whole.length).trim();
  if (executable.toLowerCase() !== "macos/bb") {
    const type = /(?:^|\s)--type=([a-z-]+)/.exec(rest)?.[1];
    return type === "renderer" ? "window" : type === "gpu-process" ? "gpu" : "utility";
  }
  // The app's runtime: nothing but flags is the app itself; otherwise the
  // first argument that is not a flag is the script it runs.
  const script = rest.split(/\s+/).find((word) => word !== "" && !word.startsWith("--"));
  if (script === undefined) return "main";
  if (!script.startsWith(app)) return "other";
  return SCRIPTS.find(([ending]) => script.endsWith(ending))?.[1] ?? "other";
}

export interface ProcessInput {
  pid: number;
  argv: string;
  /** Percent of one core. */
  cpuPercent: number;
  rssBytes: number;
  /** CPU time since the process started, in ms; null when unknown. */
  cpuMs: number | null;
  /** The pid with the process's start time, so a reused pid reads as another process; absent when unknown. */
  key?: string | null;
}

export interface RoleUsage {
  role: BbRole;
  count: number;
  /** Percent of one core, summed over the role's processes. */
  cpuPercent: number;
  rssBytes: number;
  /** CPU time of the processes that report it; null when none does. */
  cpuMs: number | null;
  /** The role's busiest process: the one a stack sample is taken from. */
  topPid: number;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** BB's processes summed per role, busiest role first. */
export function roleUsage(rows: readonly ProcessInput[]): RoleUsage[] {
  const roles = new Map<BbRole, RoleUsage & { topCpu: number }>();
  for (const row of rows) {
    const role = bbRole(row.argv);
    if (role === null) continue;
    const entry = roles.get(role);
    if (entry === undefined) {
      roles.set(role, { role, count: 1, cpuPercent: row.cpuPercent, rssBytes: row.rssBytes, cpuMs: row.cpuMs, topPid: row.pid, topCpu: row.cpuPercent });
      continue;
    }
    entry.count += 1;
    entry.cpuPercent += row.cpuPercent;
    entry.rssBytes += row.rssBytes;
    if (row.cpuMs !== null) entry.cpuMs = (entry.cpuMs ?? 0) + row.cpuMs;
    if (row.cpuPercent > entry.topCpu) {
      entry.topCpu = row.cpuPercent;
      entry.topPid = row.pid;
    }
  }
  return [...roles.values()]
    .map(({ topCpu: _topCpu, ...usage }) => ({ ...usage, cpuPercent: round1(usage.cpuPercent) }))
    .sort((a, b) => b.cpuPercent - a.cpuPercent || b.rssBytes - a.rssBytes);
}
