// @vitest-environment jsdom
// The banner's "N more below" cue measures rows with layout reads; scrolling must not do that per event.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { ZoneBanner } from "./banner";
import { fakeComposer, storedView } from "./test-support";

const bb = vi.hoisted(() => ({ composer: null as unknown, call: vi.fn(), rpc: { call: (...a: unknown[]) => (bb.call as (...x: unknown[]) => unknown)(...a) } }));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useComposer: () => bb.composer,
  useComposers: () => [bb.composer],
  useRpc: () => bb.rpc,
  useRealtime: () => undefined,
  experimental_useAppPanel: () => ({ openTab: () => true }),
  useBbNavigate: () => ({ toThread: () => undefined }),
  useSettings: () => ({ values: { animations: false }, isLoading: false }),
  Markdown: ({ content }: { content: string }) => <p>{content}</p>,
  experimental_Icon: () => <span aria-hidden="true" />,
}));

const ROWS = 8;
const VIEW = {
  title: "Many",
  sections: [{ items: Array.from({ length: ROWS }, (_, i) => ({ id: `r${i}`, title: `Row ${i}`, actions: [{ type: "message", label: "Go", text: "go" }] })) }],
};

let frames: Array<() => void> = [];
const flushFrame = () => act(() => void frames.splice(0).forEach((frame) => frame()));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  // A layout: the list shows 100px, each row is 40px tall.
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("role") === "region" && this.id !== "" ? 100 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => 40);
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return Array.from(this.parentElement?.children ?? []).indexOf(this) * 40;
  });
  const threadId = "thr_scroll";
  bb.composer = fakeComposer(threadId).composer;
  bb.call.mockImplementation(async (method: string) => (method === "zone_list" ? { views: [storedView(1, threadId, "2026-12-07T09:00:00Z", VIEW)] } : null));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the banner's cue for rows below", () => {
  it("reads layout once per frame however many scroll events came, and the count follows the scroll", async () => {
    render(<ZoneBanner />);
    await act(async () => undefined);
    await flushFrame();
    // Rows end at 40, 80, 120, ...: six of the eight end below the 101px the list shows.
    expect(screen.getByText("6 more below")).toBeTruthy();
    const list = screen.getByRole("region", { name: "Waiting for you items" });
    const query = vi.spyOn(Element.prototype, "querySelectorAll");
    for (let i = 0; i < 50; i++) {
      list.scrollTop = 100;
      fireEvent.scroll(list);
    }
    expect(query).toHaveBeenCalledTimes(0);
    await flushFrame();
    expect(query).toHaveBeenCalledTimes(1);
    expect(screen.getByText("3 more below")).toBeTruthy();
  });
});
