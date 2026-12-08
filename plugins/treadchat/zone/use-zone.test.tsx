// @vitest-environment jsdom
// The thread's views are read once for every surface that shows them, and the server's events carry the view
// they announce, so the zone does not ask for the list again after its own change.
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { ZonePanel } from "./panel";
import { setFocus } from "./focus";
import { fakeComposer, storedView } from "./test-support";
import type { StoredView } from "./store";
import { useZoneViews } from "./use-zone";

const bb = vi.hoisted(() => ({
  composer: null as unknown,
  call: vi.fn(),
  rpc: { call: (...args: unknown[]) => (bb.call as (...a: unknown[]) => unknown)(...args) },
  realtime: [] as Array<{ channel: string; handler: (payload: unknown) => void }>,
}));

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useComposer: () => bb.composer,
  useComposers: () => [bb.composer],
  useRpc: () => bb.rpc,
  useRealtime: (channel: string, handler: (payload: unknown) => void) => void bb.realtime.push({ channel, handler }),
  experimental_useAppPanel: () => ({ openTab: () => true }),
  useBbNavigate: () => ({ toThread: () => undefined }),
  useSettings: () => ({ values: { animations: false }, isLoading: false }),
  Markdown: ({ content }: { content: string }) => <p>{content}</p>,
  experimental_Icon: () => <span aria-hidden="true" />,
}));

const ASK = { title: "Ask", sections: [{ items: [{ id: "why", title: "Why?", question: { fields: [{ id: "why", label: "Reason", type: "text" }] } }] }] };
const TWO = {
  title: "Two",
  sections: [{ items: [{ id: "a", title: "First", actions: [{ type: "message", label: "Go", text: "go" }] }, { id: "b", title: "Second", actions: [{ type: "message", label: "Go", text: "go" }] }] }],
};

let thread = 0;
let threadId: string;
const calls = (method: string) => bb.call.mock.calls.filter(([name]) => name === method);
/** The server announces a change: every subscriber of the channel hears it. */
async function announce(channel: string, payload: unknown) {
  await act(async () => {
    for (const entry of bb.realtime.filter((candidate) => candidate.channel === channel)) entry.handler(payload);
  });
}

