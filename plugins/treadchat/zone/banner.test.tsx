// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { sheetFor } from "../ui/answerSheet";
import { ZoneActionButton } from "./action-button";
import { ZoneBanner } from "./banner";
import { resetTabState, tabStateOf } from "./tab-state";
import { ZonePanel } from "./panel";
import { setFocus } from "./focus";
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
  toast: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: Object.assign((...args: unknown[]) => (bb.toast as (...a: unknown[]) => unknown)(...args), { error: vi.fn() }) }));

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
  bb.toast.mockClear();
  resetTabState();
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

const items = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, title: `${prefix} item ${i}`, actions: [{ type: "message", label: "Go", text: "go" }] }));
const rowKeys = () => screen.queryAllByRole("listitem").map((row) => row.getAttribute("data-item"));
const tab = (name: RegExp | string) => screen.getByRole("button", { name });

describe("ZoneBanner", () => {
  it("has the tabs Сообщение and Ждут ответа with the count of what waits, and the open one selected", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    expect(tab("Сообщение").getAttribute("aria-pressed")).toBe("false");
    const waiting = tab(/Ждут ответа/);
    expect(waiting.getAttribute("aria-pressed")).toBe("true");
    expect(within(waiting).getByText("2")).toBeTruthy();
  });

  it("groups the rows: questions, tasks, design, then the answered ones, each under its label", async () => {
    const v = storedView(
      1,
      threadId,
      "2026-12-07T09:00:00Z",
      {
        title: "Mixed",
        sections: [
          {
            items: [
              { id: "t", title: "A task", actions: [{ type: "message", label: "Go", text: "go" }] },
              { id: "q", title: "A question", question: { fields: [{ id: "f", label: "F", type: "single", options: ["x", "y"] }] } },
              { id: "d", title: "A design", variations: [{ label: "One", image: "one.png" }, { label: "Two", image: "two.png" }] },
              { id: "old", title: "Settled", actions: [{ type: "message", label: "Go", text: "go" }] },
            ],
          },
        ],
      },
      { old: "done" },
    );
    serve([v]);
    await mountBanner();
    const nav = screen.getByRole("navigation", { name: "Список" });
    expect(within(nav).getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["Вопросы", "Задачи", "Дизайн", "Отвечено"]);
    expect(rowKeys()).toEqual(["1:q", "1:t", "1:d", "1:old"]);
  });

  it("shows the selected row's fields at the right, the first row at first, another after a click", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    expect(screen.getByRole("heading", { name: "Publish it" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Commit" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Safe" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pick a mode" }));
    expect(screen.getByRole("heading", { name: "Pick a mode" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Safe" })).toBeTruthy();
  });

  it("renders nothing when nothing waits and nothing was answered lately", async () => {
    serve([]);
    const { container } = render(<ZoneBanner />);
    await act(async () => undefined);
    expect(container.textContent).toBe("");
    serve([storedView(1, threadId, "2026-12-01T09:00:00Z", PUBLISH, { pub: "done", mode: "done" })]);
    bb.realtime.filter((entry) => entry.channel === "treadchat-zone-changed").forEach((entry) => act(() => entry.handler({ threadId })));
    await act(async () => undefined);
    expect(container.textContent).toBe("");
  });

  it("with nothing waiting but something answered lately the folded zone draws nothing at all", async () => {
    serve([storedView(1, threadId, new Date().toISOString(), PUBLISH, { pub: "done", mode: "done" })]);
    const { container } = render(<ZoneBanner />);
    await act(async () => undefined);
    expect(container.innerHTML).toBe("");
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("an item the owner removed is not shown, and an old dismissed one sits among the answered", async () => {
    const v = storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH, { pub: "removed", mode: "dismissed" });
    serve([v, storedView(2, threadId, "2026-12-07T10:00:00Z", { title: "Other", sections: [{ items: [{ id: "x", title: "Other one", actions: [{ type: "message", label: "Go", text: "go" }] }] }] })]);
    await mountBanner();
    expect(rowKeys()).toEqual(["2:x", "1:mode"]);
  });

  it("the Сообщение tab folds the zone to nothing, the button in the action row opens it again, and Esc folds it", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    const { container } = render(<><ZoneBanner /><ZoneActionButton /></>);
    await act(async () => undefined);
    expect(tab("Сообщение").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(tab("Сообщение"));
    expect(container.querySelector("section")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(composer.focused()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Ждут ответа: 2" }));
    expect(screen.getByRole("navigation")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("checkbox", { name: "Commit" }), { key: "Escape" });
    expect(container.querySelector("section")).toBeNull();
  });

  it("the open zone is a finished card: the frame runs round all four sides", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    const { container } = render(<ZoneBanner />);
    await act(async () => undefined);
    const card = container.querySelector("section");
    expect(card?.className.split(/\s+/)).toEqual(expect.arrayContaining(["rounded-xl", "border"]));
    expect(card?.className).not.toContain("border-b-0");
    expect(card?.className).not.toContain("rounded-t-xl");
  });

  it("the button in the composer's action row is an icon with a count, flips the same state, and is absent with nothing open", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    render(<><ZoneBanner /><ZoneActionButton /></>);
    await act(async () => undefined);
    const button = screen.getByRole("button", { name: "Ждут ответа: 2" });
    expect(button.getAttribute("title")).toBe("Ждут ответа: 2");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.hasAttribute("aria-pressed")).toBe(false);
    expect(button.textContent).toBe("2");
    expect(button.querySelector("svg, span[aria-hidden]")).not.toBeNull();
    fireEvent.click(button);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(screen.getByRole("navigation")).toBeTruthy();
    cleanup();
    await act(async () => undefined);
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH, { pub: "done", mode: "done" })]);
    render(<ZoneActionButton />);
    await act(async () => undefined);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the count on the button reads 9+ above nine", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "Many", sections: [{ items: items("m", 12) }] })]);
    render(<ZoneActionButton />);
    await act(async () => undefined);
    const button = screen.getByRole("button", { name: "Ждут ответа: 12" });
    expect(button.textContent).toBe("9+");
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

  it("a single-choice question answers in place", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    fireEvent.click(screen.getByRole("button", { name: "Pick a mode" }));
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

  it("the bottom line counts the answers in the draft", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    expect(screen.getByText("Ответы уйдут вместе с сообщением")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Commit" }));
    expect(screen.getByText("1 ответ уйдёт вместе с сообщением")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pick a mode" }));
    fireEvent.click(screen.getByRole("radio", { name: "Safe" }));
    expect(screen.getByText("2 ответа уйдут вместе с сообщением")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Отправить/ })).toBeNull();
  });

  it("a long question (3 fields) shows a button that opens it in the side panel", async () => {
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
    fireEvent.click(screen.getAllByRole("button", { name: "Открыть в правой панели" })[0]!);
    expect(bb.openTab).toHaveBeenCalledWith({
      tab: { id: "zone", context: { kind: "thread" }, availability: "action" },
      params: { viewId: 7 },
      title: "Waiting for you",
    });
  });

  it("a question with a text field also opens the panel", async () => {
    serve([storedView(8, threadId, "2026-12-07T09:00:00Z", {
      title: "Mixed",
      sections: [{ items: [{ id: "m", title: "Mixed question", question: { fields: [{ id: "t", label: "Why", type: "text" }] } }] }],
    })]);
    await mountBanner();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Открыть в правой панели" }).length).toBeGreaterThan(0);
  });

  it("a required field is respected: nothing is staged until it is answered", async () => {
    serve([storedView(9, threadId, "2026-12-07T09:00:00Z", {
      title: "Req",
      sections: [{ items: [{ id: "r", title: "Required one", question: { fields: [
        { id: "mode", label: "Mode", type: "single", options: ["Fast", "Safe"], required: true },
        { id: "steps", label: "Steps", type: "multi", options: ["Tests"] },
      ] } }] }],
    })]);
    await mountBanner();
    fireEvent.click(screen.getByRole("checkbox", { name: "Tests" }));
    expect(composer.text()).toBe("");
    expect(bb.call).not.toHaveBeenCalledWith("zone_stage", expect.anything());
    fireEvent.click(screen.getByRole("radio", { name: "Fast" }));
    expect(composer.text()).toBe("Required one\n- Mode: Fast\n- Steps: Tests");
  });
});

describe("removing a question", () => {
  it("Убрать вопрос removes the selected row for good, selects the next one and offers Вернуть for 5 s", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    bb.call.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Убрать вопрос" }));
    expect(bb.call).toHaveBeenCalledWith("zone_remove", { viewId: 1, itemId: "pub" });
    expect(screen.getByRole("heading", { name: "Pick a mode" })).toBeTruthy();
    expect(bb.toast).not.toHaveBeenCalled();
    await act(async () => undefined);
    expect(bb.toast).toHaveBeenCalledWith("Убрано", expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Вернуть" }) }));
    bb.call.mockClear();
    (bb.toast.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    expect(bb.call).toHaveBeenCalledWith("zone_restore", { viewId: 1, itemId: "pub", state: "open" });
  });

  it("the cross on a row removes that row, and an answered row goes back as answered", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH, { mode: "done" })]);
    await mountBanner();
    bb.call.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Убрать: Pick a mode" }));
    expect(bb.call).toHaveBeenCalledWith("zone_remove", { viewId: 1, itemId: "mode" });
    await act(async () => undefined);
    (bb.toast.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    expect(bb.call).toHaveBeenCalledWith("zone_restore", { viewId: 1, itemId: "mode", state: "done" });
  });

  it("Delete and Backspace on a row remove it, and focus lands on the next row", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    bb.call.mockClear();
    screen.getByRole("button", { name: "Publish it" }).focus();
    fireEvent.keyDown(screen.getByRole("button", { name: "Publish it" }), { key: "Delete" });
    expect(bb.call).toHaveBeenCalledWith("zone_remove", { viewId: 1, itemId: "pub" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pick a mode" }));
    bb.call.mockClear();
    fireEvent.keyDown(screen.getByRole("button", { name: "Pick a mode" }), { key: "Backspace" });
    expect(bb.call).toHaveBeenCalledWith("zone_remove", { viewId: 1, itemId: "mode" });
  });

  it("a failed removal shows the error and no Вернуть", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    bb.call.mockImplementation(async (method: string) => {
      if (method === "zone_remove") throw new Error("boom");
      return null;
    });
    fireEvent.click(screen.getByRole("button", { name: "Убрать вопрос" }));
    await act(async () => undefined);
    expect(bb.toast).not.toHaveBeenCalled();
  });

  it("a second Delete while the removal is out removes nothing twice", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    bb.call.mockClear();
    const row = screen.getByRole("button", { name: "Publish it" });
    fireEvent.keyDown(row, { key: "Delete" });
    fireEvent.keyDown(row, { key: "Delete", repeat: true });
    fireEvent.keyDown(row, { key: "Delete" });
    await act(async () => undefined);
    expect(bb.call.mock.calls.filter(([method]) => method === "zone_remove")).toHaveLength(1);
    expect(bb.toast).toHaveBeenCalledTimes(1);
  });

  it("removing a row that is not the selected one leaves the selection where it was", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "Three", sections: [{ items: items("x", 3) }] })]);
    await mountBanner();
    expect(screen.getByRole("heading", { name: "x item 0" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Убрать: x item 2" }));
    await act(async () => undefined);
    expect(screen.getByRole("heading", { name: "x item 0" })).toBeTruthy();
  });

  it("removing the last row hands the focus back to the composer", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "One", sections: [{ items: [PUBLISH.sections[0].items[0]] }] })]);
    await mountBanner();
    fireEvent.keyDown(screen.getByRole("button", { name: "Publish it" }), { key: "Delete" });
    await act(async () => undefined);
    expect(composer.focused()).toBe(true);
  });

  it("Backspace in a field does not remove anything", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    bb.call.mockClear();
    fireEvent.keyDown(screen.getByRole("checkbox", { name: "Commit" }), { key: "Backspace" });
    expect(bb.call).not.toHaveBeenCalledWith("zone_remove", expect.anything());
  });

  it("the arrow keys walk down and up the list, selecting as they go", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    const first = screen.getByRole("button", { name: "Publish it" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    const second = screen.getByRole("button", { name: "Pick a mode" });
    expect(document.activeElement).toBe(second);
    expect(screen.getByRole("heading", { name: "Pick a mode" })).toBeTruthy();
    fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
    expect(screen.getByRole("heading", { name: "Publish it" })).toBeTruthy();
  });

  it("the old Dismiss and Restore are gone from the zone", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH, { mode: "dismissed" })]);
    await mountBanner();
    expect(screen.queryByText(/Dismiss|Restore/)).toBeNull();
    expect(bb.call).not.toHaveBeenCalledWith("zone_dismiss", expect.anything());
  });
});

