// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/schema.ts
/**
 * The view file a skill publishes as a zone view.
 *
 * A view is a title, an optional summary, and items grouped into sections.
 * Each item is a card: a title, badges, a markdown summary, markdown details,
 * and buttons. Parsed at the boundary, so the store and the
 * panel only see values that passed; the agent reads a failed parse and fixes
 * its file, so the messages from `describeIssues` stand on their own.
 */
import { z } from "zod";

const label = z.string().trim().min(1).max(60);
const markdown = z.string().max(20_000);

export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;

export const badgeSchema = z.object({
  label: z.string().trim().min(1).max(80),
  tone: z.enum(TONES).default("neutral"),
});

const actionBase = {
  label,
  primary: z.boolean().default(false),
  /** True leaves the item open after this button goes through, so it can be pressed again, as for another round. */
  repeat: z.boolean().optional(),
  /** What a list view's row says once this button went through, such as "Added". */
  doneLabel: label.optional(),
};

/** A link the owner can open: http or https only, never `javascript:` or `data:`. */
const webUrl = z
  .string()
  .trim()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), "must be an http or https URL");

/**
 * What a button does. `message` hands the decision back to the publishing
 * thread, which does the work with its own permissions; a link opens a page.
 */
export const actionSchema = z.discriminatedUnion("type", [
  z.object({
    ...actionBase,
    type: z.literal("message"),
    /** Sent to the thread that published the view, or to `threadId`, as if the user typed it. */
    text: z.string().trim().min(1).max(20_000),
    /** Another bb thread to send to instead, such as the thread drafting this item with the user. */
    threadId: z.string().trim().min(1).max(100).optional(),
  }),
  z.object({
    ...actionBase,
    type: z.literal("thread"),
    /** A bb project name as `bb project list` prints it, a project id, or `personal`. */
    project: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(200),
    prompt: z.string().trim().min(1).max(50_000),
    /**
     * A ref such as `origin/feature` to start the thread in a new worktree
     * from, and to diff it against. Without it, the project's default.
     */
    baseBranch: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^(?!-)[A-Za-z0-9._/-]+$/, "a branch or ref name, such as origin/feature")
      .optional(),
  }),
  z.object({
    ...actionBase,
    type: z.literal("link"),
    url: webUrl,
  }),
]);
export type Action = z.infer<typeof actionSchema>;

/** Every other thread a view names, for an item to show in or a button to send to, with where, so `publish` can check they exist. */
export function messageTargets(view: View): Array<{ threadId: string; where: string }> {
  const targets: Array<{ threadId: string; where: string }> = [];
  for (const item of view.sections.flatMap((section) => section.items)) {
    if (item.thread !== undefined) targets.push({ threadId: item.thread, where: `${item.id}, thread` });
    for (const action of item.actions) {
      if (action.type === "message" && action.threadId !== undefined) targets.push({ threadId: action.threadId, where: `${item.id}, "${action.label}"` });
    }
  }
  return targets;
}

/**
 * The thread an item is worked in, when that is not the thread looking at it.
 * Opening such an item goes to its thread rather than the side panel.
 */
export function threadElsewhere(item: Item, threadId: string | undefined): string | null {
  return item.thread !== undefined && item.thread !== threadId ? item.thread : null;
}

/** The other threads a view's items show in. */
export function itemThreads(view: View): string[] {
  return [...new Set(view.sections.flatMap((section) => section.items.flatMap((item) => (item.thread === undefined ? [] : [item.thread]))))];
}

/** Where a button's text takes the item's draft, as the user left it. */
export const DRAFT = "{draft}";

/** Whether a button sends the item's draft, so the user should see it first. */
export function usesDraft(action: Action): boolean {
  if (action.type === "message") return action.text.includes(DRAFT);
  if (action.type === "thread") return action.prompt.includes(DRAFT);
  return false;
}

/** Where a button's text takes the item's note, the user's push-back as typed. */
export const NOTE = "{note}";

/** Whether a button sends the item's note. Only a message or a new thread's prompt can. */
export function usesNote(action: Action): boolean {
  if (action.type === "message") return action.text.includes(NOTE);
  if (action.type === "thread") return action.prompt.includes(NOTE);
  return false;
}

/** The action with `{note}` replaced by what the user typed, or nothing when they typed nothing. */
export function fillNote(action: Action, note: string): Action {
  const fill = (template: string) => template.split(NOTE).join(note);
  if (action.type === "message") return { ...action, text: fill(action.text) };
  if (action.type === "thread") return { ...action, prompt: fill(action.prompt) };
  return action;
}

