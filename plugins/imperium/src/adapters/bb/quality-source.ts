import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { inside, qualityProcess } from "./quality-process.ts";
import { qualityProgram, type ProgramResolution } from "./quality-program.ts";
import { GO_COMPLEXITY, PY_COMPLEXITY } from "./quality-source-programs.ts";

const SOURCE_MS = 30_000;
const MAX_SOURCE_BYTES = 1_048_576;
const symbol = z.strictObject({
  name: z.string().min(1), line: z.number().int().positive(),
  endLine: z.number().int().positive(), complexity: z.number().int().positive(),
}).refine(({ line, endLine }) => line <= endLine);
export const toolReason = z.enum(["tool_missing", "tool_version", "timeout", "parse_error", "no_copy", "deps_missing", "excluded", "tool_error", "too_large"]);
export type ToolReason = z.infer<typeof toolReason>;
const notMeasured = z.strictObject({ reason: toolReason });
const formatAnswer = z.union([z.strictObject({ formatted: z.boolean() }), notMeasured]);
const complexityAnswer = z.union([z.strictObject({ symbols: z.array(symbol) }), notMeasured]);
const testCases = z.array(z.strictObject({
  name: z.array(z.string()).min(1), line: z.int().positive(), end: z.int().positive(),
  stop: z.int().positive().nullable(), assertions: z.int().nonnegative(),
}));

export const sourceToolsContract = {
  input: z.strictObject({ repository: z.string().min(1), copy: z.string().min(1).nullable(), path: z.string().min(1), text: z.string().max(MAX_SOURCE_BYTES) }),
  output: z.strictObject({ ok: z.literal(true), complexity: complexityAnswer, format: formatAnswer.optional() }),
};

export interface QualityToolContext {
  readonly signal: AbortSignal;
  readonly experimental_paths: { readonly dataDir: string; readonly tempDir?: string };
}

export async function qualityScratch(context: QualityToolContext, roots: readonly string[]): Promise<string> {
  const parent = context.experimental_paths.tempDir ?? context.experimental_paths.dataDir;
  const directory = await realpath(parent).catch(() => resolve(parent));
  if (roots.some((root) => inside(directory, root))) throw Error("временный каталог внутри проекта");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return realpath(await mkdtemp(join(directory, "imperium-quality-")));
}

export async function projectRoots(repository: string, copy: string | null): Promise<string[]> {
  const paths = copy === null ? [repository] : [repository, copy];
  return Promise.all(paths.map((path) => realpath(path).catch(() => resolve(path))));
}

export function isolatedEnv(scratch: string): Record<string, string> {
  return {
    HOME: scratch, TMPDIR: scratch, XDG_CONFIG_HOME: scratch, XDG_CACHE_HOME: scratch, LC_ALL: "C",
    GOENV: "off", GOWORK: "off", GOTOOLCHAIN: "local", GO111MODULE: "on", GOFLAGS: "-mod=readonly",
    GOPROXY: "off", GOSUMDB: "off", GOVCS: "*:off", CGO_ENABLED: "0", GOMAXPROCS: "2",
    GOPATH: join(scratch, "gopath"), GOCACHE: join(scratch, "go-cache"), GOTELEMETRYDIR: join(scratch, "telemetry"),
  };
}

export async function existingModuleCache(roots: readonly string[]): Promise<string | undefined> {
  const configured = process.env.GOMODCACHE;
  const firstGoPath = process.env.GOPATH?.split(delimiter)[0];
  const base = firstGoPath && isAbsolute(firstGoPath) ? firstGoPath : join(homedir(), "go");
  const path = configured && isAbsolute(configured) ? configured : join(base, "pkg", "mod");
  const actual = await realpath(path).catch(() => undefined);
  return actual !== undefined && roots.every((root) => !inside(actual, root)) ? actual : undefined;
}

async function helperPath(scratch: string, name: string, text: string): Promise<string> {
  const target = join(scratch, name);
  await writeFile(target, text, { mode: 0o600 });
  return target;
}

async function analyze<T>(
  command: string, args: readonly string[], scratch: string, env: Record<string, string>, input: string, signal: AbortSignal,
  schema: z.ZodType<T>,
): Promise<T | { readonly reason: ToolReason }> {
  const result = await qualityProcess(command, args, { cwd: scratch, env, input, signal, timeoutMs: SOURCE_MS });
  if ("reason" in result) return result;
  if (result.code === 3) return { reason: "tool_version" };
  if (result.code === 2 || /^exit status 2\s*$/m.test(result.stderr)) return { reason: "parse_error" };
  if (result.code !== 0) return { reason: "deps_missing" };
  try {
    return schema.parse(JSON.parse(result.stdout));
  } catch {
    return { reason: "tool_error" };
  }
}