const renders = vi.fn();
function Consumer({ id }: { id: string }) {
  const { views, loaded } = useZoneViews(threadId);
  renders(id);
  return <p data-testid={id}>{loaded ? views.map((view) => `${view.id}:${Object.keys(view.items).join(",")}:${view.view.sections.flatMap((s) => s.items).length}`).join("|") : "loading"}</p>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  threadId = `thr_store_${++thread}`;
  bb.composer = fakeComposer(threadId).composer;
  bb.call.mockReset();
  bb.realtime = [];
  renders.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mountConsumers(views: StoredView[]) {
  bb.call.mockImplementation(async (method: string) => (method === "zone_list" ? { views } : null));
  render(
    <>
      <Consumer id="one" />
      <Consumer id="two" />
    </>,
  );
  await act(async () => undefined);
}

async function mountConsumersWith(views: StoredView[]) {
  await mountConsumers(views);
}

describe("the thread's views", () => {
  it("are read once for the banner and the panel together", async () => {
    await mountConsumers([storedView(1, threadId, "2026-12-07T09:00:00Z", TWO)]);
    expect(calls("zone_list")).toHaveLength(1);
    expect(screen.getByTestId("one").textContent).toBe("1::2");
    expect(screen.getByTestId("two").textContent).toBe("1::2");
  });

  it("take a changed view from the event, without asking for the list again", async () => {
    await mountConsumers([storedView(1, threadId, "2026-12-07T09:00:00Z", TWO)]);
    const changed = storedView(1, threadId, "2026-12-07T09:00:00Z", TWO, { a: "done" });
    await announce("treadchat-zone-changed", { threadId, viewId: 1, view: changed });
    expect(screen.getByTestId("one").textContent).toBe("1:a:2");
    expect(calls("zone_list")).toHaveLength(1);
  });

  it("add a published view from the event and drop a withdrawn one", async () => {
    await mountConsumers([storedView(1, threadId, "2026-12-07T09:00:00Z", TWO)]);
    await announce("treadchat-zone-published", { threadId, viewId: 2, view: storedView(2, threadId, "2026-12-07T10:00:00Z", ASK) });
    expect(screen.getByTestId("one").textContent).toBe("2::1|1::2");
    await announce("treadchat-zone-changed", { threadId, viewId: 1, view: null });
    expect(screen.getByTestId("one").textContent).toBe("2::1");
    expect(calls("zone_list")).toHaveLength(1);
  });

  it("do not render again for an event that repeats what is already applied", async () => {
    await mountConsumers([storedView(1, threadId, "2026-12-07T09:00:00Z", TWO)]);
    const same = storedView(1, threadId, "2026-12-07T09:00:00Z", TWO);
    renders.mockClear();
    await announce("treadchat-zone-changed", { threadId, viewId: 1, view: same });
    expect(renders).not.toHaveBeenCalled();
  });

  it("still read the list for an event from another server version that names no view", async () => {
    await mountConsumers([storedView(1, threadId, "2026-12-07T09:00:00Z", TWO)]);
    await announce("treadchat-zone-changed", { threadId, viewId: 1 });
    expect(calls("zone_list")).toHaveLength(2);
  });

  it("read the list again on the next event when the first read failed", async () => {
    let fail = true;
    bb.call.mockImplementation(async (method: string) => {
      if (method !== "zone_list") return null;
      if (fail) throw new Error("offline");
      return { views: [storedView(1, threadId, "2026-12-07T09:00:00Z", TWO)] };
    });
    render(<Consumer id="one" />);
    await act(async () => undefined);
    expect(screen.getByTestId("one").textContent).toBe("loading");
    fail = false;
    await announce("treadchat-zone-changed", { threadId, viewId: 1, view: null });
    await act(async () => undefined);
    expect(screen.getByTestId("one").textContent).toBe("1::2");
  });

  it("drop a linked view a call's answer left with no items for this thread", async () => {
    const linked = { ...storedView(5, "publisher", "2026-12-07T09:00:00Z", { title: "L", sections: [{ items: [{ id: "a", title: "A", thread: threadId, actions: [{ type: "message", label: "Go", text: "go" }] }] }] }) };
    await mountConsumersWith([linked]);
    expect(screen.getByTestId("one").textContent).toContain("5:");
    const moved = storedView(5, "publisher", "2026-12-07T09:00:00Z", { title: "L", sections: [{ items: [{ id: "a", title: "A", thread: "someone-else", actions: [{ type: "message", label: "Go", text: "go" }] }] }] });
    const { result } = renderHook(() => useZoneViews(threadId));
    act(() => result.current.replace(moved));
    expect(result.current.views).toEqual([]);
  });

  it("ignore an event for another thread", async () => {
    await mountConsumers([storedView(1, threadId, "2026-12-07T09:00:00Z", TWO)]);
    renders.mockClear();
    await announce("treadchat-zone-changed", { threadId: "other", viewId: 1, view: null });
    expect(renders).not.toHaveBeenCalled();
  });
});

describe("typing an answer into a question's field", () => {
  it("two pauses make exactly two zone_stage calls and no zone_list call", async () => {
    let current = storedView(1, threadId, "2026-12-07T09:00:00Z", ASK);
    bb.call.mockImplementation(async (method: string, input: { draft?: string }) => {
      if (method === "zone_list") return { views: [current] };
      if (method === "zone_stage") {
        current = storedView(1, threadId, "2026-12-07T09:00:00Z", ASK, { why: "staged" });
        // What the server does on every change: tell the thread, with the view as it now stands.
        void Promise.resolve().then(() => announce("treadchat-zone-changed", { threadId, viewId: 1, view: current }));
        return current;
      }
      throw new Error(`unexpected ${method} ${input.draft ?? ""}`);
    });
    // The text question has no place in the zone above the composer: its form opens from the panel feed.
    setFocus(threadId, { viewId: 1, itemId: "why" });
    render(<ZonePanel threadId={threadId} params={{ viewId: 1 }} />);
    await act(async () => undefined);
    expect(calls("zone_list")).toHaveLength(1);
    const field = screen.getByRole("textbox", { name: "Reason" });
    fireEvent.change(field, { target: { value: "after" } });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 500)));
    fireEvent.change(field, { target: { value: "after review" } });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 500)));
    expect(calls("zone_stage")).toHaveLength(2);
    expect(calls("zone_list")).toHaveLength(1);
  });
});
