// @vitest-environment jsdom
// What a keystroke in the thread composer re-renders. BB's `useComposers` / `useComposer` re-render
// their caller on every draft change, so a surface that calls them renders its whole tree per key.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { SlotFence } from "../ui/SlotFence";
import { ZoneBanner } from "./banner";
import { ZonePanel } from "./panel";
import { fakeComposer, storedView, type FakeComposer } from "./test-support";
import type { StoredView } from "./store";

const bb = vi.hoisted(() => ({
  composer: null as unknown,
  version: 0,
  listeners: new Set<() => void>(),
  call: vi.fn(),
  sdkCalls: 0,
  zoneRowsCalls: 0,
  bodyRenders: 0,
  rpc: { call: (...args: unknown[]) => (bb.call as (...a: unknown[]) => unknown)(...args) },
  panel: { openTab: () => true },
  // The banner body calls this hook once per render; the panel and reply blocks do not.
  usePanel: () => (bb.bodyRenders++, bb.panel),
}));
const subscribe = (listener: () => void) => {
  bb.listeners.add(listener);
  return () => bb.listeners.delete(listener);
};
const useVersion = () => useSyncExternalStore(subscribe, () => bb.version);

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useComposer: () => (useVersion(), bb.composer),
  useComposers: () => (useVersion(), [bb.composer]),
  useRpc: () => bb.rpc,
  useRealtime: () => undefined,
  useSdk: () => (bb.sdkCalls++, {}),
  experimental_useAppPanel: () => bb.usePanel(),
  useBbNavigate: () => ({ toThread: () => undefined }),
  useSettings: () => ({ values: { animations: false }, isLoading: false }),
  Markdown: ({ content }: { content: string }) => <p>{content}</p>,
  experimental_Icon: () => <span aria-hidden="true" />,
}));
vi.mock("./banner-logic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./banner-logic")>();
  return {
    ...actual,
    zoneRows: (...args: Parameters<typeof actual.zoneRows>) => {
      bb.zoneRowsCalls++;
      return actual.zoneRows(...args);
    },
    feedRows: (...args: Parameters<typeof actual.feedRows>) => {
      bb.zoneRowsCalls++;
      return actual.feedRows(...args);
    },
  };
});
vi.mock("../ui/useSuperseded", () => ({ useSuperseded: () => false, useReplyIndex: () => null }));

const PUBLISH = {
  title: "Ship it",
  sections: [
    {
      items: [
        { id: "pub", title: "Publish it", question: { fields: [{ id: "steps", label: "Steps", type: "multi", options: ["Commit", "Push"] }] } },
        { id: "note", title: "Read this", summary: "A long note", actions: [{ type: "message", label: "Go", text: "go" }] },
      ],
    },
  ],
};

let thread = 0;
let threadId: string;
let composer: FakeComposer;

/** The owner types: the draft changes and every subscriber of the composer hooks re-renders. */
function type(text: string) {
  act(() => {
    composer.type(text);
    bb.version++;
    for (const listener of [...bb.listeners]) listener();
  });
}

function serve(views: StoredView[]) {
  bb.call.mockImplementation(async (method: string) => (method === "zone_list" ? { views } : views[0]));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  threadId = `thr_rerender_${++thread}`;
  composer = fakeComposer(threadId);
  bb.composer = composer.composer;
  bb.call.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a keystroke in the composer", () => {
  it("does not re-render the banner's rows", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    render(<ZoneBanner />);
    await act(async () => undefined);
    // The counters do count: a change of the views renders the body and lists the rows again.
    expect(bb.bodyRenders).toBeGreaterThan(0);
    bb.bodyRenders = 0;
    bb.zoneRowsCalls = 0;
    type("h");
    type("he");
    type("hel");
    expect(bb.bodyRenders).toBe(0);
    expect(bb.zoneRowsCalls).toBe(0);
  });

  it("does not re-render the side panel", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    render(<ZonePanel threadId={threadId} params={{}} />);
    await act(async () => undefined);
    expect(bb.zoneRowsCalls).toBeGreaterThan(0);
    bb.zoneRowsCalls = 0;
    type("h");
    type("he");
    expect(bb.zoneRowsCalls).toBe(0);
  });

  it("does not re-render a ui block", () => {
    const message = { id: `${threadId}:assistant:1`, threadId, turnId: "turn", projectId: "project" };
    render(<SlotFence language="ui" status="closed" code={'Card("Which plan?", [Button("Basic")])'} index={0} message={message} Original={() => <pre />} />);
    expect(bb.sdkCalls).toBeGreaterThan(0);
    bb.sdkCalls = 0;
    type("h");
    type("he");
    expect(bb.sdkCalls).toBe(0);
  });

  it("still lets the banner stage an answer into the draft, with the composer typed into before", async () => {
    serve([storedView(1, threadId, "2026-12-07T09:00:00Z", PUBLISH)]);
    render(<ZoneBanner />);
    await act(async () => undefined);
    type("Hello");
    fireEvent.click(screen.getByRole("checkbox", { name: "Commit" }));
    expect(composer.text()).toContain("Publish it\n- Steps: Commit");
    expect(composer.text()).toContain("Hello");
  });
});
