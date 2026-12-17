/**
 * "Free memory": PEPEL's own `pepel free` with its default steps (flushing
 * the file cache). `--all`, which also stops programs, is never passed.
 */
import type { RunCommand } from "../run-command";
import { failureText, runAny } from "./source";

const ABSENT = "PEPEL is not installed.";
const MAX_TEXT = 4_000;

export interface MemoryFree {
  /** What `pepel free` would do, in its own words. */
  preview(): Promise<{ available: boolean; text: string }>;
  apply(): Promise<{ ok: boolean; text: string }>;
}

export function createMemoryFree(run: RunCommand, pepel: string): MemoryFree {
  return {
    async preview() {
      const result = await runAny(run, pepel, ["free"], 30_000);
      if (result === null) return { available: false, text: ABSENT };
      if (result.code !== 0) return { available: false, text: failureText(result) ?? "PEPEL could not preview." };
      return { available: true, text: result.stdout.trim().slice(0, MAX_TEXT) };
    },
    async apply() {
      const result = await runAny(run, pepel, ["free", "--yes"], 120_000);
      if (result === null) return { ok: false, text: ABSENT };
      if (result.code !== 0) return { ok: false, text: failureText(result) ?? "PEPEL could not free memory." };
      return { ok: true, text: result.stdout.trim().slice(0, MAX_TEXT) };
    },
  };
}
