// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { sheetFor } from "../ui/answerSheet";
import { ZoneBanner } from "./banner";
import { ZonePanel } from "./panel";
import { fakeComposer, storedView, type FakeComposer } from "./test-support";
import type { StoredView } from "./store";

const bb = vi.hoisted(() => ({
  composers: [] as unknown[],
  call: vi.fn(),
  openTab: vi.fn(() => true),
  toThread: vi.fn(),
  // One object for good, as the real hook returns: effects depend on it.
  rpc: { call: (...args: unknown[]) => (bb.call as (...a: unknown[]) => unknown)(...args) },
  realtime: [] as Array<{ channel: string; handler: (payload: unknown) => void }>,
}));

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useComposer: () => bb.composers[0],
  useComposers: () => bb.composers,
  useRpc: () => bb.rpc,
  useRealtime: (channel: string, handler: (payload: unknown) => void) => void bb.realtime.push({ channel, handler }),
  experimental_useAppPanel: () => ({ openTab: bb.openTab }),
  useBbNavigate: () => ({ toThread: bb.toThread }),
  useSettings: () => ({ values: { animations: false }, isLoading: false }),
  Markdown: ({ content }: { content: string }) => <p>{content}</p>,
  UrlLink: ({ href, children }: { href: string; children: unknown }) => <a href={href}>{children as never}</a>,
  experimental_Icon: () => <span aria-hidden="true" />,
}));

const PUBLISH = {
  title: "Ship it",
  sections: [
    {
      items: [
        { id: "pub", title: "Publish it", question: { fields: [{ id: "steps", label: "Steps", type: "multi", options: ["Commit", "Push"] }] } },
        { id: "mode", title: "Pick a mode", question: { fields: [{ id: "mode", label: "Mode", type: "single", options: ["Fast", "Safe"] }] } },
      ],
    },
  ],
};

let thread = 0;
let threadId: string;
let composer: FakeComposer;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  threadId = `thr_zone_${++thread}`;
  composer = fakeComposer(threadId);
  bb.composers = [composer.composer];
  bb.call.mockReset();
  bb.openTab.mockClear();
  bb.realtime = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Serves `views` for zone_list; zone_stage answers with the view as it now stands. */
function serve(views: StoredView[]) {
  bb.call.mockImplementation(async (method: string, input: { viewId?: number }) => {
    if (method === "zone_list") return { views };
    if (method === "zone_get") return views.find((view) => view.id === input.viewId) ?? null;
    return views.find((view) => view.id === input.viewId) ?? null;
  });
}

async function mountBanner() {
  render(<ZoneBanner />);
  await act(async () => undefined);
}

const rowTitles = () => within(screen.getByRole("list")).getAllByRole("listitem").map((row) => row.getAttribute("data-item"));

