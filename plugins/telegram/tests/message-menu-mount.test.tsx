// @vitest-environment jsdom
import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { MessageBubble, MessageActionEntry } from "../src/ui/message-action-slot.tsx";
import { MessageFooter } from "../src/ui/message-footer.tsx";
import { MessageInspector } from "../src/ui/message-inspector.tsx";

import { MessageReactions } from "../src/ui/message-reactions.tsx";
import { handleMessageDoubleClick } from "../src/ui/message-double-click.ts";

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "popover", { configurable: true, value: null, writable: true });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  return () => {
    Reflect.deleteProperty(HTMLElement.prototype, "popover");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  };
});

test("mounts commands and reaction portals only for the requested message and keeps pending actions alive", () => {
  const commands = vi.fn(() => <button>Choose</button>);
  const view = render(<MessageInspector scope="fixture">
    {["1", "2"].map(id => <MessageBubble key={id}>
      <MessageActionEntry reactionPicker><button>Reaction {id}</button></MessageActionEntry>
      <MessageFooter chatId="1" message={{ id, time: "", text: "Body", author: "Fixture" }} selectionActions={commands}>
        <input aria-label={"Forward " + id} />
      </MessageFooter>
    </MessageBubble>)}
  </MessageInspector>);
  try {
    expect(commands).not.toHaveBeenCalled();
    expect(view.queryByText("Reaction 1")).toBeNull();
    expect(view.queryByLabelText("Forward 1")).toBeNull();
    const trigger = view.getAllByLabelText("Message options")[0]!;
    fireEvent.click(trigger);
    expect(view.getByText("Reaction 1")).toBeTruthy();
    expect(view.getByText("Choose")).toBeTruthy();
    expect(view.queryByText("Reaction 2")).toBeNull();
    expect(view.queryByLabelText("Forward 2")).toBeNull();
    fireEvent.change(view.getByLabelText("Forward 1"), { target: { value: "draft" } });
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(view.getByLabelText("Forward 1")).toHaveProperty("value", "draft");
  } finally { view.unmount(); }
});

test("supports a quick reaction and reaction details before opening message options", async () => {
  const quickReaction = { kind: "emoji" as const, emoji: "👍" };
  const setReaction = vi.fn(async () => true);
  const loadPeople = vi.fn(async () => null);
  const view = render(<MessageInspector scope="fixture">
    <ol onDoubleClick={e => handleMessageDoubleClick(e, "reaction")}>
      <li className="mtg-message" data-message-id="2"><MessageBubble>
        <MessageReactions chatId="1" messageId="2" actions={{ quickReaction, setReaction, loadPeople, listReactions: async () => [] }}
          reactions={{ tags: false, canView: true, items: [{ type: quickReaction, chosen: false, count: 2 }] }} />
        <MessageFooter chatId="1" message={{ id: "2", time: "", text: "Body", author: "Fixture" }} />
      </MessageBubble></li>
    </ol>
  </MessageInspector>);
  try {
    fireEvent.doubleClick(view.container.querySelector(".mtg-bubble")!);
    expect(setReaction).toHaveBeenCalledWith("1", "2", quickReaction, true);
    const chip = view.getByLabelText("React 👍, 2");
    await waitFor(() => expect(chip).toHaveProperty("disabled", false));
    fireEvent.contextMenu(chip);
    fireEvent.click(view.getByText("Who reacted"));
    await waitFor(() => expect(loadPeople).toHaveBeenCalledWith("1", "2", quickReaction, ""));
    expect(view.container.querySelector(".mtg-message-actions")).toBeNull();
  } finally { view.unmount(); }
});
