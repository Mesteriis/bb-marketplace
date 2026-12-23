// Модель разметки переписки для jsdom: высоты строк, прокрутка и наблюдатели.
import { vi } from "vitest";

/** Повторяет сообщение о размере всем наблюдаемым строкам. */
export let resizeRows = () => {};

/** Разметка, которой в jsdom нет: панель 120 px, строки по 40 px, кроме названных в `tall`, прокрутка зажимается. */
export function layout(tall: Partial<Record<string, number>> = {}, gap = 0, pane = 120) {
  const tops = new WeakMap<Element, number>();
  const rows = (list: Element) => Array.from(list.querySelectorAll<HTMLElement>("[data-message-id]"));
  const height = (row: HTMLElement) => tall[row.dataset.messageId ?? ""] ?? 40;
  const total = (list: Element) => rows(list).reduce((sum, row, index) => sum + height(row) + (index ? gap : 0), 0);
  const isList = (element: Element) => element.classList.contains("mtg-history");
  const rect = (top: number, size: number) => ({ top, bottom: top + size, height: size, left: 0, right: 100, width: 100, x: 0, y: top }) as DOMRect;
  const define = (name: string, get: (element: HTMLElement) => number, set?: (element: HTMLElement, value: number) => void) =>
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true,
      get() { return get(this as HTMLElement); }, ...(set && { set(value: number) { set(this as HTMLElement, value); } }) });
  define("clientHeight", element => isList(element) ? pane : 0);
  define("clientWidth", element => isList(element) ? 100 : 0);
  define("scrollHeight", element => isList(element) ? total(element) : 0);
  define("scrollTop", element => Math.min(tops.get(element) ?? 0, isList(element) ? Math.max(0, total(element) - pane) : 0),
    (element, value) => { tops.set(element, Math.max(0, Math.min(value, total(element) - pane))); });
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (isList(this)) return rect(0, pane);
    const list = this.closest(".mtg-history");
    if (!list || !this.dataset.messageId) return rect(0, 0);
    let top = -(list as HTMLElement).scrollTop;
    for (const row of rows(list)) {
      if (row === this) break;
      top += height(row) + gap;
    }
    return rect(top, height(this));
  };
  // Наблюдатель видимости: строка «пересекает» панель, когда пересекается с ней по разметке выше.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private report: (entries: unknown[]) => void) {}
    observe(target: HTMLElement) {
      queueMicrotask(() => {
        const box = target.getBoundingClientRect(), shown = box.bottom > 0 && box.top < pane;
        this.report([{ target, isIntersecting: shown, intersectionRatio: shown ? 1 : 0, rootBounds: null }]);
      });
    }
    unobserve() {}
    disconnect() {}
  });
  // Как в браузере: о каждом новом наблюдаемом элементе приходит первое сообщение о размере, а
  // `resize` повторяет его, как при прокрутке, когда отложенные строки получают настоящий размер.
  const watched = new Set<() => void>();
  vi.stubGlobal("ResizeObserver", class {
    private targets = new Set<HTMLElement>();
    constructor(private report: (entries: unknown[]) => void) {}
    private tell = (target: HTMLElement) => this.report([{ target, borderBoxSize: [{ blockSize: height(target) }] }]);
    private again = () => { for (const target of Array.from(this.targets)) if (target.isConnected) this.tell(target); };
    observe(target: HTMLElement) {
      this.targets.add(target);
      watched.add(this.again);
      queueMicrotask(() => { if (this.targets.has(target)) this.tell(target); });
    }
    unobserve(target: HTMLElement) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); watched.delete(this.again); }
  });
  resizeRows = () => { for (const again of Array.from(watched)) again(); };
  const original = HTMLElement.prototype as unknown as Record<string, unknown>;
  return () => {
    for (const name of ["clientHeight", "clientWidth", "scrollHeight", "scrollTop", "getBoundingClientRect"]) delete original[name];
    vi.unstubAllGlobals();
  };
}