describe("many open items", () => {
  it("a zone_list response that may predate a change is read again before it is shown", async () => {
    const old = storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "Old", sections: [{ items: items("old", 1) }] });
    const fresh = storedView(2, threadId, "2026-12-07T10:00:00Z", { title: "Fresh", sections: [{ items: items("new", 1) }] });
    const resolvers: Array<(value: unknown) => void> = [];
    bb.call.mockImplementation((method: string) => (method === "zone_list" ? new Promise((resolve) => resolvers.push(resolve)) : Promise.resolve(null)));
    render(<ZoneBanner />);
    await act(async () => undefined);
    act(() => bb.realtime.filter((entry) => entry.channel === "treadchat-zone-changed").forEach((entry) => entry.handler({ threadId })));
    expect(resolvers).toHaveLength(1);
    await act(async () => resolvers[0]!({ views: [old] }));
    expect(resolvers).toHaveLength(2);
    expect(screen.queryByRole("navigation")).toBeNull();
    await act(async () => resolvers[1]!({ views: [fresh] }));
    expect(rowKeys()).toEqual(["2:new0"]);
  });

  it("20 open items across 3 views are all listed, newest view first", async () => {
    const a = storedView(1, threadId, "2026-12-07T09:00:00Z", { title: "A", sections: [{ items: items("a", 8) }] });
    const b = storedView(2, threadId, "2026-12-07T10:00:00Z", { title: "B", sections: [{ items: items("b", 7) }] });
    const c = storedView(3, threadId, "2026-12-07T11:00:00Z", { title: "C", sections: [{ items: items("c", 5) }] });
    serve([a, b, c]);
    await mountBanner();
    const keys = rowKeys();
    expect(keys).toHaveLength(20);
    expect(keys.slice(0, 2)).toEqual(["3:c0", "3:c1"]);
    expect(keys.at(-1)).toBe("1:a7");
    expect(within(tab(/Ждут ответа/)).getByText("20")).toBeTruthy();
  });
});

