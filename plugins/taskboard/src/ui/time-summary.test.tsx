// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { TimeReport } from "../core/index.ts";
import type { TaskboardApi } from "./api.ts";
import { hoursMinutes, periodFor } from "./time-summary.tsx";
import { TaskboardPage } from "./taskboard-page.tsx";

beforeAll(() => installTestPluginRuntime());
afterEach(cleanup);

const columns = [{ id: "c1", boardId: "b", name: "To do", order: 0 }];
const board = { id: "b", name: "Board", connectionId: null, columns };
const report: TimeReport = {
  totalSeconds: 13_200,
  byDay: [{ day: "2026-06-08", seconds: 5400 }, { day: "2026-06-10", seconds: 7800 }],
  byWeek: [{ weekStart: "2026-06-08", seconds: 13_200 }],
  byProject: [{ project: "API", seconds: 7800 }, { project: "WEB", seconds: 5400 }],
  rows: [{ day: "2026-06-08", project: "WEB", key: "WEB-12", title: "Fix login", seconds: 5400, comment: "x", remote: true }, { day: "2026-06-10", project: "API", key: "API-3", title: "Endpoint", seconds: 7800, comment: "", remote: false }],
  rowsTruncated: false,
};

function api(overrides: Partial<TaskboardApi>): TaskboardApi {
  return {
    listBoards: async () => [board], listConnections: async () => [], listTasks: async () => ({ columns, tasks: [] }),
    moveTask: async () => { throw new Error("u"); }, listTransitions: async () => [], listRuns: async () => [], listPendingTimeEntries: async () => [], listTimeEntriesByTask: async () => [], listProjects: async () => [],
    ...overrides,
  } as unknown as TaskboardApi;
}

describe("periodFor", () => {
  const wednesday = new Date(2026, 5, 10, 15, 30);
  it("gives inclusive local days, weeks starting on Monday", () => {
    expect(periodFor("this-week", wednesday)).toEqual({ from: "2026-06-08", to: "2026-06-10" });
    expect(periodFor("last-7-days", wednesday)).toEqual({ from: "2026-06-04", to: "2026-06-10" });
    expect(periodFor("this-month", wednesday)).toEqual({ from: "2026-06-01", to: "2026-06-10" });
    expect(periodFor("last-month", wednesday)).toEqual({ from: "2026-05-01", to: "2026-05-31" });
    expect(periodFor("this-week", new Date(2026, 5, 14))).toEqual({ from: "2026-06-08", to: "2026-06-14" });
    expect(periodFor("last-month", new Date(2026, 0, 15))).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });
  it("formats seconds as hours and minutes", () => {
    expect(hoursMinutes(0)).toBe("0h 00m");
    expect(hoursMinutes(5400)).toBe("1h 30m");
    expect(hoursMinutes(13_200)).toBe("3h 40m");
    expect(hoursMinutes(59)).toBe("0h 01m");
  });
});

describe("Time summary dialog", () => {
  it("asks for the chosen period with the owner's offset and shows the totals", async () => {
    const getTimeReport = vi.fn(async (_input: { from: string; to: string; utcOffsetMinutes: number }) => report);
    render(<TaskboardPage api={api({ getTimeReport })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Time" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByLabelText("Total");
    expect(within(dialog).getByLabelText("Total").textContent).toBe("Total 3h 40m");
    expect(Array.from(within(dialog).getByLabelText("By day").querySelectorAll("tr")).map((row) => row.textContent)).toEqual(["2026-06-081h 30m", "2026-06-102h 10m"]);
    expect(Array.from(within(dialog).getByLabelText("By project").querySelectorAll("tr")).map((row) => row.textContent)).toEqual(["API2h 10m", "WEB1h 30m"]);
    expect(within(dialog).queryByLabelText("By week")).toBeNull();
    const call = getTimeReport.mock.calls[0]![0];
    expect(call.utcOffsetMinutes).toBe(-new Date().getTimezoneOffset());
    expect(call.from <= call.to).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Period"), { target: { value: "last-month" } });
    await waitFor(() => expect(getTimeReport).toHaveBeenCalledTimes(2));
  });

  it("copies the report as CSV", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<TaskboardPage api={api({ getTimeReport: async () => report })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Time" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy CSV" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toBe("day,project,key,title,seconds,comment\r\n2026-06-08,WEB,WEB-12,Fix login,5400,x\r\n2026-06-10,API,API-3,Endpoint,7800,\r\n");
  });

  it("says when nothing was recorded, and the button is absent without the report API", async () => {
    render(<TaskboardPage api={api({ getTimeReport: async () => ({ totalSeconds: 0, byDay: [], byWeek: [], byProject: [], rows: [], rowsTruncated: false }) })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Time" }));
    expect(await screen.findByText("No time recorded in this period.")).toBeTruthy();
    cleanup();
    render(<TaskboardPage api={api({})} />);
    await screen.findByRole("button", { name: "Connections" });
    expect(screen.queryByRole("button", { name: "Time" })).toBeNull();
  });
});

describe("copy, errors and long reports", () => {
  it("copies a tab-separated table for a spreadsheet", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<TaskboardPage api={api({ getTimeReport: async () => report })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Time" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy for spreadsheet" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toBe("day\tproject\tkey\ttitle\tseconds\tcomment\n2026-06-08\tWEB\tWEB-12\tFix login\t5400\tx\n2026-06-10\tAPI\tAPI-3\tEndpoint\t7800\t\n");
  });

  it("shows an error with Retry instead of loading forever, and Retry loads again", async () => {
    const get = vi.fn<NonNullable<TaskboardApi["getTimeReport"]>>().mockRejectedValueOnce(new Error("host down")).mockResolvedValue(report);
    render(<TaskboardPage api={api({ getTimeReport: get })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Time" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not load the report.");
    expect(screen.queryByText("Loading…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByLabelText("Total");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("warns that only the first 5000 entries are listed when the report is truncated", async () => {
    render(<TaskboardPage api={api({ getTimeReport: async () => ({ ...report, rowsTruncated: true }) })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Time" }));
    expect((await screen.findByRole("status")).textContent).toBe("Only the first 5000 entries are listed and copied; the totals cover all of them.");
  });
});
