// @vitest-environment jsdom
import { render, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { UnreadJumpFloat } from "../src/ui/unread-jump-float.tsx";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 300, width: 300, x: 0, y: top }) as DOMRect;

/** Список с разделителем непрочитанного; `dividerTop` — где он стоит сейчас. */
function stand() {
  const list = document.createElement("ol");
  list.innerHTML = '<li class="mtg-unread-divider">Unread messages</li><li data-message-id="12">Line 12</li>';
  document.body.append(list);
  const ref = createRef<HTMLOListElement>();
  ref.current = list;
  const place = { dividerTop: 300 };
  const reads = vi.fn();
  vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => { reads(); return box(100, 500); });
  vi.spyOn(list.firstElementChild as HTMLElement, "getBoundingClientRect").mockImplementation(() => box(place.dividerTop, 28));
  const listen = vi.spyOn(list, "addEventListener");
  const float = (rows: number) => <UnreadJumpFloat chatId="1" list={ref} divider="12" rows={rows} label="Jump to unread"
    loading={false} disabled={false} onClick={() => {}} />;
  return { list, place, reads, listen, float };
}

test("a render that changes neither the list, the divider nor the rows leaves the layout alone", () => {
  const { reads, listen, float } = stand();
  const view = render(float(1));
  expect(reads).toHaveBeenCalledTimes(1);
  view.rerender(float(1));
  view.rerender(float(1));

  expect(reads).toHaveBeenCalledTimes(1);
  expect(listen).toHaveBeenCalledTimes(1);

  view.rerender(float(2));
  expect(reads).toHaveBeenCalledTimes(2);
});

test("the place is found again when the panel or a row changes size", async () => {
  const resized: Array<() => void> = [];
  const observed: Element[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(report: () => void) { resized.push(report); }
    observe(element: Element) { observed.push(element); }
    disconnect() {}
  });
  const { list, place, float } = stand();
  const view = render(float(1));
  const style = () => view.container.querySelector<HTMLElement>(".mtg-history-float-top")!.style.getPropertyValue("--mtg-unread-jump-top");

  expect(observed).toEqual([list, ...Array.from(list.children)]);
  expect(style()).toBe("");
  place.dividerTop = 104;
  resized.forEach((report) => report());
  await waitFor(() => expect(style()).toBe("36px"));
});