describe("ZonePanel without a composer", () => {
  it("the panel holds no answer form, so there is nothing to stage and nothing is called", async () => {
    bb.composers = [];
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(sheetFor(threadId).snapshot("zone:1:pub").staged.size).toBe(0);
  });
});

const TEXT_QUESTION = {
  title: "Describe",
  sections: [{ items: [{ id: "why", title: "Why this change", question: { fields: [{ id: "why", label: "Reason", type: "text" }] } }] }],
};

describe("staging settles", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // A text question is not answered in the zone: its form opens from the panel feed.
  async function mountPanel(stored: StoredView) {
    serve([stored]);
    setFocus(threadId, { viewId: stored.id, itemId: "why" });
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
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    await mountBanner();
    bb.call.mockClear();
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
    await mountBanner();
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
    setFocus(threadId, { viewId: 1, itemId: "t" });
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    bb.call.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Start thread" }));
    expect(bb.call).toHaveBeenCalledWith("zone_action", { viewId: 1, itemId: "t", index: 0 });
  });
});


const BLOCKED = {
  title: "Blocked",
  sections: [{ items: [{ id: "b", title: "Which database", question: { fields: [{ id: "db", label: "Database", type: "single", options: ["pg", "sqlite"] }] } }] }],
};
const withWaiting = (stored: StoredView, id: string): StoredView => ({ ...stored, items: { ...stored.items, [id]: { state: "open", result: null, waiting: true } } });

