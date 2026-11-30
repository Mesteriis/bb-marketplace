import { z } from "zod";
import { reviewDiffSchema } from "../../core/code-review/diff.ts";
import { failure, id } from "../../core/workspace.ts";

export const changesTarget = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("commit"), sha:z.string().regex(/^[a-f0-9]{7,64}$/i)}),
  z.object({kind:z.literal("branch")}), z.object({kind:z.literal("uncommitted")}),
]);
export const input = z.object({threadId:id,target:changesTarget});
export const threadChangesContract = {input, output:z.discriminatedUnion("ok", [failure,
  z.object({ok:z.literal(true), branch:z.string().nullable(), head:z.string().nullable(),
    base:z.string().nullable(), value:reviewDiffSchema}),
])};
