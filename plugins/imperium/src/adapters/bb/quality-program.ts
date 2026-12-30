// Проверенный абсолютный путь к инструменту. Shim нужен только для начального поиска.
import { constants } from "node:fs";
import { access, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { inside, qualityProcess } from "./quality-process.ts";

type Program = "go" | "gofmt" | "python3";
type Probe = Exclude<Program, "gofmt">;
export type ProgramResolution = string | { readonly reason: "timeout" } | undefined;
const TIMEOUT = { reason: "timeout" } as const;
type GoFallback = { readonly go: ProgramResolution };
const PROBE_MS = 5_000;
const SYSTEM_PATH = ["/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin"];
const KNOWN_PATH_VARS = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "MISE_DATA_DIR", "ASDF_DATA_DIR", "GOENV_ROOT", "PYENV_ROOT"] as const;
const PROBE_ARGS: Record<Probe, readonly string[]> = {
  go: ["env", "GOROOT"],
  python3: ["-I", "-c", "import sys;print(sys.executable)"],
};
const found = new Map<Program, { readonly path: string; readonly search: string }>();

const under = (path: string, roots: readonly string[]): boolean => roots.some((root) => inside(path, root));
const inShims = (path: string): boolean => path.split(sep).includes("shims");

function matchesKind(path: string, parent: string, actual: string, shim: boolean): boolean {
  const namedShim = inShims(path) || inShims(parent);
  return shim ? namedShim : !namedShim && !inShims(actual);
}

async function executable(path: string, roots: readonly string[], shim: boolean): Promise<string | undefined> {
  if (!isAbsolute(path) || under(path, roots)) return undefined;
  try {
    const parent = await realpath(dirname(path));
    const actual = await realpath(path);
    if (under(parent, roots) || under(actual, roots)) return undefined;
    if (!matchesKind(path, parent, actual, shim)) return undefined;
    await access(actual, constants.X_OK);
    // В имени запуска shims mise и asdf различают, какой инструмент хотят вызвать.
    if (!(await stat(actual)).isFile()) return undefined;
    return shim ? path : actual;
  } catch {
    return undefined;
  }
}

async function direct(name: Program, search: string, roots: readonly string[]): Promise<string | undefined> {
  for (const dir of search.split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const command = await executable(join(dir, name), roots, false);
    if (command !== undefined) return command;
  }
  return undefined;
}

async function probeEnv(cwd: string, roots: readonly string[]): Promise<Record<string, string>> {
  const local: Record<string, string> = {};
  for (const name of KNOWN_PATH_VARS) {
    const value = process.env[name];
    if (value === undefined || !isAbsolute(value) || under(value, roots)) continue;
    const canonical = await realpath(value).catch(() => undefined);
    if (canonical !== undefined && !under(canonical, roots)) local[name] = canonical;
  }
  const home = await realpath(homedir()).catch(() => cwd);
  return {
    ...local, HOME: under(home, roots) ? cwd : home, TMPDIR: cwd, LC_ALL: "C",
    GOENV: "off", GOWORK: "off", GOTOOLCHAIN: "local", GOPROXY: "off", GOSUMDB: "off", GOVCS: "*:off",
    GOTELEMETRYDIR: join(cwd, "telemetry"), MISE_OFFLINE: "1", MISE_AUTO_INSTALL: "0", MISE_NOT_FOUND_AUTO_INSTALL: "0",
    MISE_YES: "0", MISE_DISABLE_UPDATE_CHECK: "1",
  };
}

function isolatedProbe(shim: string, args: readonly string[], cwd: string) {
  if (process.platform === "darwin") {
    const profile = `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null") (subpath ${JSON.stringify(cwd)}))`;
    return { command: "/usr/bin/sandbox-exec", args: ["-p", profile, shim, ...args] };
  }
  if (process.platform === "linux") {
    return { command: "/usr/bin/unshare", args: ["--user", "--map-current-user", "--net", "--", shim, ...args] };
  }
  return undefined;
}

async function probe(name: Probe, shim: string, cwd: string, roots: readonly string[], signal: AbortSignal): Promise<ProgramResolution> {
  const launch = isolatedProbe(shim, PROBE_ARGS[name], cwd);
  if (launch === undefined) return undefined;
  const env = await probeEnv(cwd, roots);
  const searchPath = [dirname(shim), ...SYSTEM_PATH].join(delimiter);
  const result = await qualityProcess(launch.command, launch.args, { cwd, env, timeoutMs: PROBE_MS, signal, searchPath });
  if ("reason" in result) return result.reason === "timeout" ? TIMEOUT : undefined;
  if (result.code !== 0) return undefined;
  const answer = result.stdout.replace(/\r?\n$/, "");
  if (!isAbsolute(answer) || /[\0\r\n]/.test(answer) || inShims(answer)) return undefined;
  return name === "go" ? join(answer, "bin", "go") : answer;
}

async function resolveWithShim(name: Probe, search: string, roots: readonly string[], signal: AbortSignal): Promise<ProgramResolution> {
  const parent = await realpath(tmpdir()).catch(() => undefined);
  if (parent === undefined || under(parent, roots)) return undefined;
  const bound = AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)]);
  for (const dir of search.split(delimiter)) {
    if (bound.aborted) break;
    if (!isAbsolute(dir)) continue;
    const shim = await executable(join(dir, name), roots, true);
    if (shim === undefined) continue;
    const answer = await probeInScratch(name, shim, parent, roots, bound);
    if (answer !== undefined) return answer;
  }
  return bound.aborted ? TIMEOUT : undefined;
}

async function probeInScratch(name: Probe, shim: string, parent: string, roots: readonly string[], signal: AbortSignal): Promise<ProgramResolution> {
  const cwd = await mkdtemp(join(parent, "imperium-shim-")).catch(() => undefined);
  if (cwd === undefined) return undefined;
  try {
    const answer = await probe(name, shim, cwd, roots, signal);
    return typeof answer === "string" ? await executable(answer, roots, false) : answer;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function resolveProgram(name: Program, search: string, roots: readonly string[], signal: AbortSignal, fallback?: GoFallback): Promise<ProgramResolution> {
  const command = await direct(name, search, roots);
  if (command !== undefined) return command;
  if (name !== "gofmt") return resolveWithShim(name, search, roots, signal);
  const go = fallback === undefined ? await qualityProgram("go", roots, signal) : fallback.go;
  return typeof go === "string" ? executable(join(dirname(go), "gofmt"), roots, false) : go;
}

export async function qualityProgram(name: Program, roots: readonly string[], signal: AbortSignal, fallback?: GoFallback): Promise<ProgramResolution> {
  if (signal.aborted) return TIMEOUT;
  const search = process.env.PATH ?? "";
  const previous = found.get(name);
  if (previous?.search === search && await executable(previous.path, roots, false) === previous.path) return previous.path;
  const path = await resolveProgram(name, search, roots, signal, fallback);
  if (name === "go" && previous?.path !== path) found.delete("gofmt");
  if (typeof path === "string") found.set(name, { path, search });
  else if (previous?.search === search) found.delete(name);
  return path;
}
