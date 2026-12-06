import { expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, createTask, type CliDeps } from "../../core/index.ts";
import { createFakeClock, createFakeId, createFakeLifecycleStore, createFakeStore } from "../../core/testing/fakes.ts";
import { registerTaskboardCli } from "./cli.ts";

it("registers `bb taskboard` with only read and local-move commands, and runs them against the store", async () => {
  let registration: { name: string; commands?: Array<{ name: string }>; run: (argv: string[]) => Promise<{ exitCode: number; stdout?: string }> } | undefined;
  const bb = { cli: { register: (value: typeof registration) => { registration = value; } } } as unknown as BbPluginApi;
  const deps: CliDeps = { store: createFakeStore(), lifecycle: createFakeLifecycleStore(), idgen: createFakeId(), clock: createFakeClock() };
  registerTaskboardCli(bb, deps);
  expect(registration!.name).toBe("taskboard");
  expect(registration!.commands!.map((command) => command.name)).toEqual(["list", "show", "move", "worklogs"]);
  const board = createBoard("Home", deps);
  const task = createTask({ boardId: board.id, title: "Tidy" }, deps);
  expect(await registration!.run(["list", "Home"])).toMatchObject({ exitCode: 0, stdout: `${task.id}\tTo do\tTidy\n` });
});
