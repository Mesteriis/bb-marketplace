import type { CleanupKind, CleanupRow, KindReport } from "../../../core/cleanup-plan";
import type { RunCommand, RunResult } from "../run-command";

export interface ApplyResult {
  ok: boolean;
  /** What happened, when there is more to say than done or not done. */
  detail: string | null;
}

/** One kind of thing a cleanup can remove: how to list it, and how to remove one listed row. */
export interface CleanupSource {
  kind: CleanupKind;
  /** The service reads the kind again before each row it applies, however recent the last look. */
  fresh?: boolean;
  /** Never throws: a kind that cannot be read reports `unavailable`. */
  collect(): Promise<KindReport>;
  /** Removes one row this source listed. Never throws. */
  apply(row: CleanupRow): Promise<ApplyResult>;
}

/** A thread with no turn, nothing in the background and no recent activity (src/core/cleanup-plan.ts). */
export interface IdleThread {
  id: string;
  title: string;
}

/** The result, or null when the program could not be started, timed out or exited non-zero. */
export async function runOk(run: RunCommand, file: string, args: readonly string[], timeoutMs?: number): Promise<RunResult | null> {
  try {
    const result = await run(file, args, timeoutMs === undefined ? undefined : { timeoutMs });
    return result.code === 0 ? result : null;
  } catch {
    return null;
  }
}

/** Like `runOk`, but a non-zero exit comes back with its output, for the failure text. */
export async function runAny(run: RunCommand, file: string, args: readonly string[], timeoutMs?: number): Promise<RunResult | null> {
  try {
    return await run(file, args, timeoutMs === undefined ? undefined : { timeoutMs });
  } catch {
    return null;
  }
}

/** The first non-empty line of what a failed program printed, bounded. */
export function failureText(result: RunResult | null): string | null {
  if (result === null) return "The command could not be run.";
  const line = `${result.stderr}\n${result.stdout}`.split("\n").map((entry) => entry.trim()).find((entry) => entry !== "");
  return line === undefined ? null : line.slice(0, 300);
}

/** Each line of newline-delimited JSON that parses; other lines are dropped. */
export function jsonLines(text: string): unknown[] {
  return text.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
