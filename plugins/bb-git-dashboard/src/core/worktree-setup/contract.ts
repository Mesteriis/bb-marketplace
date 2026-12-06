import { z } from "zod";
import { answer } from "../answer.ts";
import { id } from "../workspace.ts";
import { setupConfig, setupReport } from "./model.ts";

/** The owner's interface reads and writes a repository's setup; an agent has no call for it. */
export const setupContract = {
  setupGet: {input: z.object({copyId: id}), output: answer({setup: setupConfig, hash: z.string().regex(/^[a-f0-9]{64}$/), acknowledged: z.boolean()})},
  /** The owner prepares an existing worktree by hand: files from the open copy `copyId`, commands in `target`, only for the setup whose `hash` the dialog showed. */
  setupRun: {input: z.object({copyId: id, target: z.string().min(1).max(4096), hash: z.string().regex(/^[a-f0-9]{64}$/)}), output: answer({report: setupReport})},
  setupSet: {input: z.object({copyId: id, setup: setupConfig}), output: answer({hash: z.string().regex(/^[a-f0-9]{64}$/)})},
};
