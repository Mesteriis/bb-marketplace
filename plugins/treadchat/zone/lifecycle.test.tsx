// @vitest-environment jsdom
import { setTabOpen } from "./tab-state";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { sheetFor } from "../ui/answerSheet";
import { AnswerQuestion } from "./answer-question";
import { ZoneBanner } from "./banner";
import { resetTabState } from "./tab-state";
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
  resetTabState();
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
  // The zone shows one item's fields at a time: select the row the control belongs to.
  fireEvent.click(screen.getByRole("button", { name: role === "radio" ? /^Pick a mode/ : /^Publish it/ }));
  fireEvent.click(screen.getByRole(role, { name }));
  await act(async () => undefined);
  // Staging replaced the draft: BB re-renders what follows the composer (the ComposerBridge reads the new draft).
  await seen();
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
/** Where a row stands: in the answered group, with its answer in the draft, or open. */
const marker = (itemId: string) => {
  const row = document.querySelector(`li[data-item="1:${itemId}"]`) as HTMLElement;
  if (row.closest('[role="group"]')?.getAttribute("aria-label") === "Отвечено") return "Answered";
  return row.textContent?.includes("Ответ в сообщении") ? "Answer in draft" : "Open";
};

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
    expect(screen.getAllByText("Агент отозвал этот вопрос").length).toBe(1);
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
    expect(screen.getByText("Агент отозвал этот вопрос")).toBeTruthy();
    expect(sheetFor(threadId).entriesOf("zone:").length).toBe(0);
  });

  it("the agent changed the question under the same id: the lines leave the draft and the banner says it changed", async () => {
    await mount();
    await tick("checkbox", "Commit");
    await tick("radio", "Safe");
    // Same id, another form: the server opens the item again.
    json = { ...PUBLISH, sections: [{ items: [{ ...PUBLISH.sections[0].items[0], question: { fields: [{ id: "steps", label: "Steps", type: "multi", options: ["Commit", "Push", "Tag"] }] } }, PUBLISH.sections[0].items[1]] }] };
    states.pub = "open";
    await serverChanged();
    expect(composer.text()).toBe("Pick a mode\n- Mode: Safe");
    expect(screen.getAllByText("Агент изменил этот вопрос").length).toBe(1);
    expect(screen.queryByText("Агент отозвал этот вопрос")).toBeNull();
    expect(sheetFor(threadId).snapshot("zone:1:pub").staged.size).toBe(0);
    expect(calls("zone_unstage")).toEqual([]);
  });

  it("a republish with the same content leaves the staged answer and says nothing", async () => {
    await mount();
    await tick("checkbox", "Commit");
    json = { ...PUBLISH, title: "Ship it, round 2" };
    await serverChanged();
    expect(composer.text()).toBe("Publish it\n- Steps: Commit");
    expect(screen.queryByText("Агент изменил этот вопрос")).toBeNull();
    expect(marker("pub")).toBe("Answer in draft");
  });

  it("the whole view withdrawn leaves nothing staged", async () => {
    json = ONLY_MODE;
    await mount();
    await tick("radio", "Safe");
    bb.call.mockImplementation(async (method: string) => (method === "zone_list" ? { views: [] } : null));
    await serverChanged();
    expect(composer.text()).toBe("");
    expect(screen.getByText("Агент отозвал этот вопрос")).toBeTruthy();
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
    expect(screen.queryByText("Агент отозвал этот вопрос")).toBeNull();
    expect(sheetFor(threadId).entriesOf("zone:").length).toBe(0);
  });

  it("an item removed on the server leaves the draft quietly", async () => {
    await mount();
    await tick("radio", "Safe");
    states.mode = "removed";
    await serverChanged();
    expect(composer.text()).toBe("");
    expect(screen.queryByText("Агент отозвал этот вопрос")).toBeNull();
    expect(sheetFor(threadId).entriesOf("zone:").length).toBe(0);
  });

  it("the note can be dismissed", async () => {
    await mount();
    await tick("radio", "Safe");
    states.mode = "withdrawn";
    await serverChanged();
    fireEvent.click(screen.getByRole("button", { name: "Скрыть заметку" }));
    expect(screen.queryByText("Агент отозвал этот вопрос")).toBeNull();
  });
});

