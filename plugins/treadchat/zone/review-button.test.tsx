// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { REVIEW_TAB } from "./panel-tab";
import { ReviewButton, ReviewPanel } from "./review-button";
import { fakeComposer } from "./test-support";

const bb = vi.hoisted(() => ({
  composers: [] as unknown[],
  call: vi.fn(),
  openTab: vi.fn(() => true),
  openFilePreview: vi.fn(() => true),
  rpc: { call: (...args: unknown[]) => (bb.call as (...a: unknown[]) => unknown)(...args) },
}));

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useComposers: () => bb.composers,
  useRpc: () => bb.rpc,
  experimental_useAppPanel: () => ({ openTab: bb.openTab }),
  useBbNavigate: () => ({ experimental_openFilePreview: bb.openFilePreview }),
  experimental_Icon: () => <span aria-hidden="true" />,
}));

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const REVIEW = {
  found: true,
  ask: "Should I open the pull request?",
  question: true,
  hostId: "host1",
  more: 0,
  files: [
    { path: "/ws/src/a.ts", name: "src/a.ts", openable: true, preview: { kind: "text", text: "const a = 1;\nconst b = 2;", truncated: false } },
    { path: "/ws/img/shot.png", name: "img/shot.png", openable: true, preview: { kind: "image", dataUrl: PNG } },
    { path: "/ws/long.txt", name: "long.txt", openable: true, preview: { kind: "text", text: "line 1\nline 40", truncated: true } },
    { path: "/etc/passwd", name: "/etc/passwd", openable: false, preview: { kind: "none", note: "Outside this thread's workspace; not shown." } },
  ],
};

let n = 0;
let threadId: string;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  threadId = `thr_review_${++n}`;
  bb.composers = [fakeComposer(threadId).composer];
  bb.call.mockReset();
  bb.openTab.mockClear();
  bb.openFilePreview.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Serves the review; every zone_turn_send answers with the text the server would send. */
function serve(review: unknown = REVIEW) {
  bb.call.mockImplementation(async (method: string, input: { kind?: string; text?: string }) => {
    if (method === "zone_turn_review") return review;
    if (method === "zone_turn_send") return { text: input.kind === "approve" ? "Одобряю." : input.kind === "changes" ? `Нужны правки: ${input.text}` : input.text };
    throw new Error(`unexpected ${method}`);
  });
}
const sends = () => bb.call.mock.calls.filter(([method]) => method === "zone_turn_send");

async function mountPanel() {
  render(<ReviewPanel threadId={threadId} params={{ turnId: "t1" }} />);
  await act(async () => undefined);
}

describe("the Review button", () => {
  const assistant = (extra: object = {}) => ({ id: "m1", threadId: "thr_a", createdAt: 1, turnId: "t1", role: "assistant" as const, ...extra });

  it("opens the card in the side panel for that turn", () => {
    render(<ReviewButton message={assistant()} />);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(bb.openTab).toHaveBeenCalledWith({ tab: REVIEW_TAB, params: { turnId: "t1" }, title: "Review" });
  });

  it("is not under a user message or a message outside a turn", () => {
    render(<ReviewButton message={{ id: "m2", threadId: "thr_a", createdAt: 1, turnId: "t1", role: "user", initiator: "user" }} />);
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    cleanup();
    render(<ReviewButton message={assistant({ turnId: null })} />);
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
  });
});

