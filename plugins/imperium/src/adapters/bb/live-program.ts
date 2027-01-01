import { readHostProgram } from "./host-program-source.ts";
import type { LiveHostStart } from "./live-contract.ts";

export async function readLivePrograms(): Promise<LiveHostStart["programs"]> {
  return Promise.all([readHostProgram("imperium-live.mjs"), readHostProgram("imperium-live-browser.mjs")]);
}