describe("switching threads", () => {
  it("a thread whose list has not loaded is not cleaned against the old thread's views; then it reconciles normally", async () => {
    await mount();
    const other = `${threadId}_b`;
    const otherComposer = fakeComposer(other);
    // Thread B already holds a staged zone answer (a reload), and its list is slow.
    const sheet = sheetFor(other);
    sheet.stage({ block: "zone:7:pub", question: "pub", message: "zone:7", reply: null, fence: 0, position: 0, text: "Publish it\n- Steps: Commit", selection: "{}" });
    let release: (value: unknown) => void = () => undefined;
    const slow = new Promise((resolve) => (release = resolve));
    const before = bb.call.getMockImplementation()!;
    bb.call.mockImplementation((method: string, input: unknown) => (method === "zone_list" ? slow : before(method, input as never)));
    bb.composers = [otherComposer.composer];
    rendered.rerender(<ZoneBanner />);
    await act(async () => undefined);
    expect(otherComposer.text()).toBe("Publish it\n- Steps: Commit");
    expect(screen.queryByText("Агент отозвал этот вопрос")).toBeNull();
    expect(sheet.entriesOf("zone:").length).toBe(1);
    // The list arrives and B's item is gone: now it is withdrawn.
    await act(async () => release({ views: [] }));
    expect(sheet.entriesOf("zone:").length).toBe(0);
    expect(screen.getByText("Агент отозвал этот вопрос")).toBeTruthy();
  });
});

describe("an item withdrawn while its answer waits to settle", () => {
  it("does not stage it when the owner leaves after the server says withdrawn", async () => {
    json = { title: "T", sections: [{ items: [{ id: "note", title: "Say why", question: { fields: [{ id: "n", label: "Note", type: "text" }] } }] }] };
    const stored = current();
    const item = stored.view.sections[0].items[0];
    const view = render(<AnswerQuestion threadId={threadId} stored={stored} item={item} state="open" />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "because" } });
    view.rerender(<AnswerQuestion threadId={threadId} stored={stored} item={item} state="withdrawn" />);
    view.unmount();
    await act(async () => undefined);
    expect(calls("zone_stage")).toEqual([]);
    expect(sheetFor(threadId).entriesOf("zone:").length).toBe(0);
  });
});

describe("an answer that did not go out with the message", () => {
  /** BB sends: the composer reports it is submitting while the banner first sees the draft, then the draft is emptied. */
  async function sendSeenSubmitting() {
    const handle = composer.composer as unknown as { isSubmitting: boolean };
    handle.isSubmitting = true;
    await seen();
    composer.send();
    handle.isSubmitting = false;
    await seen();
  }

  it("lines the owner rewrote before sending are not answered: the item is open again", async () => {
    await mount();
    await tick("checkbox", "Commit");
    // One edit inside the block: its title still reads, so the entry stays staged.
    composer.type("Publish it\n- Steps: Commit, edited");
    await seen();
    expect(marker("pub")).toBe("Answer in draft");
    // Then the owner rewrites the whole draft and sends at once.
    composer.type("second variant, I like the details");
    await sendSeenSubmitting();
    expect(calls("zone_answered")).toEqual([]);
    expect(calls("zone_unstage")).toEqual([{ viewId: 1, itemId: "pub" }]);
    expect(marker("pub")).toBe("Open");
  });

  it("an answer that never reached the draft says so in its row", async () => {
    const real = composer.composer.replace.bind(composer.composer);
    composer.composer.replace = () => {
      throw new Error("draft gone");
    };
    await mount();
    await tick("checkbox", "Commit");
    const row = document.querySelector('li[data-item="1:pub"]') as HTMLElement;
    expect(row.textContent).toContain("Ответ не попал в сообщение — выбрать снова");
    expect(marker("pub")).toBe("Open");
    composer.composer.replace = real;
  });

  it("an answer in the draft does not carry that notice", async () => {
    await mount();
    await tick("checkbox", "Commit");
    const row = document.querySelector('li[data-item="1:pub"]') as HTMLElement;
    expect(row.textContent).not.toContain("не попал");
    expect(marker("pub")).toBe("Answer in draft");
  });

  it("with the zone folded a change note still shows, in a card of its own with no tabs and a single bottom edge", async () => {
    await mount();
    await tick("radio", "Safe");
    setTabOpen(threadId, false);
    states.mode = "withdrawn";
    await serverChanged();
    const note = screen.getByText("Агент отозвал этот вопрос");
    expect(screen.queryByRole("button", { name: "Сообщение" })).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
    const card = note.closest("section");
    expect(card?.className).toContain("rounded-xl");
    expect(note.closest("[role=status]")?.className).toContain("last:border-b-0");
  });
});
