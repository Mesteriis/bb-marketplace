// К-Q2: объектный снимок читает машина проекта, синтаксис TS/JS разбирает Rust.
import { performance as clock } from "node:perf_hooks";
import type { BbPluginApi, ExperimentalHostClient } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { adapterError, type AdapterResult } from "../../core/ports/errors.ts";
import type {
  QualityChangedPath, QualityFileSide, QualityMeasure, QualityMeasurePort, QualityMeasureReason, QualityMeasureRequest,
  QualityMeasuredFile, QualityPolicy, QualityUnmeasured, QualityMeasureOptions,
} from "../../core/ports/quality-measure.ts";
import { codeLanguage, codeLines, codeTest, hasGeneratedMarker, pathSkip, qualityCodeLanguage } from "../../core/quality/code-files.ts";
import { createHostReader } from "./host-read.ts";
import { layerTree } from "./quality-layer-paths.ts";
import { measureLayers } from "./quality-layers.ts";
import { measureI18n } from "./quality-i18n.ts";
import { measurePerformance } from "./quality-performance.ts";
import { PERFORMANCE_BUDGET_MS, readPerformancePolicy } from "./quality-performance-policy.ts";
import { performanceHostResult } from "./quality-performance-host.ts";
import { QUALITY_READ_BATCH, qualityHostContract, type QualityBlob } from "./quality-host.ts";
import { readQualityPolicy } from "./quality-policy-file.ts";

export type QualityMeasureBb = Pick<BbPluginApi, "hosts">;

interface Core {
  call(op: "quality_measure_file" | "quality_i18n" | "quality_imports_file" | "quality_performance", payload: unknown): unknown;
}
type Host = ExperimentalHostClient<typeof qualityHostContract>;
type Policy = { readonly rules: QualityPolicy; readonly excluded: ReadonlySet<string> };
type CodeChange = { readonly change: QualityChangedPath; readonly language: QualityMeasuredFile["language"] };

const MAX_FILES = 200;
const SYMBOL_METRICS = ["complexity", "function_lines"] as const;
const ALL_METRICS = [...SYMBOL_METRICS, "file_lines"] as const;
const DATE = z.iso.date();
const policySchema = z.object({
  revision: z.number().int().nonnegative(),
  mode: z.enum(["observe", "no-regression", "strict"]).optional(),
  profiles: z.object({ static: z.strictObject({ maxComplexity: z.number().int().positive().optional(), required: z.boolean().optional() }).optional() }).optional(),
  exclusions: z.array(z.strictObject({
    profile: z.string().min(1), path: z.string().min(1), reason: z.string().min(1).optional(),
    author: z.string().min(1).optional(), reviewBy: DATE.optional(),
  })).default([]),
});
const symbol = z.strictObject({
  id: z.string(), name: z.string(), line: z.number().int().positive(),
  end_line: z.number().int().positive(), complexity: z.number().int().positive(),
}).refine(({ line, end_line }) => line <= end_line);
const coreAnswer = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("measured"), symbols: z.array(symbol), gaps: z.tuple([]) }),
  z.strictObject({
    status: z.literal("failed"), reason: z.enum(["parse_error", "too_large", "unsupported_language"]),
    symbols: z.tuple([]), gaps: z.tuple([z.string()]),
  }),
]);

class MeasureRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

function policyFrom(blob: QualityBlob, today: string): Policy | "invalid" | null {
  if (blob.kind === "missing") return null;
  if (blob.kind !== "text") return "invalid";
  try {
    const policy = policySchema.parse(JSON.parse(blob.text));
    const excluded = policy.exclusions.filter((item) =>
      item.profile === "static" && (item.reviewBy === undefined || item.reviewBy >= today));
    const rules = { ...(policy.mode === undefined ? {} : { mode: policy.mode }), ...policy.profiles?.static };
    return { rules, excluded: new Set(excluded.map((item) => item.path)) };
  } catch {
    return "invalid";
  }
}

function codeChanges(changes: readonly QualityChangedPath[]): CodeChange[] {
  return changes.flatMap((change) => {
    const language = qualityCodeLanguage(change.path);
    return language === undefined || change.status === "D" ? [] : [{ change, language }];
  }).sort((a, b) => a.change.path < b.change.path ? -1 : a.change.path > b.change.path ? 1 : 0);
}

function skip(change: CodeChange, index: number, policy: Policy | "invalid" | null): QualityMeasureReason | undefined {
  if (policy === "invalid") return "policy_invalid";
  if (index >= MAX_FILES) return "too_many";
  if (policy?.excluded.has(change.change.path)) return "excluded";
  return pathSkip(change.change.path);
}

