import { z } from "zod";

export const requirementNeighbor = z.enum(["db", "http", "file"]);
export type RequirementNeighbor = z.infer<typeof requirementNeighbor>;

export const requirementProof = z.strictObject({
  id: z.string().regex(/^R[1-9][0-9]*$/),
  state: z.enum(["pass", "fail", "prepared", "unchecked"]),
  command: z.int().positive().optional(),
  neighbor: requirementNeighbor.optional(),
  observed: z.string().trim().min(1).max(500),
}).refine((proof) => proof.state !== "prepared" || proof.command !== undefined);

export type RequirementProof = z.output<typeof requirementProof>;
