// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MovingColumns } from "../../src/ui/pipeline/motion.ts";

it.each([1, 5])("continues %i interrupted flights from their visible positions and clears removed cards", async (count) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const draw = (lane: number) => act(async () => root.render(
    <MovingColumns>
      {[0, 1, 2].map(i => <div key={i} data-lane={i}>
        {lane === i && Array.from({length: count}, (_, id) =>
          <article key={id} data-pipe-card={id} data-status={lane}>{id}</article>)}
      </div>)}
    </MovingColumns>,
  ));
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    if (this.hasAttribute("data-flight")) return new DOMRect(60, 35, 90, 50);
    return new DOMRect(Number(this.parentElement?.dataset.lane ?? 0) * 100, 0, 90, 500);
  });
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  const frames = new Map<HTMLElement, Keyframe[]>();
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value(this: HTMLElement, keys: Keyframe[]) {
    frames.set(this, keys);
    return { cancel: vi.fn() };
  } });
  const copies = () => Array.from(host.querySelectorAll<HTMLElement>("[data-flight]"));
  try {
    await draw(0);
    await draw(1);
    const first = copies();
    expect(first).toHaveLength(count);
    await draw(2);
    expect(copies()).toHaveLength(count);
    for (const copy of copies()) expect(frames.get(copy)?.[0]?.transform).toBe("translate(-140px,35px)");
    await draw(-1);
    expect(copies()).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    rect.mockRestore();
    if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    host.remove();
  }
});
