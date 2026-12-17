/**
 * "Free memory": PEPEL's own `pepel free`. PEPEL chooses the steps: by
 * default it may stop helpers that applications left behind, suspend quiet
 * agent sessions and flush the file cache. The preview is PEPEL's own text
 * and is shown before anything runs; `--yes` then runs the steps it marked.
 * `--all`, which adds the steps PEPEL leaves unmarked, is never passed.
 */
import type { RunCommand } from "../run-command";
import { failureText, runAny } from "./source";

const ABSENT = "PEPEL is not installed.";
const MAX_TEXT = 12_000;
const CUT = "\n… PEPEL listed more than fits here; run `pepel free` in a terminal to see all of it.";
/** PEPEL's text, cut with a visible mark when it is too long to show whole. */
const bounded = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length <= MAX_TEXT ? trimmed : `${trimmed.slice(0, MAX_TEXT)}${CUT}`;
};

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
      return { available: true, text: bounded(result.stdout) };
    },
    async apply() {
      const result = await runAny(run, pepel, ["free", "--yes"], 120_000);
      if (result === null) return { ok: false, text: ABSENT };
      if (result.code !== 0) return { ok: false, text: failureText(result) ?? "PEPEL could not free memory." };
      return { ok: true, text: bounded(result.stdout) };
    },
  };
}
