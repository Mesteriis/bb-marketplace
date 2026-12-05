// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HumanStep } from "../core/index.ts";
import type { TaskboardApi } from "./api.ts";
import { TaskboardPage } from "./taskboard-page.tsx";

beforeAll(() => installTestPluginRuntime());
afterEach(cleanup);

const columns = [{ id: "c1", boardId: "b", name: "To do", order: 0 }];
const board = { id: "b", name: "Board", connectionId: null, columns };
const task = { id: "t", boardId: "b", title: "Approve DNS", description: "Confirm at the registrar", status: "c1", origin: "local" as const, originKey: null, originUrl: null, labels: ["waiting for you"], createdAt: "x", updatedAt: "x", sortOrder: 0 };
const waiting: HumanStep = { taskId: "t", threadId: "th1", instruction: "Open the registrar and confirm", state: "waiting", note: null, requestedAtIso: "x", doneAtIso: null, notified: false };

function api(overrides: Partial<TaskboardApi>): TaskboardApi {
  return {
    listBoards: async () => [board], listConnections: async () => [], listTasks: async () => ({ columns, tasks: [task] }),
    moveTask: async () => task, listTransitions: async () => [], listRuns: async () => [], listPendingTimeEntries: async () => [], listTimeEntriesByTask: async () => [],
    listProjects: async () => [],
    ...overrides,
  } as TaskboardApi;
}

async function open(overrides: Partial<TaskboardApi>) {
  render(<TaskboardPage api={api(overrides)} />);
  fireEvent.click(await screen.findByText("Approve DNS", { selector: "h3,p,span,div" }).catch(() => screen.findByText("Approve DNS")));
}

describe("a step an agent asked for", () => {
  it("shows the instruction and marks it done with an optional note", async () => {
    const done = vi.fn(async () => ({ step: { ...waiting, state: "done" as const, note: "Done", doneAtIso: "y", notified: true }, notified: true }));
    await open({ getHumanStep: async () => waiting, completeHumanStep: done });
    const block = await screen.findByLabelText("Step for you");
    expect(block.textContent).toContain("An agent is waiting for you to do this");
    expect(block.textContent).toContain("Open the registrar and confirm");
    expect(done).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Note for the agent"), { target: { value: "Done" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));
    await waitFor(() => expect(done).toHaveBeenCalledWith({ taskId: "t", note: "Done" }));
    await waitFor(() => expect(screen.getByLabelText("Step for you").textContent).toContain("Done by you"));
    expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
  });

  it("sends no note key when the note is empty", async () => {
    const done = vi.fn(async () => ({ step: { ...waiting, state: "done" as const, doneAtIso: "y", notified: true }, notified: true }));
    await open({ getHumanStep: async () => waiting, completeHumanStep: done });
    fireEvent.click(await screen.findByRole("button", { name: "Mark done" }));
    await waitFor(() => expect(done).toHaveBeenCalledWith({ taskId: "t" }));
  });

  it("says when the agent's thread could not be reached", async () => {
    const done = async () => ({ step: { ...waiting, state: "done" as const, doneAtIso: "y", notified: false }, notified: false });
    await open({ getHumanStep: async () => waiting, completeHumanStep: done });
    fireEvent.click(await screen.findByRole("button", { name: "Mark done" }));
    await waitFor(() => expect(screen.getByLabelText("Step for you").textContent).toContain("The agent's thread could not be reached."));
  });

  it("offers Notify again for a done step the agent was never told about", async () => {
    const unreached: HumanStep = { ...waiting, state: "done", doneAtIso: "y", notified: false, note: "kept" };
    const again = vi.fn(async () => ({ step: { ...unreached, notified: true }, notified: true }));
    await open({ getHumanStep: async () => unreached, completeHumanStep: again });
    fireEvent.click(await screen.findByRole("button", { name: "Notify again" }));
    await waitFor(() => expect(again).toHaveBeenCalledWith({ taskId: "t" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Notify again" })).toBeNull());
  });

  it("shows hostile instruction text as text and nothing for an ordinary task", async () => {
    await open({ getHumanStep: async () => ({ ...waiting, instruction: "<img src=x onerror=alert(1)>" }), completeHumanStep: async () => { throw new Error("u"); } });
    const block = await screen.findByLabelText("Step for you");
    expect(block.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(block.querySelector("img")).toBeNull();
    cleanup();
    await open({ getHumanStep: async () => null, completeHumanStep: async () => { throw new Error("u"); } });
    await screen.findByText("Local task");
    expect(screen.queryByLabelText("Step for you")).toBeNull();
  });
});