async function formatGo(go: ProgramResolution, roots: readonly string[], scratch: string, input: string, signal: AbortSignal): Promise<z.infer<typeof formatAnswer>> {
  const formatter = await qualityProgram("gofmt", roots, signal, { go });
  if (typeof formatter !== "string") return formatter ?? { reason: "tool_missing" };
  const result = await qualityProcess(formatter, ["-l"], { cwd: scratch, env: isolatedEnv(scratch), input, signal, timeoutMs: SOURCE_MS });
  if ("reason" in result) return result;
  if (result.code !== 0) return { reason: "parse_error" };
  return { formatted: result.stdout === "" };
}

async function goAnalysis<T>(
  command: string, roots: readonly string[], scratch: string, input: string, context: QualityToolContext,
  schema: z.ZodType<T>, args: readonly string[] = [],
) {
  const data = await realpath(context.experimental_paths.dataDir).catch(() => resolve(context.experimental_paths.dataDir));
  if (roots.some((root) => inside(data, root))) throw Error("кэш внутри проекта");
  const cache = join(data, "quality-ast-cache");
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const actualCache = await realpath(cache);
  if (roots.some((root) => inside(actualCache, root))) throw Error("кэш внутри проекта");
  const temp = join(scratch, "go-tmp");
  await mkdir(temp, { mode: 0o700 });
  const env = { ...isolatedEnv(scratch), GOCACHE: actualCache, TMPDIR: temp };
  await writeFile(join(scratch, "go.mod"), "module imperium.invalid/measure\n\ngo 1.18\n", { mode: 0o600 });
  const path = await helperPath(scratch, "gocomplexity.go", GO_COMPLEXITY);
  return analyze(command, ["run", "-buildvcs=false", path, ...args], scratch, env, input, context.signal, schema);
}

const unavailableTool = { reason: "tool_missing" } as const;
const symbols = z.array(symbol).transform((value) => ({ symbols: value }));

async function goSource(command: ProgramResolution, roots: readonly string[], scratch: string, input: string, context: QualityToolContext) {
  const [complexity, format] = await Promise.all([
    typeof command === "string" ? goAnalysis(command, roots, scratch, input, context, symbols).catch(() => unavailableTool) : command ?? unavailableTool,
    formatGo(command, roots, scratch, input, context.signal).catch(() => unavailableTool),
  ]);
  return { ok: true as const, complexity, format };
}

function unavailable(reason: ToolReason, go: boolean): z.infer<typeof sourceToolsContract.output> {
  return { ok: true, complexity: { reason }, ...(go ? { format: { reason } } : {}) };
}

async function pythonSource(command: ProgramResolution, scratch: string, input: string, signal: AbortSignal) {
  if (typeof command !== "string") return unavailable(command?.reason ?? "tool_missing", false);
  const complexity = await pythonAnalysis(command, scratch, input, signal, symbols);
  return { ok: true as const, complexity };
}

async function pythonAnalysis<T>(
  command: string, scratch: string, input: string, signal: AbortSignal, schema: z.ZodType<T>, args: readonly string[] = [],
) {
  const path = await helperPath(scratch, "pycomplexity.py", PY_COMPLEXITY);
  return analyze(command, ["-I", "-B", path, ...args], scratch, isolatedEnv(scratch), input, signal, schema);
}

/** Тот же изолированный синтаксический разбор, без форматирования и команд проекта. */
export async function sourceTestCases(
  program: "go" | "python3", roots: readonly string[], input: string, context: QualityToolContext,
) {
  if (Buffer.byteLength(input) > MAX_SOURCE_BYTES) return { reason: "parse_error" } as const;
  const command = await qualityProgram(program, roots, context.signal);
  if (typeof command !== "string") return command ?? unavailableTool;
  const scratch = await qualityScratch(context, roots);
  try {
    const args = ["--test-cases"];
    return await (program === "go" ? goAnalysis(command, roots, scratch, input, context, testCases, args)
      : pythonAnalysis(command, scratch, input, context.signal, testCases, args));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function qualitySource(input: z.infer<typeof sourceToolsContract.input>, context: QualityToolContext) {
  const path = input.path.toLowerCase();
  const go = path.endsWith(".go");
  if (Buffer.byteLength(input.text) > MAX_SOURCE_BYTES) return unavailable("too_large", go);
  if (!go && !path.endsWith(".py")) return unavailable("parse_error", false);
  const roots = await projectRoots(input.repository, input.copy);
  const command = await qualityProgram(go ? "go" : "python3", roots, context.signal);
  const scratch = await qualityScratch(context, roots).catch(() => undefined);
  if (scratch === undefined) return unavailable("tool_missing", go);
  try {
    if (go) return await goSource(command, roots, scratch, input.text, context);
    return await pythonSource(command, scratch, input.text, context.signal);
  } catch {
    return unavailable("tool_missing", go);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
