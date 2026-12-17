/** A stack sample as a Markdown section, for the exported file and the agent tool. */
import { ROLE_TITLES, type BbRole } from "./usage-processes";
import type { StackTop } from "./usage-stacks";

export interface StackSample {
  at: number;
  role: BbRole;
  pid: number;
  seconds: number;
  top: StackTop[];
  busySamples: number;
  waitingSamples: number;
  /** The full report on this machine. Never exported: it names the user's directory. */
  path: string;
}

const cell = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "/").trim();

export function stackMarkdown(sample: StackSample, when: string): string[] {
  return [
    `## Stack sample: ${ROLE_TITLES[sample.role]}, ${sample.seconds} s at ${when}`,
    "",
    `${sample.busySamples} samples found a thread working, ${sample.waitingSamples} found one waiting.`,
    "",
    "| Function | Library | Samples | State |",
    "| --- | --- | ---: | --- |",
    ...sample.top.map(
      (row) => `| ${cell(row.symbol)} | ${cell(row.library ?? "–")} | ${row.count} | ${row.waiting ? "waiting" : "working"} |`,
    ),
  ];
}