/**
 * The action to run, with `{draft}` replaced by the draft as the user left it.
 * `edited` says whether they changed it from what the skill wrote.
 */
export function fillDraft(action: Action, original: string, draft: string | undefined): { action: Action; edited: boolean } {
  const text = draft ?? original;
  // A text field that started empty was filled in, not edited.
  const edited = draft !== undefined && original !== "" && draft !== original;
  // Split and join, so a "$" in the user's text is not read as a replace pattern.
  const fill = (template: string) => template.split(DRAFT).join(text);
  if (action.type === "message") return { action: { ...action, text: fill(action.text) }, edited };
  if (action.type === "thread") return { action: { ...action, prompt: fill(action.prompt) }, edited };
  return { action, edited: false };
}

/**
 * One way a piece of UI could look, as an image: the first in a list is the
 * original, the rest the alternatives. `publish` reads the file and keeps a
 * copy, so the review shows what was proposed even after the code moves on.
 */
export const variationSchema = z.object({
  label: z.string().trim().min(1).max(80),
  description: markdown.default(""),
  /** A PNG, JPEG, WebP, or GIF, absolute or relative to where `publish` runs. */
  image: z.string().trim().min(1).max(1_000),
});
export type Variation = z.infer<typeof variationSchema>;

/** Renames Dismiss, such as to "Skip". Set on the view, a section, or an item; the nearest one wins. */
const dismissLabel = { dismissLabel: label.optional() };

/**
 * How the side panel shows a view. `cards` shows one item at a time, opened
 * from the list above the composer. `list` shows the whole view as one list:
 * the items to decide at the top with their buttons on each row, and the items
 * with no buttons below as a plain list.
 */
export const LAYOUTS = ["cards", "list"] as const;

/** At most this many buttons on a list row, besides Dismiss, so it stays one line. */
export const LIST_ACTIONS = 3;

/**
 * How the opened item shows its draft. `markdown` is an editor with a
 * rendered preview, for a comment or a task. `text` is a one-line field beside
 * the buttons that send it, for a short answer or a value of the user's own.
 */
export const DRAFT_FORMATS = ["markdown", "text"] as const;

/**
 * Where an item stands, as the agent sees it: "In progress", "5 words over".
 * An item with a status is finished only when the agent says so, by
 * publishing it with `complete: true`; its buttons do not finish it.
 */
export const statusSchema = z.object({
  label: z.string().trim().min(1).max(80),
  tone: z.enum(TONES).default("neutral"),
  complete: z.boolean().default(false),
});
export type Status = z.infer<typeof statusSchema>;

