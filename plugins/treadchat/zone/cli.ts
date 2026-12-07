// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/server.ts (the CLI)
// `bb treadchat publish | state | hide | list`, for skills that build a view
// file. They run from the thread the view belongs to.
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { cliCommand, type PluginCliCommand } from "@get-bb/plugin-sdk";
import { parseView } from "./schema.js";
import { KEY, type Zone } from "./service.js";
import { describeItems } from "./store.js";

const NO_THREAD = "Run this from inside a bb thread: a view belongs to the thread that publishes it.";
const BAD_KEY = "A key is 1 to 60 letters, digits, or . _ -";

const keyOption = { type: "string", description: 'Names the view in this thread (default "default")' } as const;

export function zoneCommands(zone: Zone): Record<string, PluginCliCommand> {
  const { store } = zone;
  const failed = (stderr: string) => ({ exitCode: 1, stderr });

  /** The thread and key a command is for, or the message that says what is missing. */
  function scope(threadId: string | undefined, key: string | undefined): { threadId: string; key: string } | string {
    if (threadId === undefined) return NO_THREAD;
    const name = key ?? "default";
    return KEY.test(name) ? { threadId, key: name } : BAD_KEY;
  }

  return {
    publish: cliCommand({
      summary: "Publish or replace this thread's view in the Waiting for you zone from a JSON file",
      description:
        "Publishing again with the same key replaces the view and keeps what the owner already did to each item. The view file's shape is in the treadchat skill.",
      options: { file: { type: "string", description: "The view as JSON", required: true }, key: keyOption },
      async run(input, ctx) {
        const at = scope(ctx.threadId, input.options.key);
        if (typeof at === "string") return failed(at);
        try {
          // The server's working directory is not the caller's.
          const file = input.options.file;
          const path = ctx.cwd === undefined || isAbsolute(file) ? file : resolve(ctx.cwd, file);
          const view = parseView(await readFile(path, "utf8"));
          const stored = await zone.publish(at.threadId, at.key, view, ctx.cwd ?? null);
          const count = view.sections.reduce((sum, section) => sum + section.items.length, 0);
          return {
            exitCode: 0,
            stdout: `Published "${view.title}" (${count} items) as view ${stored.id}. It is above this thread's composer.\n`,
          };
        } catch (error) {
          // The agent reads this and fixes its file.
          return failed(error instanceof Error ? error.message : String(error));
        }
      },
    }),
    state: cliCommand({
      summary: "Print each item's state and the result of its last action",
      options: { key: keyOption },
      run(input, ctx) {
        const at = scope(ctx.threadId, input.options.key);
        if (typeof at === "string") return failed(at);
        const stored = store().forThread(at.threadId).find((candidate) => candidate.key === at.key);
        if (stored !== undefined) {
          return { exitCode: 0, stdout: `${[`${stored.view.title} (view ${stored.id})`, ...describeItems(stored)].join("\n")}\n` };
        }
        // A thread an item shows in reads back that item, from each view that has one.
        const linked = store().linkedTo(at.threadId);
        if (input.options.key === undefined && linked.length > 0) {
          const text = linked
            .map((view) => [`${view.view.title} (view ${view.id}, published by ${view.threadId})`, ...describeItems(view)].join("\n"))
            .join("\n\n");
          return { exitCode: 0, stdout: `${text}\n` };
        }
        return failed(`This thread has no view with key "${at.key}".`);
      },
    }),
    hide: cliCommand({
      summary: "Take this thread's view down from above the composer until the next publish",
      options: { key: keyOption },
      run(input, ctx) {
        const at = scope(ctx.threadId, input.options.key);
        if (typeof at === "string") return failed(at);
        const stored = store().forThread(at.threadId).find((candidate) => candidate.key === at.key);
        if (stored === undefined) return failed(`This thread has no view with key "${at.key}".`);
        store().setHidden(stored.id, true, zone.now());
        zone.changed(stored);
        return {
          exitCode: 0,
          stdout: `Hid "${stored.view.title}" (view ${stored.id}). Publishing again under key "${at.key}" shows it again.\n`,
        };
      },
    }),
    list: cliCommand({
      summary: "List this thread's views",
      run(_input, ctx) {
        if (ctx.threadId === undefined) return failed(NO_THREAD);
        const threadId = ctx.threadId;
        const views = [...store().forThread(threadId), ...store().linkedTo(threadId)];
        const lines = views.map(
          (v) =>
            `${v.id}  ${v.key}  ${v.publishedAt.slice(0, 16).replace("T", " ")}  ${v.view.title}${v.threadId === threadId ? "" : `  (from ${v.threadId})`}${v.hiddenAt === null ? "" : "  (hidden)"}`,
        );
        return { exitCode: 0, stdout: `${lines.length === 0 ? "This thread has no views." : lines.join("\n")}\n` };
      },
    }),
  };
}
