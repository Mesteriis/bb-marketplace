import { expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../server";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

test("записи RPC и агента доступны после повторного открытия базы", () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-test-"));
  const open = () => {
    const db = new DatabaseSync(join(dir, "notes.sqlite"));
    type Handler = (input: Record<string, unknown>) => any;
    let rpc: Record<string, Handler> = {};
    const tools: Record<string, Handler> = {};
    plugin({
      storage: { database: () => db },
      realtime: { publish() {} },
      rpc: {
        register(_: unknown, handlers: typeof rpc) {
          rpc = handlers;
        },
      },
      agents: {
        configure() {},
        registerTool(t: { name: string; execute: Handler }) {
          tools[t.name] = t.execute;
        },
      },
    } as unknown as BbPluginApi);
    return { rpc, tools, db };
  };
  let host = open();
  try {
    host.rpc.add({ text: "Баг", projectId: "alpha" });
    const personal = JSON.parse(host.tools.notes_add({ text: "Аниме" }));
    const attachment = JSON.parse(
      host.tools.notes_attach({
        id: personal.id,
        name: "trace.txt",
        mime: "text/plain",
        data: "dHJhY2U=",
      }),
    );
    host.db.close();
    host = open();
    expect(
      JSON.parse(host.tools.notes_file({ id: attachment.id })),
    ).toMatchObject({ data: "dHJhY2U=", size: 5 });
    expect(host.rpc.list({}).map((n: { text: string }) => n.text)).toEqual([
      "Аниме",
      "Баг",
    ]);
    expect(
      JSON.parse(host.tools.notes_list({ projectId: "alpha" })),
    ).toHaveLength(1);
    host.tools.notes_update({ id: personal.id, done: true });
    expect(host.rpc.list({ query: "аниме" })[0].done).toBe(true);
  } finally {
    host.db.close();
    rmSync(dir, { recursive: true });
  }
});
