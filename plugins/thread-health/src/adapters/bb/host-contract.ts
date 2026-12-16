// What the host entry answers on the thread's machine. Shared by host.ts and the server.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { attachmentWeightSchema, copyVerificationSchema } from "../../core/contract.ts";

const path = z.string().min(1).max(4096);

/** Only what a Codex session id looks like: hex digits and dashes, so it can never name a folder or a glob. */
export const sessionIdSchema = z.string().regex(/^[0-9a-fA-F-]{8,64}$/);

export const hostContract = defineRpcContract({
  scanSession: {
    input: z.object({ sessionId: sessionIdSchema, codexHome: z.string().max(4096).nullable() }),
    output: z.object({ found: z.boolean(), attachments: attachmentWeightSchema.nullable() }),
  },
  exists: {
    input: z.object({ path }),
    output: z.object({ exists: z.boolean() }),
  },
  writeText: {
    input: z.object({ path, text: z.string().max(8_000_000), storageRoot: path }),
    output: z.object({ ok: z.literal(true) }),
  },
  verifyCopies: {
    input: z.object({ manifestPath: path, oldRoot: path, newRoot: path }),
    output: copyVerificationSchema,
  },
});