describe("the Review card", () => {
  it("shows the question, the files with previews and Open", async () => {
    serve();
    await mountPanel();
    expect(bb.call).toHaveBeenCalledWith("zone_turn_review", { threadId, turnId: "t1" });
    expect(screen.getByText("Should I open the pull request?")).toBeTruthy();
    const files = screen.getAllByRole("listitem");
    expect(files.map((file) => within(file).getByRole("heading").textContent)).toEqual(["a.ts", "shot.png", "long.txt", "passwd"]);
    // Text as text, never as markup.
    expect(within(files[0]!).getByText(/const a = 1;/).tagName).toBe("PRE");
    expect(within(files[1]!).getByRole("img").getAttribute("src")).toBe(PNG);
    expect(within(files[2]!).getByText("…")).toBeTruthy();
    expect(within(files[3]!).getByText("Outside this thread's workspace; not shown.")).toBeTruthy();
    // Open only where the server said the file is the thread's.
    expect(within(files[0]!).getByRole("button", { name: "Open" })).toBeTruthy();
    expect(within(files[3]!).queryByRole("button", { name: "Open" })).toBeNull();
    fireEvent.click(within(files[0]!).getByRole("button", { name: "Open" }));
    expect(bb.openFilePreview).toHaveBeenCalledWith({ target: { kind: "host", hostId: "host1", path: "/ws/src/a.ts" }, location: null });
  });

  it("file text is not rendered as HTML", async () => {
    serve({ ...REVIEW, files: [{ path: "/ws/x.html", name: "x.html", openable: true, preview: { kind: "text", text: "<img src=x onerror=alert(1)><b>bold</b>", truncated: false } }] });
    await mountPanel();
    expect(document.querySelector("b")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)><b>bold</b>")).toBeTruthy();
    expect(document.querySelectorAll("img")).toHaveLength(0);
  });

  it("a picture is shown only from an image data URL", async () => {
    serve({ ...REVIEW, files: [{ path: "/ws/x.png", name: "x.png", openable: true, preview: { kind: "image", dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" } }] });
    await mountPanel();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("checks a picture's data URL once, however often the panel renders", async () => {
    serve();
    const test = vi.spyOn(RegExp.prototype, "test");
    await mountPanel();
    const field = screen.getByLabelText("Your own answer");
    for (const text of ["a", "ab", "abc", "abcd"]) fireEvent.change(field, { target: { value: text } });
    const checks = test.mock.contexts.filter((context) => (context as RegExp).source.startsWith("^data:image")).length;
    test.mockRestore();
    expect(checks).toBe(1);
  });

  it("counts files beyond those listed", async () => {
    serve({ ...REVIEW, more: 3 });
    await mountPanel();
    expect(screen.getByText("and 3 more files")).toBeTruthy();
  });

  it("an unknown turn: nothing changed in this turn", async () => {
    serve({ found: false, ask: "", question: false, hostId: null, files: [], more: 0 });
    await mountPanel();
    expect(screen.getByText("Nothing changed in this turn.")).toBeTruthy();
  });

  it("a reply with no files says so", async () => {
    serve({ ...REVIEW, files: [] });
    await mountPanel();
    expect(screen.getByText("No files changed in this turn.")).toBeTruthy();
    expect(screen.getByText("Should I open the pull request?")).toBeTruthy();
  });

  it("titles the quote by what it is", async () => {
    serve();
    await mountPanel();
    expect(screen.getByRole("heading", { name: "The agent asks" })).toBeTruthy();
    cleanup();
    serve({ ...REVIEW, ask: "All done. Tests pass.", question: false });
    await mountPanel();
    expect(screen.getByRole("heading", { name: "Last reply of this turn" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "The agent asks" })).toBeNull();
  });

  it("after Approve is sent, Approve stays off for this turn", async () => {
    serve();
    await mountPanel();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await act(async () => undefined);
    const approve = screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(approve);
    await act(async () => undefined);
    expect(sends()).toHaveLength(1);
    // The other answers are still open to the owner.
    fireEvent.change(screen.getByLabelText("Your own answer"), { target: { value: "one more thing" } });
    expect((screen.getByRole("button", { name: "Send answer" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a failed Approve can be tried again", async () => {
    bb.call.mockImplementation(async (method: string) => {
      if (method === "zone_turn_review") return REVIEW;
      throw new Error("thread is archived");
    });
    await mountPanel();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await act(async () => undefined);
    expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("approve sends at once", async () => {
    serve();
    await mountPanel();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await act(async () => undefined);
    expect(sends()).toEqual([["zone_turn_send", { threadId, kind: "approve" }]]);
    expect(screen.getByRole("status").textContent).toBe("Sent: Одобряю.");
  });

  it("request changes needs text", async () => {
    serve();
    await mountPanel();
    const request = screen.getByRole("button", { name: "Request changes" }) as HTMLButtonElement;
    expect(request.disabled).toBe(true);
    fireEvent.click(request);
    fireEvent.change(screen.getByLabelText("What to change"), { target: { value: "   " } });
    expect(request.disabled).toBe(true);
    expect(sends()).toEqual([]);
    fireEvent.change(screen.getByLabelText("What to change"), { target: { value: "Rename the helper" } });
    expect(request.disabled).toBe(false);
    fireEvent.click(request);
    await act(async () => undefined);
    expect(sends()).toEqual([["zone_turn_send", { threadId, kind: "changes", text: "Rename the helper" }]]);
    expect(screen.getByRole("status").textContent).toBe("Sent: Нужны правки: Rename the helper");
    expect((screen.getByLabelText("What to change") as HTMLTextAreaElement).value).toBe("");
  });

  it("the own answer is sent as written", async () => {
    serve();
    await mountPanel();
    const send = screen.getByRole("button", { name: "Send answer" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Your own answer"), { target: { value: "Сделай A, потом B" } });
    fireEvent.click(send);
    await act(async () => undefined);
    expect(sends()).toEqual([["zone_turn_send", { threadId, kind: "own", text: "Сделай A, потом B" }]]);
  });

  it("one click sends once", async () => {
    serve();
    await mountPanel();
    const approve = screen.getByRole("button", { name: "Approve" });
    fireEvent.click(approve);
    fireEvent.click(approve);
    await act(async () => undefined);
    expect(sends()).toHaveLength(1);
  });

  it("no composer, nothing sent", async () => {
    bb.composers = [];
    serve();
    await mountPanel();
    expect(screen.getByText("Open the thread to answer")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your own answer"), { target: { value: "hello" } });
    for (const name of ["Approve", "Request changes", "Send answer"]) {
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    await act(async () => undefined);
    expect(sends()).toEqual([]);
  });

  it("a failed send keeps what was typed", async () => {
    bb.call.mockImplementation(async (method: string) => {
      if (method === "zone_turn_review") return REVIEW;
      throw new Error("thread is archived");
    });
    await mountPanel();
    fireEvent.change(screen.getByLabelText("Your own answer"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await act(async () => undefined);
    expect((screen.getByLabelText("Your own answer") as HTMLTextAreaElement).value).toBe("hello");
    expect(screen.queryByRole("status")).toBeNull();
  });
});