type Side = { readonly facts: QualityFileSide; readonly reason?: QualityMeasureReason; readonly formatReason?: QualityMeasureReason };
const noSymbols = (lines: number, reason: QualityMeasureReason): Side => ({ facts: { lines, symbols: null }, reason });

const limitParams = z.object({ direction: z.enum(["input", "output"]) });

function sourceFailure(error: unknown): QualityMeasureReason | undefined {
  if (!(error instanceof Error) || error.name !== "RustCoreError" || !("code" in error)) return undefined;
  if (error.code === "core_source_trap") return "tool_error";
  if (error.code === "limit_exceeded" && "params" in error && limitParams.safeParse(error.params).success) return "too_large";
  return undefined;
}

function measureRustText(core: Core, path: string, text: string): Side {
  const lines = codeLines(text);
  const language = codeLanguage(path);
  if (language !== "typescript" && language !== "javascript") return noSymbols(lines, "unsupported_language");
  try {
    const value = core.call("quality_measure_file", { path, text, rules_version: "complexity-1" });
    const parsed = coreAnswer.safeParse(value);
    if (!parsed.success) throw new MeasureRefused("invalid_core_response");
    if (parsed.data.status === "failed") return noSymbols(lines, parsed.data.reason);
    const symbols = parsed.data.symbols.map(({ name, line, end_line, complexity }) => ({ name, line, endLine: end_line, complexity }));
    return { facts: { lines, symbols } };
  } catch (error) {
    const reason = sourceFailure(error);
    if (reason !== undefined) return noSymbols(lines, reason);
    throw error;
  }
}

function source(blob: QualityBlob): { readonly text: string } | { readonly reason: QualityMeasureReason } {
  if (blob.kind === "missing") throw new MeasureRefused("blob_missing");
  if (blob.kind !== "text") return { reason: blob.kind };
  return { text: blob.text };
}

function snapshotReader(host: Host, request: QualityMeasureRequest, signal: AbortSignal) {
  const { hostId, repository, branch, defaultBranch, head, copy } = request;
  const options = { hostId, signal };
  const lookup = { repository, branch, defaultBranch, head };
  const scope = request.performanceScope ?? "card";
  const cached = new Map<string, Map<string, Promise<QualityBlob | null>>>();
  async function blob(commit: string, path: string, catalog?: true) {
    const raw = await host.call("qualityRead", { repository, commit, path, ...(catalog ? { catalog } : {}) }, options);
    const parsed = qualityHostContract.qualityRead.output.safeParse(raw);
    if (!parsed.success) throw new MeasureRefused("invalid_host_response");
    if (!parsed.data.ok) throw new MeasureRefused(parsed.data.reason);
    return parsed.data.blob;
  }
  async function raw(commit: string, path: string) {
    const files = cached.get(commit);
    if (files === undefined) return blob(commit, path);
    const reading = files.get(path) ?? blob(commit, path);
    files.set(path, reading);
    const value = await reading;
    if (value === null) throw new MeasureRefused("git_failed");
    return value;
  }
  async function prepare(commit: string, paths: readonly string[]) {
    const files = cached.get(commit) ?? new Map<string, Promise<QualityBlob | null>>();
    cached.set(commit, files);
    const missing = [...new Set(paths)].filter((path) => !files.has(path));
    for (let at = 0; at < missing.length && !signal.aborted; at += QUALITY_READ_BATCH) {
      const batch = missing.slice(at, at + QUALITY_READ_BATCH);
      const answer = await host.call("qualityReadBatch", { repository, commit, paths: batch }, options).catch(() => undefined);
      const result = qualityHostContract.qualityReadBatch.output.safeParse(answer);
      // Если пакет не прочитался, обычное чтение сохранит независимый исход для каждого файла.
      if (!result.success || !result.data.ok || result.data.blobs.length !== batch.length) continue;
      const { blobs } = result.data;
      batch.forEach((path, i) => files.set(path, Promise.resolve(blobs[i]!)));
    }
  }
  async function readTree(commit: string, queries: z.infer<typeof qualityHostContract.qualityPaths.input>["queries"]) {
    const raw = await host.call("qualityPaths", { repository, commit, queries }, options);
    const result = qualityHostContract.qualityPaths.output.parse(raw);
    if (!result.ok) throw new MeasureRefused(result.reason);
    return { resolve: layerTree(result), limited: result.limited };
  }
  return {
    async tools(path: string, text: string) {
      const result = qualityHostContract.qualitySource.output.safeParse(await host.call("qualitySource", { repository, copy, path, text }, { ...options, timeoutMs: 65_000 }));
      if (!result.success) throw new MeasureRefused("invalid_host_response");
      return result.data;
    },
    async vet(base: string, files: { path: string; previous: string | null; added: boolean }[]) {
      const result = qualityHostContract.qualityVet.output.safeParse(await host.call("qualityVet", { repository, copy, base, head, files },
        { ...options, timeoutMs: 170_000 }));
      if (!result.success) throw new MeasureRefused("invalid_host_response");
      return result.data;
    },
    async snapshot() {
      const raw = await host.call("qualitySnapshot", { ...lookup, ...(scope === "final" ? { performanceOnly: true } : {}) }, options);
      const parsed = qualityHostContract.qualitySnapshot.output.safeParse(raw);
      if (!parsed.success) throw new MeasureRefused("invalid_host_response");
      if (!parsed.data.ok) throw new MeasureRefused(parsed.data.reason);
      return parsed.data;
    },
    async performance(scenario: string, remainingMs: number) {
      const raw = await host.call("qualityPerformance", { ...lookup, scope, scenario, remainingMs }, { ...options, timeoutMs: remainingMs + 4000 });
      const parsed = performanceHostResult.safeParse(raw);
      return parsed.success ? parsed.data : { status: "unavailable" as const };
    },
    signal,
    read: async (commit: string, path: string) => source(await raw(commit, path)),
    tree: readTree,
    prepare,
    raw,
    catalog: (commit: string, path: string) => blob(commit, path, true),
  };
}

