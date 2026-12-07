// The agent's one way to ask the owner: publish, replace and withdraw items in
// the thread's "Waiting for you" zone, and read how they stand. With `wait` a
// question blocks the agent until the owner answers (see the design, "Blocking
// questions").
import type { BbPluginApi, PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { describeIssues, viewSchema, type Item } from "./schema.js";
import { KEY, type Zone } from "./service.js";
import { openItems } from "./store.js";

/** A blocking question times out after a week, the longest BB allows. */
export const WAIT_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
export const ASK_RENDERER = "treadchat-ask";
const TITLE_MAX = 160;

export const askOwnerParameters = z.object({
  op: z.enum(["publish", "withdraw", "state"]),
  view: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("publish: the view, { title, summary?, sections: [{ title?, items: [{ id, title, question?, ... }] }] }"),
  key: z
    .string()
    .optional()
    .describe('Names the view in this thread; publishing under the same key replaces it. Default "default"'),
  wait: z
    .boolean()
    .optional()
    .describe("publish: block until the owner answers; the view must hold one question item"),
  itemId: z.string().optional().describe("withdraw: one item of the view; omitted, the whole view"),
});

type Input = z.output<typeof askOwnerParameters>;

function reply(data: unknown, isError: boolean): PluginAgentToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], isError };
}

const failure = (...issues: string[]) => reply({ ok: false, issues }, true);

export function registerAskOwner(bb: BbPluginApi, zone: Zone, description: string): void {
  bb.agents.registerTool({
    name: "ask_owner",
    description,
    parameters: askOwnerParameters,
    presentation: { label: { pending: "Asking the owner", completed: "Asked the owner" }, suppress: true },
    async execute(input, ctx) {
      switch (input.op) {
        case "publish":
          return publish(input, ctx);
        case "withdraw":
          return withdraw(input, ctx.threadId);
        case "state":
          return state(input, ctx.threadId);
      }
    },
  });

  async function publish(input: Input, ctx: PluginAgentToolContext): Promise<PluginAgentToolResult> {
    const key = input.key ?? "default";
    if (!KEY.test(key)) return failure("key: 1 to 60 letters, digits, or . _ -");
    if (input.view === undefined) return failure("view: publish needs a view");
    const parsed = viewSchema.safeParse(input.view);
    if (!parsed.success) {
      // One issue per problem, as the agent reads them to fix its call.
      return failure(...parsed.error.issues.map((issue) => describeIssues(new z.ZodError([issue]))));
    }
    const view = parsed.data;
    const items = view.sections.flatMap((section) => section.items);
    let waiting: Item | undefined;
    if (input.wait === true) {
      const problems = items
        .filter((item) => item.question === undefined)
        .map((item) => `item "${item.id}": only a question item can wait; it has no question`);
      if (items.length !== 1) problems.push(`wait: a blocking publish holds exactly one question item, this view has ${items.length}`);
      if (problems.length > 0) return failure(...problems);
      waiting = items[0];
    }
    let stored;
    try {
      stored = await zone.publish(ctx.threadId, key, view, null);
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
    if (waiting === undefined) return reply({ ok: true, viewId: stored.id, open: openItems([stored]).length }, false);
    return block(ctx, stored.id, waiting);
  }

  /** Detaches the call (the agent is told it waits) and returns what the owner answers. */
  async function block(ctx: PluginAgentToolContext, viewId: number, item: Item): Promise<PluginAgentToolResult> {
    let outcome;
    try {
      outcome = await bb.ui.requestInput(
        {
          threadId: ctx.threadId,
          rendererId: ASK_RENDERER,
          title: item.title.slice(0, TITLE_MAX),
          payload: item,
          timeoutMs: WAIT_TIMEOUT_MS,
        },
        { signal: ctx.signal },
      );
    } catch (error) {
      // The question stays in the zone as an ordinary one.
      return failure(`the question is in the zone but could not block: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (outcome.outcome === "submitted") {
      const answered = zone.store().markAnswered(ctx.threadId, viewId, item.id, zone.now());
      if (answered.stored !== null) zone.changed(answered.stored);
      return reply({ answered: true, values: outcome.value }, false);
    }
    // Only a timeout is specified to leave the item as a zone question; no other cancel touches the store.
    const reason = outcome.reason === "user" ? "dismissed" : outcome.reason;
    return reply({ answered: false, reason }, false);
  }

  function withdraw(input: Input, threadId: string): PluginAgentToolResult {
    const key = input.key ?? "default";
    const stored = zone.store().forThread(threadId).find((candidate) => candidate.key === key);
    if (stored === undefined) return failure(`key: this thread has no view with key "${key}"`);
    if (input.itemId === undefined) {
      const { removed } = zone.store().withdrawView(threadId, key);
      if (removed) zone.changed(stored);
      return reply({ ok: true, withdrawn: removed ? "view" : "nothing" }, false);
    }
    const transition = zone.store().withdrawItem(threadId, stored.id, input.itemId, zone.now());
    if (transition.stored === null) return failure(`itemId: no item "${input.itemId}" in view "${key}"`);
    if (!transition.changed) return failure(`itemId: "${input.itemId}" is ${transition.previous}; only a waiting item can be withdrawn`);
    zone.changed(transition.stored);
    return reply({ ok: true, withdrawn: "item" }, false);
  }

  function state(input: Input, threadId: string): PluginAgentToolResult {
    const views = zone.store().forThread(threadId).filter((stored) => input.key === undefined || stored.key === input.key);
    return reply(
      {
        ok: true,
        views: views.map((stored) => ({
          key: stored.key,
          viewId: stored.id,
          title: stored.view.title,
          items: stored.view.sections.flatMap((section) =>
            section.items.map((item) => {
              const record = stored.items[item.id];
              return {
                id: item.id,
                title: item.title,
                state: record?.state ?? "open",
                ...(record?.result?.threadId === undefined ? {} : { threadId: record.result.threadId }),
              };
            }),
          ),
        })),
      },
      false,
    );
  }
}
