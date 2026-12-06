import { z } from "zod";
import { answer } from "../answer.ts";
import { id } from "../workspace.ts";
import { setupConfig } from "./model.ts";

/** The owner's interface reads and writes a repository's setup; an agent has no call for it. */
export const setupContract = {
  setupGet: {input: z.object({copyId: id}), output: answer({setup: setupConfig, hash: z.string().regex(/^[a-f0-9]{64}$/), acknowledged: z.boolean()})},
  setupSet: {input: z.object({copyId: id, setup: setupConfig}), output: answer({hash: z.string().regex(/^[a-f0-9]{64}$/)})},
};