type Reader = ReturnType<typeof snapshotReader>;

async function measureText(reader: Reader, core: Core, path: string, text: string): Promise<Side> {
  const language = codeLanguage(path);
  if (language !== "go" && language !== "python") return measureRustText(core, path, text);
  const { complexity, format } = await reader.tools(path, text);
  return {
    facts: {
      lines: codeLines(text),
      symbols: "symbols" in complexity ? complexity.symbols : null,
      ...(format !== undefined && "formatted" in format ? { gofmt: format.formatted } : {}),
    },
    ...("reason" in complexity ? { reason: complexity.reason } : {}),
    ...(format !== undefined && "reason" in format ? { formatReason: format.reason } : {}),
  };
}

async function pairedText(reader: Reader, base: string, head: string, change: QualityChangedPath) {
  const { path, previous, status } = change;
  const target = await reader.read(head, path);
  if ("reason" in target) return { reason: target.reason } as const;
  const earlier = status === "A" ? null : await reader.read(base, previous ?? path);
  if (earlier !== null && "reason" in earlier) return { reason: earlier.reason } as const;
  if (hasGeneratedMarker(target.text) && (earlier === null || hasGeneratedMarker(earlier.text))) {
    return { reason: "generated" } as const;
  }
  return { target, earlier } as const;
}

async function measureFile(reader: Reader, core: Core, base: string, head: string, { change, language }: CodeChange) {
  const { path, previous, status } = change;
  const texts = await pairedText(reader, base, head, change);
  if ("reason" in texts) return texts;
  const { target, earlier } = texts;
  const newer = await measureText(reader, core, path, target.text);
  const older = earlier === null ? null : await measureText(reader, core, previous ?? path, earlier.text);
  const file: QualityMeasuredFile = {
    path, language, isNew: status === "A", isTest: codeTest(path), base: older?.facts ?? null, head: newer.facts,
  };
  const formatReason = language === "go" ? newer.formatReason ?? older?.formatReason : undefined;
  return { file, reason: newer.reason ?? older?.reason, formatReason } as const;
}

type ItemResult = Awaited<ReturnType<typeof measureFile>>;

function itemGaps(item: CodeChange, result: ItemResult): QualityUnmeasured[] {
  const { change: { path }, language } = item;
  const gaps: QualityUnmeasured[] = [];
  if (result.reason !== undefined) {
    const metrics = "file" in result ? SYMBOL_METRICS : ALL_METRICS;
    for (const metric of metrics) gaps.push({ path, language, metric, reason: result.reason });
    if (language === "go" && !("file" in result)) {
      gaps.push({ path, language, metric: "gofmt", reason: result.reason }, { path, language, metric: "govet", reason: result.reason });
    }
  }
  if ("formatReason" in result && result.formatReason !== undefined) gaps.push({ path, language, metric: "gofmt", reason: result.formatReason });
  return gaps;
}

async function goVet(reader: Reader, base: string, list: QualityChangedPath[]) {
  if (list.length === 0) return { gaps: [] };
  const vet = await reader.vet(base, list.map(({ path, previous, status }) => ({ path, previous, added: status === "A" })));
  const missed = vet.ok ? vet.gaps : list.map(({ path }) => ({ path, reason: "deps_missing" as const }));
  const gaps: QualityUnmeasured[] = missed.map(({ path, reason }) => ({ path, reason, metric: "govet", language: "go" }));
  return vet.ok && vet.findings !== undefined ? { gaps, findings: vet.findings } : { gaps };
}

