// RPC schemas of the plugin, shared by the server and the app. Plain zod: the
// BB wrapping (defineRpcContract, tags) lives in src/adapters/bb/rpc-contract.ts.
import { z } from "zod";
import type { TransferState, CopyVerification } from "./transfer-ports.ts";
import type { AttachmentWeight, Diagnosis } from "./types.ts";

const bucketSchema = z.object({ count: z.number(), bytes: z.number() });

export const attachmentWeightSchema = z.object({
  totalBytes: z.number(),
  audio: bucketSchema,
  image: bucketSchema,
  other: bucketSchema,
});

export const diagnosisSchema = z.object({
  status: z.enum(["healthy", "attention", "overloaded"]),
  signs: z.array(
    z.object({
      id: z.enum(["heavy-history", "stream-drops", "context-limit", "slow-start"]),
      severity: z.enum(["ok", "warn", "critical", "unknown"]),
      value: z.number().nullable(),
      warnAt: z.number(),
      criticalAt: z.number().nullable(),
      text: z.string(),
    }),
  ),
  showBanner: z.boolean(),
});

export const transferStateSchema = z.object({
  threadId: z.string(),
  step: z.enum(["asking-old", "spawning", "waiting-copy", "archived", "moved", "failed"]),
  route: z.enum(["old-agent", "new-agent"]),
  newThreadId: z.string().nullable(),
  handoffPath: z.string().nullable(),
  digestPath: z.string().nullable(),
  blockedBy: z.array(z.string()),
  error: z.string().nullable(),
  startedAt: z.number(),
  copyDeadlineAt: z.number().nullable(),
});

export const copyVerificationSchema = z.object({
  ok: z.boolean(),
  problems: z.array(z.string()),
  skipped: z.array(z.object({ path: z.string(), bytes: z.number() })),
});

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type MustBeTrue<T extends true> = T;
// Compile-time only: a schema that drifts from its core interface fails the typecheck.
export type SchemasMatchTheCore = [
  MustBeTrue<Equal<z.infer<typeof attachmentWeightSchema>, AttachmentWeight>>,
  MustBeTrue<Equal<z.infer<typeof diagnosisSchema>, Diagnosis>>,
  MustBeTrue<Equal<z.infer<typeof transferStateSchema>, TransferState>>,
  MustBeTrue<Equal<z.infer<typeof copyVerificationSchema>, CopyVerification>>,
];

export const threadInput = z.object({ threadId: z.string().min(1).max(200) });

export const healthGetOutput = z.object({
  diagnosis: diagnosisSchema,
  attachments: attachmentWeightSchema.nullable(),
  transfer: transferStateSchema.nullable(),
  bannerHidden: z.boolean(),
  newThreadTitle: z.string().nullable(),
});

export const okOutput = z.object({ ok: z.literal(true) });

export type HealthGetOutput = z.infer<typeof healthGetOutput>;
