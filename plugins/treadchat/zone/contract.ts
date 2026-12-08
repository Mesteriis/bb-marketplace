// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/contract.ts
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { viewSchema } from "./schema.js";

const resultSchema = z.object({
  label: z.string(),
  at: z.string(),
  threadId: z.string().optional(),
  sentTo: z.string().optional(),
  error: z.string().optional(),
  edited: z.boolean().optional(),
  draft: z.string().optional(),
  note: z.string().optional(),
  feedback: z
    .object({ pick: z.number().int().nullable(), notes: z.array(z.string()), overall: z.string() })
    .optional(),
});

const storedViewSchema = z.object({
  id: z.number().int(),
  threadId: z.string(),
  key: z.string(),
  view: viewSchema,
  cwd: z.string().nullable(),
  publishedAt: z.string(),
  hiddenAt: z.string().nullable(),
  items: z.record(
    z.string(),
    z.object({
      state: z.enum(["open", "staged", "done", "dismissed", "withdrawn", "removed"]),
      result: resultSchema.nullable(),
      related: z.record(z.string(), resultSchema).optional(),
      waiting: z.boolean().optional(),
    }),
  ),
});

const itemRefSchema = z.object({
  viewId: z.number().int().positive(),
  itemId: z.string().min(1).max(80),
});

export const rpcContract = defineRpcContract({
  /** The views a thread has published, newest first. */
  zone_list: {
    input: z.object({ threadId: z.string().min(1) }),
    output: z.object({ views: z.array(storedViewSchema) }),
  },
  zone_get: {
    input: z.object({ viewId: z.number().int().positive() }),
    output: storedViewSchema.nullable(),
  },
  /** Runs one of an item's actions, by its index in the item's `actions`. */
  zone_action: {
    input: itemRefSchema.extend({
      index: z.number().int().min(0).max(5),
      /** The item's draft as the user left it; goes where the button's text says `{draft}`. */
      draft: z.string().trim().min(1).max(50_000).optional(),
      /** The push-back note as typed; goes where the button's text says `{note}`. */
      note: z.string().trim().max(5_000).optional(),
    }),
    output: storedViewSchema,
  },
  zone_dismiss: {
    input: itemRefSchema.extend({ dismissed: z.boolean() }),
    output: storedViewSchema,
  },
  /** Takes an item out of the zone for good; staged answer and a waiting form go with it. */
  zone_remove: {
    input: itemRefSchema,
    output: storedViewSchema,
  },
  /** Takes a removal back: the item returns as `state`. */
  zone_restore: {
    input: itemRefSchema.extend({ state: z.enum(["open", "done", "dismissed"]) }),
    output: storedViewSchema,
  },
  /** Marks a question's answer as staged in the composer draft; `draft` is the staged text. */
  zone_stage: {
    input: itemRefSchema.extend({ draft: z.string().max(50_000) }),
    output: storedViewSchema,
  },
  /** The staged answer left the draft: the item is open again. */
  zone_unstage: {
    input: itemRefSchema,
    output: storedViewSchema,
  },
  /** The owner sent a message holding these items' staged answers: they are answered. */
  zone_answered: {
    input: z.object({ items: z.array(itemRefSchema).min(1).max(100) }),
    output: z.object({ views: z.array(storedViewSchema) }),
  },
  /** A visual review's image, as a data URL; null when the variation has none. */
  zone_image: {
    input: itemRefSchema.extend({ index: z.number().int().min(0).max(5) }),
    output: z.object({ dataUrl: z.string().nullable() }),
  },
  /** Sends a visual review's pick and notes to the thread as one message. */
  zone_feedback: {
    input: itemRefSchema.extend({
      pick: z.number().int().min(0).max(5).nullable(),
      notes: z.array(z.string().max(5_000)).max(6),
      overall: z.string().max(10_000),
    }),
    output: storedViewSchema,
  },
  /** The files an agent turn changed, with previews, and the agent's question, for the Review card. */
  zone_turn_review: {
    input: z.object({ threadId: z.string().min(1), turnId: z.string().min(1).max(200) }),
    output: z.object({
      found: z.boolean(),
      ask: z.string(),
      question: z.boolean(),
      hostId: z.string().nullable(),
      files: z.array(
        z.object({
          path: z.string(),
          name: z.string(),
          openable: z.boolean(),
          preview: z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("text"), text: z.string(), truncated: z.boolean() }),
            z.object({ kind: z.literal("image"), dataUrl: z.string() }),
            z.object({ kind: z.literal("none"), note: z.string() }),
          ]),
        }),
      ),
      more: z.number().int().min(0),
    }),
  },
  /** One of the Review card's buttons: sends its message to the thread at once. */
  zone_turn_send: {
    input: z.object({ threadId: z.string().min(1), kind: z.enum(["approve", "changes", "own"]), text: z.string().max(10_000).optional() }),
    output: z.object({ text: z.string() }),
  },
});