async function measureStatic(reader: Reader, core: Core, base: string, head: string, changed: readonly QualityChangedPath[], configured: Policy | "invalid" | null, partial: boolean) {
  const files: QualityMeasuredFile[] = [];
  const unmeasured: QualityUnmeasured[] = [];
  const goFiles: QualityChangedPath[] = [];
  for (const [index, item] of codeChanges(changed).entries()) {
    const skipped = skip(item, index, configured);
    const result = skipped === undefined ? await measureFile(reader, core, base, head, item).catch((error: unknown) => {
      if (!partial) throw error;
      return { reason: "tool_error" as const };
    }) : { reason: skipped };
    if ("file" in result) {
      files.push(result.file);
      if (item.language === "go") goFiles.push(item.change);
    }
    unmeasured.push(...itemGaps(item, result));
  }
  const vet = await goVet(reader, base, goFiles).catch((error: unknown) => {
    if (!partial) throw error;
    return { gaps: goFiles.map(({ path }): QualityUnmeasured => ({ path, reason: "tool_error", metric: "govet", language: "go" })), findings: undefined };
  });
  return { files, unmeasured: [...unmeasured, ...vet.gaps], ...(vet.findings === undefined ? {} : { govet: vet.findings }) };
}

function observePlan(parsed: ReturnType<typeof readPerformancePolicy>, options?: QualityMeasureOptions) {
  const receive = options?.performancePlan;
  if (receive === undefined) return;
  if (parsed.kind === "missing") return receive(null);
  if (parsed.kind === "enabled") {
    const { budgetMs, onEachCard } = parsed.value;
    receive({ budgetMs, onEachCard });
  }
}

async function measureSnapshot(reader: Reader, core: Core, request: QualityMeasureRequest, options?: QualityMeasureOptions): Promise<QualityMeasure> {
  const started = clock.now();
  const { base, changed, policy, imperiumPolicy } = await reader.snapshot();
  const profiles = readQualityPolicy(imperiumPolicy);
  const performancePolicy = readPerformancePolicy(profiles);
  observePlan(performancePolicy, options);
  const scope = request.performanceScope ?? "card";
  const performance = scope === "card" && profiles.reason ? undefined : await measurePerformance({
    policy: performancePolicy, scope, changed, started, read: reader.performance, core: (op, payload) => core.call(op, payload), signal: reader.signal,
    ...(options?.performanceStarted ? { onStart: options.performanceStarted } : {}),
  });
  const partial = performance === undefined ? {} : { performance };
  const configured = policyFrom(policy, request.today);
  const rules = typeof configured === "object" ? configured?.rules ?? null : configured;
  if (scope === "final") return { base, head: request.head, policy: rules, changed, files: [], unmeasured: [], ...partial };
  const i18n = imperiumPolicy !== undefined
    ? await measureI18n(reader.catalog, (op, payload) => core.call(op, payload), profiles, base, request.head, changed)
    : undefined;
  const layers = imperiumPolicy !== undefined
    ? await measureLayers({ read: reader.raw, tree: reader.tree, prepare: reader.prepare }, (op, payload) => core.call(op, payload), profiles, base, request.head, changed)
    : undefined;
  const snapshot = { base, head: request.head, policy: rules, changed };
  const staticFacts = await measureStatic(reader, core, base, request.head, changed, configured, i18n !== undefined || layers !== undefined || performance !== undefined);
  const translationGaps = i18n?.gaps.map((gap): QualityUnmeasured => ({ ...gap, metric: "i18n", language: "other" })) ?? [];
  return {
    ...snapshot, ...staticFacts, ...partial, ...(i18n && "translations" in i18n ? { translations: i18n.translations } : {}),
    ...(layers?.layers === undefined ? {} : { layers: layers.layers }),
    unmeasured: [...staticFacts.unmeasured, ...translationGaps, ...(layers?.gaps ?? [])],
  };
}

export function createQualityMeasure(bb: QualityMeasureBb, core: Core): QualityMeasurePort {
  const read = createHostReader({ defaultTimeoutMs: PERFORMANCE_BUDGET_MS + 10_000 });
  return {
    async measure(request, options) {
      const result = await read(options, async (signal): Promise<AdapterResult<QualityMeasure>> => {
        if (!DATE.safeParse(request.today).success) {
          return { ok: false, error: adapterError("AdapterRejected", "Неверная дата замера", { reason: "invalid_request" }) };
        }
        try {
          const host = bb.hosts.experimental_client({ contract: qualityHostContract });
          return { ok: true, value: await measureSnapshot(snapshotReader(host, request, signal), core, request, options) };
        } catch (error) {
          if (!(error instanceof MeasureRefused)) throw error;
          return { ok: false, error: adapterError("AdapterRejected", "Замер качества отклонён", { originalDetail: error.reason }) };
        }
      });
      return result.ok ? result.value : result;
    },
  };
}
