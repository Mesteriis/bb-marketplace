// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { AskInteraction } from "./ask-interaction";

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useSettings: () => ({ values: { animations: false }, isLoading: false }),
  Markdown: ({ content }: { content: string }) => <p>{content}</p>,
  experimental_Icon: () => <span aria-hidden="true" />,
}));

const ITEM = {
  id: "approve",
  title: "Publish the release?",
  question: {
    fields: [
      { id: "how", label: "How", type: "single", options: ["Commit", "Commit and push"], required: true },
      { id: "steps", label: "Also", type: "multi", options: ["Tag", "Announce"] },
      { id: "why", label: "Note", type: "text" },
    ],
  },
};

function mount(payload: unknown = ITEM) {
  const submit = vi.fn(async () => undefined);
  const cancel = vi.fn(async () => undefined);
  render(
    <AskInteraction
      interaction={{ id: "i1", threadId: "thr_x", title: "Publish the release?", payload: payload as never, createdAt: 0, expiresAt: null }}
      submit={submit}
      cancel={cancel}
    />,
  );
  return { submit, cancel };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AskInteraction", () => {
  it("draws the question's title and fields", () => {
    mount();
    expect(screen.getByText("Publish the release?")).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: /How/ })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Tag" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Note" })).toBeTruthy();
  });

  it("submits the values keyed by field id", () => {
    const { submit } = mount();
    fireEvent.click(screen.getByRole("radio", { name: "Commit and push" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Tag" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(submit).toHaveBeenCalledWith({ how: "Commit and push", steps: ["Tag"], why: "ship it" });
  });

  it("a required field blocks submit until it is answered", () => {
    const { submit } = mount();
    const button = screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Commit" }));
    expect(button.disabled).toBe(false);
  });

  it("a disabled Submit says which required field is missing", () => {
    mount();
    const button = screen.getByRole("button", { name: "Submit" });
    const note = screen.getByText("Still needed: How");
    expect(button.getAttribute("aria-describedby")).toBe(note.id);
    fireEvent.click(screen.getByRole("radio", { name: "Commit" }));
    expect(screen.queryByText(/Still needed/)).toBeNull();
    expect(button.getAttribute("aria-describedby")).toBeNull();
  });

  it("cancel calls cancel", () => {
    const { cancel, submit } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("a payload that is not a question can only be cancelled", () => {
    const { cancel } = mount({ nonsense: true });
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
