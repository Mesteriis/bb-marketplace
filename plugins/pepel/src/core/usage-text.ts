/**
 * The usage summary as Markdown: what the agent tool, the CLI and the
 * exported file all print.
 */
import type { PluginRow } from "./usage-plugins";
import { ROLE_TITLES, type RoleUsage } from "./usage-processes";
import type { ContextUsage, TokenUsage } from "./usage-tokens";

export interface ThreadUsage {
  threadId: string;
  title: string | null;
  /** Share of the whole machine, 0–100; null when the thread ran nothing at the last reading. */
  cpu: number | null;
  memBytes: number | null;
  tokens: TokenUsage | null;
  context: ContextUsage | null;
}

export interface UsageSnapshot {
  at: number;
  /** When the snapshot the plugin growth is measured from was taken; null when there is none. */
  previousAt?: number | null;
  processes: RoleUsage[];
  /** Null when BB's plugin list could not be read. */
  plugins: PluginRow[] | null;
  threads: ThreadUsage[];
  /** Limits of this snapshot the reader should know. */
  notes: string[];
}

const DASH = "–";
const MIB = 1_048_576;

export function bytesText(bytes: number): string {
  const mib = Math.round(bytes / MIB);
  return mib < 1024 ? `${mib} MB` : `${(bytes / MIB / 1024).toFixed(2)} GB`;
}

const two = (value: number) => String(value).padStart(2, "0");

/** `381 ms`, `23.9 s`, `6 min 54 s`, `24 h 52 min`. */
export function durationText(ms: number): string {
  // Each unit is chosen on the rounded figure, so none prints its own full count (`60.0 s`).
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`;
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${two(seconds % 60)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${Math.floor(minutes / 60)} h ${two(minutes % 60)} min`;
}

/** `850`, `45K`, `1.25M`. */
export function tokensText(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}K`;
  return `${Number((tokens / 1_000_000).toFixed(2))}M`;
}

function contextText(context: ContextUsage | null): string {
  if (context === null || context.usedTokens === null) return DASH;
  const used =
    context.percent !== null && context.windowTokens !== null
      ? `${Number(context.percent.toFixed(1))} % of ${tokensText(context.windowTokens)}`
      : tokensText(context.usedTokens);
  const compact = context.compactAtTokens === null ? "" : `, compacts at ${tokensText(context.compactAtTokens)}`;
  return `${used}${compact}${context.estimated ? ", estimated" : ""}`;
}

export function deltaText(delta: PluginRow["delta"]): string {
  if (delta === null) return DASH;
  if (delta.count === 0 && delta.errorCount === 0) return "no calls";
  const errors = delta.errorCount > 0 ? `, +${delta.errorCount} errors` : "";
  return `+${delta.count} calls, +${durationText(delta.totalMs)}${errors}`;
}

/** A table cell: one line, no column breaks. */
const cell = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
const row = (cells: readonly (string | number)[]) => `| ${cells.map((value) => cell(String(value))).join(" | ")} |`;
const optional = (value: number | null | undefined, text: (value: number) => string) =>
  value === null || value === undefined ? DASH : text(value);

/** `2026-12-17 19:30` in `timeZone`, or in the machine's own. */
export function stamp(at: number, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

/** The same snapshot with thread titles left out: the copy that may leave the machine. */
export function withoutTitles(snapshot: UsageSnapshot): UsageSnapshot {
  return { ...snapshot, threads: snapshot.threads.map((thread) => ({ ...thread, title: null })) };
}

export interface MarkdownOptions {
  /** Time zone of the heading; the machine's own when left out. */
  timeZone?: string;
  /** Most plugin and thread rows to print; the rest are counted in a line below. */
  maxRows?: number;
}

export function usageMarkdown(snapshot: UsageSnapshot, options: MarkdownOptions = {}): string[] {
  const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY;
  const lines = [`# Makosh Pepel usage, ${stamp(snapshot.at, options.timeZone)}`, "", "## BB processes", ""];
  if (snapshot.processes.length === 0) lines.push("No BB process was found.");
  else {
    lines.push(row(["Role", "Processes", "CPU, % of one core", "Memory", "CPU time"]), "| --- | ---: | ---: | ---: | ---: |");
    for (const entry of snapshot.processes) {
      lines.push(row([ROLE_TITLES[entry.role], entry.count, entry.cpuPercent, bytesText(entry.rssBytes), optional(entry.cpuMs, durationText)]));
    }
  }

  lines.push("", "## Plugins", "");
  if (snapshot.plugins === null) lines.push("BB's plugin list could not be read.");
  else if (snapshot.plugins.length === 0) lines.push("No plugin has handled a call yet.");
  else {
    lines.push(
      "Handler time is how long callers waited, not processor time; a plugin that waits on the network reads high.",
      "",
      row(["Plugin", "Calls", "Time", "Average", "Longest", "Errors", "Since previous snapshot"]),
      "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
    );
    for (const plugin of snapshot.plugins.slice(0, maxRows)) {
      lines.push(row([
        plugin.id, plugin.count, durationText(plugin.totalMs), durationText(plugin.averageMs), durationText(plugin.maxMs),
        plugin.errorCount, deltaText(plugin.delta),
      ]));
    }
    if (snapshot.plugins.length > maxRows) lines.push("", `${snapshot.plugins.length - maxRows} more plugins with less handler time are not listed.`);
  }

  lines.push("", "## Threads", "");
  if (snapshot.threads.length === 0) lines.push("No thread has been active in the last day.");
  else {
    lines.push(
      row(["Thread", "CPU, % of the machine", "Memory", "Tokens", "Cached input", "Output", "Last turn", "Context"]),
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    );
    for (const thread of snapshot.threads.slice(0, maxRows)) {
      lines.push(row([
        thread.title === null ? thread.threadId : `${thread.title} (${thread.threadId})`,
        optional(thread.cpu, (cpu) => String(Math.round(cpu * 10) / 10)),
        optional(thread.memBytes, bytesText),
        optional(thread.tokens?.totalTokens, tokensText),
        optional(thread.tokens?.cachedInputTokens, tokensText),
        optional(thread.tokens?.outputTokens, tokensText),
        optional(thread.tokens?.lastTurnTokens, tokensText),
        contextText(thread.context),
      ]));
    }
    if (snapshot.threads.length > maxRows) lines.push("", `${snapshot.threads.length - maxRows} more threads are not listed.`);
  }
  if (snapshot.notes.length > 0) lines.push("", ...snapshot.notes);
  return lines;
}
