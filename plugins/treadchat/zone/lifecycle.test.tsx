// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { sheetFor } from "../ui/answerSheet";
import { ZoneBanner } from "./banner";
import { fakeComposer, storedView, type FakeComposer } from "./test-support";
import type { ItemState, StoredView } from "./store";

const bb = vi.hoisted(() => ({
  composers: [] as unknown[],
  call: vi.fn(),
  rpc: { call: (...args: unknown[]) => (bb.call as (...a: unknown[]) => unknown)(...args) },
  realtime: [] as Array<{ channel: string; handler: (payload: unknown) => void }>,
}));

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useComposer: () => bb.composers[0],
  useComposers: () => bb.composers,
  useRpc: () => bb.rpc,
  useRealtime: (channel: string, handler: (payload: unknown) => void) => void bb.realtime.push({ channel, handler }),
  experimental_useAppPanel: () => ({ openTab: () => true }),
  useBbNavigate: () => ({ toThread: () => undefined }),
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
const ONLY_MODE = { ...PUBLISH, sections: [{ items: [PUBLISH.sections[0].items[1]] }] };

let thread = 0;
let threadId: string;
let composer: FakeComposer;
/** What the server holds: the view's JSON and each item's state; the zone RPCs change it like the real ones. */
let json: unknown;
let states: Record<string, ItemState>;
let rendered: ReturnType<typeof render>;