/** One step in an item's back and forth, such as a round proposed or the user's push-back. */
export const historyEntrySchema = z.object({
  who: z.enum(["agent", "user"]).default("agent"),
  text: z.string().trim().min(1).max(2_000),
  /** When it happened: an ISO time, shown as a time of day, or a short label shown as written. */
  at: z.string().trim().max(40).optional(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/** How much of a budget an item uses: lines of a page, words of a limit. Red once over. */
export const meterSchema = z.object({
  value: z.number().min(0),
  max: z.number().positive(),
  /** "lines", "words"; shown after the numbers. */
  unit: z.string().trim().max(20).default(""),
});
export type Meter = z.infer<typeof meterSchema>;

const itemId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._:-]{1,80}$/, "must be 1 to 80 letters, digits, or . _ : -");

/**
 * Material that supports an item, which the user can act on one entry at a
 * time: notes to draw from, ranked by how well they fit, each with a badge
 * (such as "Used") and at most one button (such as "Add").
 */
export const relatedSchema = z.object({
  title: z.string().trim().min(1).max(80).default("Related"),
  /** One line beside the title: how the entries are ranked, where they came from. */
  detail: z.string().trim().max(120).optional(),
  entries: z
    .array(
      z.object({
        id: itemId,
        text: z.string().trim().min(1).max(1_000),
        /** A second, muted line: what the entry matches, where it is from. */
        detail: z.string().trim().max(300).optional(),
        badge: badgeSchema.optional(),
        action: actionSchema.optional(),
      }),
    )
    .max(30),
});
export type Related = z.infer<typeof relatedSchema>;

/** How well a claim's sources back it. */
export const SUPPORT_LEVELS = ["full", "partial", "none"] as const;

/**
 * What backs one claim in an item's proposed text: the claim as it appears in
 * the text, how well it is supported, the verbatim quotes that support it and
 * where each is from, and a doubt about it, if any.
 */
export const evidenceSchema = z.object({
  id: itemId,
  /** Text quoted from the proposed text, which the claim's marks attach to. */
  claim: z.string().trim().min(1).max(1_000),
  support: z.enum(SUPPORT_LEVELS),
  sources: z
    .array(
      z.object({
        quote: z.string().trim().min(1).max(2_000),
        /** Where the quote is from: a file and its heading, a page. */
        source: z.string().trim().min(1).max(200),
        url: webUrl.optional(),
      }),
    )
    .max(10)
    .default([]),
  /** A doubt about the claim, shown beside it. */
  note: z.string().trim().max(500).optional(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

const FIELD_TYPES = ["single", "multi", "text", "number", "date", "list"] as const;

const fieldBase = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/, "must be 1 to 40 characters of a-z, 0-9, _ or -"),
    label: z.string().min(1).max(120),
    type: z.enum(FIELD_TYPES),
    /** The choices of a `single` or `multi` field. */
    options: z.array(z.string().min(1).max(80)).min(1).max(12).optional(),
    required: z.boolean().optional(),
  })
  .superRefine((field, ctx) => {
    if ((field.type === "single" || field.type === "multi") && field.options === undefined) {
      ctx.addIssue({ code: "custom", path: ["options"], message: `a "${field.type}" field needs options` });
    }
  });

/** One thing a question asks the user for. */
export type Field = z.infer<typeof fieldBase>;
export const MAX_FIELDS = 20;

/**
 * Checks each field on its own so that every issue names the field's id, which
 * the agent reads back to fix its file; a field that fails is reported once.
 */
export const fieldSchema = z.unknown().transform((raw, ctx): Field => {
  const parsed = fieldBase.safeParse(raw);
  if (parsed.success) return parsed.data;
  const id = typeof (raw as { id?: unknown } | null)?.id === "string" ? (raw as { id: string }).id : "?";
  for (const issue of parsed.error.issues.slice(0, 1)) {
    ctx.addIssue({ code: "custom", path: issue.path, message: `field "${id}": ${issue.message}` });
  }
  return z.NEVER;
});

/** A form the user fills in for an item, answered in place of buttons. */
export const questionSchema = z.object({
  fields: z
    .array(fieldSchema)
    .min(1)
    .max(MAX_FIELDS)
    .superRefine((fields, ctx) => {
      const seen = new Set<string>();
      fields.forEach((field, i) => {
        if (seen.has(field.id)) ctx.addIssue({ code: "custom", path: [i, "id"], message: `duplicate field id "${field.id}"` });
        seen.add(field.id);
      });
    }),
});
export type Question = z.infer<typeof questionSchema>;

export const itemSchema = z.object({
  /** Stable across republishing, so a decision on the item survives it. */
  id: itemId,
  title: z.string().trim().min(1).max(300),
  /** What the item is about on the web (an issue, a PR, a review comment); the opened item's title links to it. */
  url: webUrl.optional(),
  badges: z.array(badgeSchema).max(8).default([]),
  status: statusSchema.optional(),
  meter: meterSchema.optional(),
  /** Fields the user fills in to answer the item. */
  question: questionSchema.optional(),
  /** Shown in its own card under the item. */
  related: relatedSchema.optional(),
  /**
   * Another bb thread that shows this item too, above its composer, such as
   * the thread drafting it with the user. It is the same item, so what is
   * done in either thread shows in both.
   */
  thread: z.string().trim().min(1).max(100).optional(),
  /** What backs each claim in the proposed text, marked where the claim appears. */
  evidence: z.array(evidenceSchema).max(50).default([]),
  /** Oldest first. Shown under the summary. */
  history: z.array(historyEntrySchema).max(50).default([]),
  /** Always shown. */
  summary: markdown.default(""),
  /** Shown after the summary and evidence. */
  details: markdown.default(""),
  /**
   * Text the user can edit before a button sends it: a comment to post, the
   * task for a new thread. A `message` or `thread` button puts `{draft}` in
   * its text where the draft goes, so several buttons share one draft.
   * Markdown unless `draftFormat` is `text`.
   */
  draft: z.string().max(50_000).default(""),
  /** The label over the draft's box: "Comment to post", "Task for the new thread". */
  draftLabel: z.string().trim().max(80).default("Draft"),
  draftFormat: z.enum(DRAFT_FORMATS).default("markdown"),
  /** Shown in an empty `text` field: "Fuji ×12, or another product". */
  draftPlaceholder: z.string().trim().max(120).optional(),
  actions: z.array(actionSchema).max(6).default([]),
  /**
   * A one-line field beside the buttons for the user's push-back, such as
   * what to change in the next round. A button puts `{note}` in its text
   * where the note goes; an empty note sends nothing there.
   */
  note: z
    .object({
      label: z.string().trim().min(1).max(80).default("Note"),
      placeholder: z.string().trim().max(120).optional(),
    })
    .optional(),
  /**
   * Makes the item a visual review: the original first, then the
   * alternatives. The user picks one, notes on any, and sends it all back to
   * the thread as one message.
   */
  variations: z.array(variationSchema).max(6).default([]),
  /**
   * The step that comes after every other item, such as a review's verdict:
   * shown under the list rather than as a row, left out of the count, and
   * opened only once the others are handled. `{tally}` in its summary or a
   * button's text becomes what was done with them.
   */
  closing: z.boolean().default(false),
  ...dismissLabel,
});
export type Item = z.infer<typeof itemSchema>;

export const sectionSchema = z.object({
  title: z.string().trim().max(200).default(""),
  items: z.array(itemSchema).max(200),
  ...dismissLabel,
});
export type Section = z.infer<typeof sectionSchema>;

export const viewSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    summary: markdown.default(""),
    sections: z.array(sectionSchema).min(1).max(20),
    layout: z.enum(LAYOUTS).default("cards"),
    /**
     * Numbers the rows above the composer in the order published, so the
     * user can say "the third one". Off for a list whose order means nothing.
     */
    numbered: z.boolean().default(true),
    /**
     * The items laid out as the pages they fill, at the top of the side
     * panel: each block sized by its item's meter max and filled by its value.
     * Clicking a block opens its item.
     */
    map: z
      .object({
        pages: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(40),
              /** Item ids, top to bottom, in one to three columns side by side. */
              columns: z.array(z.array(itemId).min(1).max(30)).min(1).max(3),
            }),
          )
          .min(1)
          .max(6),
      })
      .optional(),
    ...dismissLabel,
  })
  .superRefine((view, ctx) => {
    const seen = new Set<string>();
    view.sections.forEach((section, s) =>
      section.items.forEach((item, i) => {
        if (view.layout === "list") {
          if (item.variations.length > 0) {
            ctx.addIssue({ code: "custom", path: ["sections", s, "items", i, "variations"], message: 'a visual review needs the "cards" layout' });
          }
          if (item.question !== undefined) {
            ctx.addIssue({
              code: "custom",
              path: ["sections", s, "items", i, "question"],
              message: `item "${item.id}" asks a question, and a "list" layout cannot draw one; use the "cards" layout`,
            });
          }
          if (item.actions.length > LIST_ACTIONS) {
            ctx.addIssue({
              code: "custom",
              path: ["sections", s, "items", i, "actions"],
              message: `an item in a "list" layout has at most ${LIST_ACTIONS} buttons, so its row stays one line`,
            });
          }
        }
        // The zone has no handler for a related entry's button: only a link, which opens a page, can be drawn.
        item.related?.entries.forEach((entry, e) => {
          if (entry.action !== undefined && entry.action.type !== "link") {
            ctx.addIssue({
              code: "custom",
              path: ["sections", s, "items", i, "related", "entries", e, "action"],
              message: `related entry "${entry.id}" has a "${entry.action.type}" button; only a link can be drawn there`,
            });
          }
        });
        item.actions.forEach((action, a) => {
          const path = ["sections", s, "items", i, "actions", a];
          // A card's text field can start empty: the user types the whole answer.
          if (usesDraft(action) && item.draft.trim() === "" && (item.draftFormat !== "text" || view.layout === "list")) {
            ctx.addIssue({ code: "custom", path: [...path, "type"], message: "uses {draft} but the item has no draft" });
          }
        });
        const itemPath = ["sections", s, "items", i];
        if (item.draftFormat === "text") {
          if (item.draft.includes("\n")) {
            ctx.addIssue({ code: "custom", path: [...itemPath, "draft"], message: 'a "text" draft is one line; use "markdown" for more' });
          }
          if (!item.actions.some(usesDraft)) {
            ctx.addIssue({ code: "custom", path: [...itemPath, "draftFormat"], message: 'a "text" draft needs a message or thread button that uses {draft}' });
          }
        } else if (item.draftPlaceholder !== undefined) {
          ctx.addIssue({ code: "custom", path: [...itemPath, "draftPlaceholder"], message: 'a placeholder needs "draftFormat": "text"' });
        }
        item.actions.forEach((action, a) => {
          if (usesNote(action) && item.note === undefined) {
            ctx.addIssue({ code: "custom", path: [...itemPath, "actions", a], message: "uses {note} but the item has no note field; add note" });
          }
        });
        if (item.note !== undefined) {
          if (!item.actions.some(usesNote)) {
            ctx.addIssue({ code: "custom", path: [...itemPath, "note"], message: "a note field needs a message or thread button that uses {note}" });
          }
          if (item.draftFormat === "text" || view.layout === "list") {
            ctx.addIssue({ code: "custom", path: [...itemPath, "note"], message: 'a note field needs a card with a markdown draft or none, not a "text" draft or a "list" row' });
          }
        }
        const seenEvidence = new Set<string>();
        item.evidence.forEach((entry, e) => {
          const path = [...itemPath, "evidence", e];
          if (seenEvidence.has(entry.id)) {
            ctx.addIssue({ code: "custom", path: [...path, "id"], message: `duplicate evidence id "${entry.id}"` });
          }
          seenEvidence.add(entry.id);
          if (!item.draft.includes(entry.claim)) {
            ctx.addIssue({
              code: "custom",
              path: [...path, "claim"],
              message: "a claim must be quoted exactly from the item's proposed text: its draft",
            });
          }
        });
        if (item.evidence.length > 0 && view.layout === "list") {
          ctx.addIssue({ code: "custom", path: [...itemPath, "evidence"], message: 'evidence needs the "cards" layout' });
        }
        if (item.thread !== undefined && view.layout === "list") {
          ctx.addIssue({ code: "custom", path: [...itemPath, "thread"], message: 'showing an item in another thread needs the "cards" layout' });
        }
        const seenEntries = new Set<string>();
        item.related?.entries.forEach((entry, e) => {
          const path = [...itemPath, "related", "entries", e];
          if (entry.action !== undefined && (usesDraft(entry.action) || usesNote(entry.action))) {
            ctx.addIssue({
              code: "custom",
              path: [...path, "action"],
              message: "a related entry's button is a message, a thread, or a link, and cannot use {draft} or {note}",
            });
          }
          if (seenEntries.has(entry.id)) {
            ctx.addIssue({ code: "custom", path: [...path, "id"], message: `duplicate related entry id "${entry.id}"` });
          }
          seenEntries.add(entry.id);
        });
        if (item.closing && view.layout === "list") {
          ctx.addIssue({ code: "custom", path: [...itemPath, "closing"], message: 'a closing step needs the "cards" layout' });
        }
        if (item.closing && view.sections.flatMap((other) => other.items).filter((other) => other.closing)[0] !== item) {
          ctx.addIssue({ code: "custom", path: [...itemPath, "closing"], message: "a view has at most one closing step" });
        }
        if (item.variations.length === 1) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", s, "items", i, "variations"],
            message: "a visual review needs at least two variations: the original and an alternative",
          });
        }
        if (seen.has(item.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", s, "items", i, "id"],
            message: `duplicate item id "${item.id}"`,
          });
        }
        seen.add(item.id);
      }),
    );
    if (view.map !== undefined) {
      if (view.layout !== "cards") ctx.addIssue({ code: "custom", path: ["map"], message: 'a map needs the "cards" layout' });
      const placed = new Set<string>();
      view.map.pages.forEach((page, p) =>
        page.columns.forEach((column, c) =>
          column.forEach((id, i) => {
            const path = ["map", "pages", p, "columns", c, i];
            if (!seen.has(id)) ctx.addIssue({ code: "custom", path, message: `no item "${id}"` });
            else if (placed.has(id)) ctx.addIssue({ code: "custom", path, message: `"${id}" is on the map twice` });
            placed.add(id);
          }),
        ),
      );
    }
  });
export type View = z.infer<typeof viewSchema>;

function sectionOf(view: View, item: Item): Section | undefined {
  return view.sections.find((section) => section.items.some((candidate) => candidate.id === item.id));
}

/** An item in a list view with nothing to decide: a plain row, never counted as open. */
export function isQuiet(view: View, item: Item): boolean {
  return view.layout === "list" && item.actions.length === 0 && item.question === undefined;
}

/** What Dismiss is called on this item. */
export function dismissLabelOf(view: View, item: Item): string {
  return item.dismissLabel ?? sectionOf(view, item)?.dismissLabel ?? view.dismissLabel ?? "Dismiss";
}

export function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

/** Parses a view given as JSON text or as an already decoded value. */
export function parseView(input: unknown): View {
  let json = input;
  if (typeof input === "string") {
    try {
      json = JSON.parse(input);
    } catch (error) {
      throw new Error(`That file is not JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const parsed = viewSchema.safeParse(json);
  if (!parsed.success) throw new Error(`That is not a valid view. ${describeIssues(parsed.error)}`);
  return parsed.data;
}