describe("ZoneBanner", () => {
  it("is titled Waiting for you and lists open items, newest view first", async () => {
    const older = storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "Older", sections: [{ items: [{ id: "a", title: "Old question", actions: [{ type: "message", label: "Go", text: "go" }] }] }] });
    const newer = storedView(2, threadId, "2026-12-07T10:00:00Z", { title: "Newer", sections: [{ items: [{ id: "b", title: "New question", actions: [{ type: "message", label: "Go", text: "go" }] }] }] });
    serve([older, newer]);
    await mountBanner();
    expect(screen.getByText("Waiting for you")).toBeTruthy();
    expect(rowTitles()).toEqual(["2:b", "1:a"]);
  });

  it("done items sink below the open ones", async () => {
    const newer = storedView(2, threadId, "2026-12-07T10:00:00Z", { title: "Newer", sections: [{ items: [{ id: "b", title: "Finished one", actions: [{ type: "message", label: "Go", text: "go" }] }] }] }, { b: "done" });
    const older = storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "Older", sections: [{ items: [{ id: "a", title: "Open one", actions: [{ type: "message", label: "Go", text: "go" }] }] }] });
    serve([newer, older]);
    await mountBanner();
    expect(rowTitles()).toEqual(["1:a", "2:b"]);
  });

  it("renders nothing when nothing waits", async () => {
    serve([]);
    const { container } = render(<ZoneBanner />);
    await act(async () => undefined);
    expect(container.textContent).toBe("");
  });

  it("a short question answers in place: ticking stages the answer into the draft and calls zone_stage", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    fireEvent.click(screen.getByRole("checkbox", { name: "Commit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Push" }));
    expect(composer.text()).toBe("Publish it\n- Steps: Commit, Push");
    expect(bb.call).toHaveBeenLastCalledWith("zone_stage", { viewId: 1, itemId: "pub", draft: "Publish it\n- Steps: Commit, Push" });
    expect(sheetFor(threadId).snapshot("zone:1:pub").staged.get("pub")?.text).toBe("Publish it\n- Steps: Commit, Push");
  });

  it("a single-choice question answers in place with a radio", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    fireEvent.click(screen.getByRole("radio", { name: "Safe" }));
    expect(composer.text()).toBe("Pick a mode\n- Mode: Safe");
  });

  it("clearing the last tick takes the answer out of the draft and calls zone_unstage", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    fireEvent.click(screen.getByRole("checkbox", { name: "Commit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Commit" }));
    expect(composer.text()).toBe("");
    expect(bb.call).toHaveBeenLastCalledWith("zone_unstage", { viewId: 1, itemId: "pub" });
  });

  it("a long question (3 fields) is a row that opens the panel", async () => {
    const long = storedView(7, threadId, "2026-12-07T09:00:00Z", {
      title: "Plan setup",
      sections: [{ items: [{ id: "setup", title: "Set it up", question: { fields: [
        { id: "a", label: "A", type: "single", options: ["x", "y"] },
        { id: "b", label: "B", type: "single", options: ["x", "y"] },
        { id: "c", label: "C", type: "single", options: ["x", "y"] },
      ] } }] }],
    });
    serve([long]);
    await mountBanner();
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review Set it up" }));
    expect(bb.openTab).toHaveBeenCalledWith({
      tab: { id: "zone", context: { kind: "thread" }, availability: "action" },
      params: { viewId: 7 },
      title: "Waiting for you",
    });
  });

  it("a question with a text field also opens the panel", async () => {
    const mixed = storedView(8, threadId, "2026-12-07T09:00:00Z", {
      title: "Mixed",
      sections: [{ items: [{ id: "m", title: "Mixed question", question: { fields: [{ id: "t", label: "Why", type: "text" }] } }] }],
    });
    serve([mixed]);
    await mountBanner();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Review Mixed question" })).toBeTruthy();
  });

  it("a required field is respected: nothing is staged until it is answered", async () => {
    const required = storedView(9, threadId, "2026-12-07T09:00:00Z", {
      title: "Req",
      sections: [{ items: [{ id: "r", title: "Required one", question: { fields: [
        { id: "mode", label: "Mode", type: "single", options: ["Fast", "Safe"], required: true },
        { id: "steps", label: "Steps", type: "multi", options: ["Tests"] },
      ] } }] }],
    });
    serve([required]);
    await mountBanner();
    fireEvent.click(screen.getByRole("checkbox", { name: "Tests" }));
    expect(composer.text()).toBe("");
    expect(bb.call).not.toHaveBeenCalledWith("zone_stage", expect.anything());
    fireEvent.click(screen.getByRole("radio", { name: "Fast" }));
    expect(composer.text()).toBe("Required one\n- Mode: Fast\n- Steps: Tests");
  });
});

describe("ZonePanel without a composer", () => {
  it("no composer, no staging: ticking says to open the thread and calls nothing", async () => {
    bb.composers = [];
    const stored = storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH);
    serve([stored]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    bb.call.mockClear();
    fireEvent.click(screen.getByRole("checkbox", { name: "Commit" }));
    expect(screen.getByText("Open the thread to answer")).toBeTruthy();
    expect(bb.call).not.toHaveBeenCalled();
    expect(sheetFor(threadId).snapshot("zone:1:pub").staged.size).toBe(0);
  });

  it("with a composer the panel stages the same way as the banner", async () => {
    const stored = storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH);
    serve([stored]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("checkbox", { name: "Push" }));
    expect(composer.text()).toBe("Publish it\n- Steps: Push");
    expect(screen.queryByText("Open the thread to answer")).toBeNull();
  });
});

const items = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, title: `${prefix} item ${i}`, actions: [{ type: "message", label: "Go", text: "go" }] }));

describe("many open items (review focus 1)", () => {
  it("20 open items across 3 views are all rendered, newest view first, with a cue that more are below", async () => {
    const a = storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "A", sections: [{ items: items("a", 8) }] });
    const b = storedView(2, threadId, "2026-12-07T10:00:00Z", { title: "B", sections: [{ items: items("b", 7) }] });
    const c = storedView(3, threadId, "2026-12-07T11:00:00Z", { title: "C", sections: [{ items: items("c", 5) }] });
    serve([a, b, c]);
    await mountBanner();
    const titles = rowTitles();
    expect(titles).toHaveLength(20);
    expect(titles.slice(0, 5)).toEqual(["3:c0", "3:c1", "3:c2", "3:c3", "3:c4"]);
    expect(titles.slice(5, 7)).toEqual(["2:b0", "2:b1"]);
    expect(titles.at(-1)).toBe("1:a7");
    expect(screen.getByText("· 20 open")).toBeTruthy();
    expect(screen.getByText("15 more below")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Waiting for you items" }).getAttribute("tabindex")).toBe("0");
  });

  it("a short list has no cue", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "A", sections: [{ items: items("a", 3) }] })]);
    await mountBanner();
    expect(screen.queryByText(/more below/)).toBeNull();
  });

  it("the header counts open and done rows alike", async () => {
    const v = storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "A", sections: [{ items: items("a", 3) }] }, { a2: "done" });
    serve([v]);
    await mountBanner();
    expect(screen.getByText("· 2 open · 1 done")).toBeTruthy();
  });

  it("the collapse button controls the list", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "A", sections: [{ items: items("a", 2) }] })]);
    await mountBanner();
    const toggle = screen.getByRole("button", { name: /Waiting for you/ });
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBe(screen.getByRole("region", { name: "Waiting for you items" }));
  });

  it("a zone_list response that may predate a change is read again before it is shown", async () => {
    const old = storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "Old", sections: [{ items: items("old", 1) }] });
    const fresh = storedView(2, threadId, "2026-12-07T10:00:00Z", { title: "Fresh", sections: [{ items: items("new", 1) }] });
    const resolvers: Array<(value: unknown) => void> = [];
    bb.call.mockImplementation((method: string) => (method === "zone_list" ? new Promise((resolve) => resolvers.push(resolve)) : Promise.resolve(null)));
    render(<ZoneBanner />);
    await act(async () => undefined);
    // A change event lands while the first read is still out: that list may predate it, so it is read again.
    act(() => bb.realtime.filter((entry) => entry.channel === "treadchat-zone-changed").forEach((entry) => entry.handler({ threadId })));
    expect(resolvers).toHaveLength(1);
    await act(async () => resolvers[0]!({ views: [old] }));
    expect(resolvers).toHaveLength(2);
    expect(screen.queryByRole("list")).toBeNull();
    await act(async () => resolvers[1]!({ views: [fresh] }));
    expect(rowTitles()).toEqual(["2:new0"]);
  });
});

