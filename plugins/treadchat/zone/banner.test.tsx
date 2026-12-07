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
}));

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useComposer: () => bb.composers[0],
  useComposers: () => bb.composers,
  useRpc: () => ({ call: bb.call }),
  useRealtime: () => undefined,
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