const current = (): StoredView => storedView(1, threadId, "2026-12-07T09:00:00Z", json, states);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  threadId = `thr_life_${++thread}`;
  composer = fakeComposer(threadId);
  bb.composers = [composer.composer];
  bb.realtime = [];
  json = PUBLISH;
  states = {};
  bb.call.mockReset();
  bb.call.mockImplementation(async (method: string, input: { viewId?: number; itemId?: string; items?: Array<{ itemId: string }> }) => {
    if (method === "zone_list") return { views: [current()] };
    if (method === "zone_stage" && input.itemId !== undefined) states[input.itemId] = "staged";
    if (method === "zone_unstage" && input.itemId !== undefined) states[input.itemId] = "open";
    if (method === "zone_answered") {
      for (const { itemId } of input.items ?? []) states[itemId] = "done";
      return { views: [current()] };
    }
    return current();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount() {
  rendered = render(<ZoneBanner />);
  await act(async () => undefined);
}
/** The owner ticks: the answer is staged and the server's reply lands. */
async function tick(role: "checkbox" | "radio", name: string) {
  fireEvent.click(screen.getByRole(role, { name }));
  await act(async () => undefined);
}
/** BB re-renders the banner with the composer's new draft. */
async function seen() {
  rendered.rerender(<ZoneBanner />);
  await act(async () => undefined);
}
/** The agent changed the zone on the server: the realtime event makes the banner read it again. */
async function serverChanged() {
  const handler = bb.realtime.filter((entry) => entry.channel === "treadchat-zone-changed").at(-1)?.handler;
  await act(async () => handler?.({ threadId, viewId: 1 }));
}
const calls = (method: string) => bb.call.mock.calls.filter(([name]) => name === method).map(([, input]) => input);
const marker = (itemId: string) => within(document.querySelector(`li[data-item="1:${itemId}"]`) as HTMLElement).getByRole("img").getAttribute("aria-label");

describe("answered when sent", () => {
  it("sending the draft with the block calls zone_answered and the item shows done", async () => {
    await mount();
    await tick("checkbox", "Commit");
    expect(marker("pub")).toBe("Answer in draft");
    composer.send();
    await seen();
    expect(calls("zone_answered")).toEqual([{ items: [{ viewId: 1, itemId: "pub" }] }]);
    expect(marker("pub")).toBe("Answered");
    expect(sheetFor(threadId).entriesOf("zone:").length).toBe(0);
  });

  it("the owner's own text around the block does not matter: it is sent all the same", async () => {
    await mount();
    await tick("checkbox", "Commit");
    composer.type(`Please hurry.\n\n${composer.text()}`);
    await seen();
    composer.send();
    await seen();
    expect(calls("zone_answered")).toEqual([{ items: [{ viewId: 1, itemId: "pub" }] }]);
    expect(marker("pub")).toBe("Answered");
  });

  it("two staged items are one block and one zone_answered call", async () => {
    await mount();
    await tick("radio", "Safe");
    await tick("checkbox", "Push");
    expect(composer.text()).toBe("Publish it\n- Steps: Push\nPick a mode\n- Mode: Safe");
    composer.send();
    await seen();
    expect(calls("zone_answered")).toEqual([{ items: [{ viewId: 1, itemId: "pub" }, { viewId: 1, itemId: "mode" }] }]);
  });
});

describe("reopens when the block is erased", () => {
  it("erasing the block while the owner keeps typing calls zone_unstage, the item is open and the ticks stay", async () => {
    await mount();
    await tick("checkbox", "Commit");
    await tick("checkbox", "Push");
    composer.type("just my own words");
    await seen();
    expect(calls("zone_unstage")).toEqual([{ viewId: 1, itemId: "pub" }]);
    expect(marker("pub")).toBe("Open");
    expect(screen.getByRole("checkbox", { name: "Commit" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("checkbox", { name: "Push" }).getAttribute("aria-checked")).toBe("true");
    expect(sheetFor(threadId).entriesOf("zone:").length).toBe(0);
    expect(composer.text()).toBe("just my own words");
  });

  it("emptying the draft and then typing is an erasure too", async () => {
    await mount();
    await tick("checkbox", "Commit");
    composer.type("");
    await seen();
    expect(calls("zone_unstage")).toEqual([]);
    composer.type("x");
    await seen();
    expect(calls("zone_unstage")).toEqual([{ viewId: 1, itemId: "pub" }]);
    expect(marker("pub")).toBe("Open");
  });

  it("deleting one item's lines reopens that item only", async () => {
    await mount();
    await tick("checkbox", "Commit");
    await tick("radio", "Safe");
    composer.type("Publish it\n- Steps: Commit");
    await seen();
    expect(calls("zone_unstage")).toEqual([{ viewId: 1, itemId: "mode" }]);
    expect(marker("mode")).toBe("Open");
    expect(marker("pub")).toBe("Answer in draft");
  });

  it("the owner editing an answer line does not reopen the item", async () => {
    await mount();
    await tick("checkbox", "Commit");
    composer.type("Publish it\n- Steps: Commit, then lunch");
    await seen();
    expect(calls("zone_unstage")).toEqual([]);
    expect(marker("pub")).toBe("Answer in draft");
    composer.send();
    await seen();
    expect(calls("zone_answered")).toEqual([{ items: [{ viewId: 1, itemId: "pub" }] }]);
  });
});

describe("withdraw removes a staged answer", () => {
  it("the agent withdrew the item: its lines leave the draft and the banner says so", async () => {
    await mount();
    await tick("checkbox", "Commit");
    await tick("radio", "Safe");
    states.pub = "withdrawn";
    await serverChanged();
    expect(composer.text()).toBe("Pick a mode\n- Mode: Safe");
    expect(screen.getAllByText("The agent withdrew this question").length).toBe(1);
    expect(sheetFor(threadId).snapshot("zone:1:pub").staged.size).toBe(0);
    expect(calls("zone_unstage")).toEqual([]);
  });

  it("the agent republished the key without the item: the same, and the owner's text stays", async () => {
    await mount();
    await tick("radio", "Safe");
    composer.type(`Please.\n\n${composer.text()}`);
    await seen();
    json = { ...PUBLISH, sections: [{ items: [PUBLISH.sections[0].items[0]] }] };
    delete states.mode;
    await serverChanged();
    expect(composer.text()).toBe("Please.");
    expect(screen.getByText("The agent withdrew this question")).toBeTruthy();
    expect(sheetFor(threadId).entriesOf("zone:").length).toBe(0);
  });

  it("the whole view withdrawn leaves nothing staged", async () => {
    json = ONLY_MODE;
    await mount();
    await tick("radio", "Safe");
    bb.call.mockImplementation(async (method: string) => (method === "zone_list" ? { views: [] } : null));
    await serverChanged();
    expect(composer.text()).toBe("");
    expect(screen.getByText("The agent withdrew this question")).toBeTruthy();
  });

  it("a withdrawal after the owner edited the block still takes the item's lines out", async () => {
    await mount();
    await tick("checkbox", "Commit");
    await tick("radio", "Safe");
    composer.type("Publish it\n- Steps: Commit, then lunch\nPick a mode\n- Mode: Safe");
    await seen();
    states.mode = "withdrawn";
    await serverChanged();
    expect(composer.text()).toBe("Publish it\n- Steps: Commit, then lunch");
    expect(marker("pub")).toBe("Answer in draft");
  });

  it("an item done or dismissed on the server leaves the draft quietly", async () => {
    await mount();
    await tick("radio", "Safe");
    states.mode = "dismissed";
    await serverChanged();
    expect(composer.text()).toBe("");
    expect(screen.queryByText("The agent withdrew this question")).toBeNull();
    expect(sheetFor(threadId).entriesOf("zone:").length).toBe(0);
  });

  it("the note can be dismissed", async () => {
    await mount();
    await tick("radio", "Safe");
    states.mode = "withdrawn";
    await serverChanged();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss note" }));
    expect(screen.queryByText("The agent withdrew this question")).toBeNull();
  });
});