const TEXT_QUESTION = {
  title: "Describe",
  sections: [{ items: [{ id: "why", title: "Why this change", question: { fields: [{ id: "why", label: "Reason", type: "text" }] } }] }],
};

describe("staging settles", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function mountPanel(stored: StoredView) {
    serve([stored]);
    render(<ZonePanel threadId={threadId} params={{ viewId: stored.id }} />);
    await act(async () => undefined);
    bb.call.mockClear();
  }

  it("typing stages once, 400 ms after the last keystroke", async () => {
    await mountPanel(storedView(1, threadId, "2026-12-07T09:00:00Z", TEXT_QUESTION));
    const box = screen.getByRole("textbox", { name: "Reason" });
    fireEvent.change(box, { target: { value: "a" } });
    await act(async () => vi.advanceTimersByTime(300));
    fireEvent.change(box, { target: { value: "ab" } });
    await act(async () => vi.advanceTimersByTime(399));
    expect(bb.call).not.toHaveBeenCalled();
    expect(composer.text()).toBe("");
    await act(async () => vi.advanceTimersByTime(1));
    expect(bb.call).toHaveBeenCalledTimes(1);
    expect(bb.call).toHaveBeenCalledWith("zone_stage", { viewId: 1, itemId: "why", draft: "Why this change\n- Reason: ab" });
    expect(composer.text()).toBe("Why this change\n- Reason: ab");
    expect((box as HTMLInputElement).value).toBe("ab");
  });

  it("leaving the field stages at once", async () => {
    await mountPanel(storedView(1, threadId, "2026-12-07T09:00:00Z", TEXT_QUESTION));
    const box = screen.getByRole("textbox", { name: "Reason" });
    fireEvent.change(box, { target: { value: "done" } });
    expect(bb.call).not.toHaveBeenCalled();
    fireEvent.blur(box);
    expect(bb.call).toHaveBeenCalledWith("zone_stage", { viewId: 1, itemId: "why", draft: "Why this change\n- Reason: done" });
  });

  it("a choice stages at once, with no wait", async () => {
    await mountPanel(storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH));
    fireEvent.click(screen.getByRole("checkbox", { name: "Push" }));
    expect(bb.call).toHaveBeenCalledWith("zone_stage", { viewId: 1, itemId: "pub", draft: "Publish it\n- Steps: Push" });
  });
});

describe("server state after a reload", () => {
  it("the item is staged on the server but the sheet is empty: an answer that stops being valid is unstaged", async () => {
    const required = {
      title: "Req",
      sections: [{ items: [{ id: "r", title: "Required one", question: { fields: [
        { id: "mode", label: "Mode", type: "single", options: ["Fast", "Safe"], required: true },
        { id: "steps", label: "Steps", type: "multi", options: ["Tests"] },
      ] } }] }],
    };
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", required, { r: "staged" })]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    bb.call.mockClear();
    fireEvent.click(screen.getByRole("checkbox", { name: "Tests" }));
    expect(bb.call).toHaveBeenCalledWith("zone_unstage", { viewId: 1, itemId: "r" });
    expect(bb.call).not.toHaveBeenCalledWith("zone_stage", expect.anything());
  });
});

describe("start a thread from a row", () => {
  it("the thread button calls zone_action with the item and the action index, with no composer", async () => {
    bb.composers = [];
    const start = storedView(1, threadId, "2026-12-07T09:00:00Z", {
      title: "Work",
      sections: [{ items: [{ id: "t", title: "Fix the flaky test", actions: [{ type: "thread", label: "Start thread", project: "personal", title: "Fix it", prompt: "Fix the flaky test." }] }] }],
    });
    serve([start]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    bb.call.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Start thread" }));
    expect(bb.call).toHaveBeenCalledWith("zone_action", { viewId: 1, itemId: "t", index: 0 });
  });
});
