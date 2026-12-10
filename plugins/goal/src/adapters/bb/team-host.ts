import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { commitSha } from "../../core/team-handoff";
export const teamHost = defineRpcContract({
  inspectTeamCheckout: {
    input: z.object({
      checkoutPath: z.string().min(1),
      sourcePath: z.string().min(1).optional(),
      pinnedBase: commitSha.optional(),
      expected: commitSha.optional(),
      includes: z.array(commitSha).max(32).optional(),
    }),
    output: z.object({ commit: commitSha }),
  },
});
