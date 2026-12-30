// @vitest-environment jsdom
// Окно приёмки в скрытом разделе: невидимое модальное окно запирает всю страницу BB (ревью T1570-r1).
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AcceptWindow } from "../../src/ui/owner/accept-window.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
let section: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  showModal.mockClear();
  HTMLDialogElement.prototype.showModal = showModal;
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  section = document.createElement("section");
  document.body.append(section);
  root = createRoot(section.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  section.remove();
});

const render = () => act(() => root.render(<AcceptWindow title="Принять задачу?" onClose={() => undefined}><input /></AcceptWindow>));
const dialog = () => section.querySelector<HTMLDialogElement>("dialog");
const change = (edit: () => void) => act(async () => { edit(); });

it("в видимом разделе открывается сразу, фокус в поле", () => {
  render();
  expect(showModal).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(section.querySelector("input"));
});

it.each(["hidden", "inert"])("в разделе с «%s» не открывается, а после возвращения открывается", async (attribute) => {
  section.setAttribute(attribute, "");
  render();
  expect(showModal).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  await change(() => section.removeAttribute(attribute));
  expect(showModal).toHaveBeenCalledTimes(1);
  expect(dialog()?.open).toBe(true);
});

it("раздел скрыли при открытом окне — окно не остаётся поверх страницы", async () => {
  render();
  await change(() => section.setAttribute("hidden", ""));
  expect(dialog()).toBeNull();
});

it("пока соседний тред развёрнут, приёмка ждёт возвращения своей половины окна BB", async () => {
  section.setAttribute("aria-hidden", "true");
  render();
  expect(showModal).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  await change(() => section.setAttribute("aria-hidden", "false"));
  expect(dialog()?.open).toBe(true);
  await change(() => section.setAttribute("aria-hidden", "true"));
  expect(dialog()).toBeNull();
  await change(() => section.removeAttribute("aria-hidden"));
  expect(dialog()?.open).toBe(true);
  expect(showModal).toHaveBeenCalledTimes(2);
});

it("фокус на отмене не прокручивает длинный отчёт к кнопкам", () => {
  const focus = vi.spyOn(HTMLButtonElement.prototype, "focus");
  try {
    act(() => root.render(<AcceptWindow title="Принять задачу?" onClose={() => undefined}>
      <button data-part="cancel">Отмена</button>
    </AcceptWindow>));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement?.textContent).toBe("Отмена");
  } finally {
    focus.mockRestore();
  }
});