describe("a blocking question in the zone", () => {
  it("is not drawn while it is waited on: no row, no count, no button", async () => {
    serve([withWaiting(storedView(1, threadId, "2026-12-07T09:00:00Z", BLOCKED), "b")]);
    render(
      <>
        <ZoneBanner />
        <ZoneActionButton />
      </>,
    );
    await act(async () => undefined);
    expect(screen.queryByText("Which database")).toBeNull();
    expect(screen.queryByRole("button", { name: /Ждут ответа/ })).toBeNull();
  });

  it("returns as an ordinary question once the wait is over", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", BLOCKED)]);
    await mountBanner();
    expect(within(tab(/Ждут ответа/)).getByText("1")).toBeTruthy();
    expect(screen.getAllByText("Which database").length).toBeGreaterThan(0);
  });
});

describe("the side panel as a feed of unanswered questions", () => {
  const MIXED = {
    title: "Mixed",
    sections: [
      {
        items: [
          { id: "blocked", title: "Which database", question: { fields: [{ id: "db", label: "Database", type: "single", options: ["pg", "sqlite"] }] } },
          { id: "plain", title: "Pick a mode", question: { fields: [{ id: "mode", label: "Mode", type: "single", options: ["Fast", "Safe"] }] } },
          { id: "task", title: "Run the audit", actions: [{ type: "message", label: "Start audit", text: "go" }] },
          { id: "old", title: "Settled one", question: { fields: [{ id: "f", label: "F", type: "single", options: ["x", "y"] }] } },
        ],
      },
    ],
  };
  const mixed = () => withWaiting(storedView(1, threadId, "2026-12-07T09:00:00Z", MIXED, { old: "done" }), "blocked");

  it("lists the unanswered titles only, with no answer fields", async () => {
    serve([mixed()]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    for (const title of ["Which database", "Pick a mode", "Run the audit"]) expect(screen.getByText(title)).toBeTruthy();
    expect(screen.queryByText("Settled one")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("a blocking question says the answer is in the chat card, and a click does nothing else", async () => {
    serve([mixed()]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    expect(screen.getByText(/ответ в карточке в чате/)).toBeTruthy();
    bb.call.mockClear();
    fireEvent.click(screen.getByText("Which database"));
    expect(bb.call).not.toHaveBeenCalled();
    expect(tabStateOf(threadId).open).toBeNull();
  });

  it("a click on an ordinary question opens and selects it in the zone above the composer", async () => {
    serve([mixed()]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    fireEvent.click(screen.getByText("Pick a mode"));
    expect(tabStateOf(threadId)).toEqual({ open: true, selected: "1:plain" });
  });

  it("a click on a task opens its full view in the panel, with its button", async () => {
    serve([mixed()]);
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    fireEvent.click(screen.getByText("Run the audit"));
    expect(screen.getByRole("button", { name: "Start audit" })).toBeTruthy();
  });
});
